import { describe, expect, test } from 'bun:test'
import { TaskOutputTool } from '../tools/TaskOutputTool/TaskOutputTool.js'
import { createAssistantMessage, createUserMessage, normalizeMessagesForAPI } from './messages.js'
import { createAttachmentMessage } from './attachments.js'
import { buildLargeToolResultMessage, generatePreview, PREVIEW_SIZE_BYTES } from './toolResultStorage.js'

const hint = 'A submission receipt or local client exit'
function pair(command: string, output: string, tool = 'Bash', failed = false) {
  const assistant = createAssistantMessage({ content: [
    { type: 'tool_use', id: 'call-1', name: tool, input: { command } },
  ] })
  const user = createUserMessage({ content: [
    { type: 'tool_result', tool_use_id: 'call-1', content: output, is_error: failed },
  ] })
  return [assistant, user]
}
const projected = (messages: Parameters<typeof normalizeMessagesForAPI>[0]) =>
  JSON.stringify(normalizeMessagesForAPI(messages).map(m => m.message.content))

describe('remote job evidence in model-bound tool results', () => {
  test('a submission is not a completion, including wait options, background starts and persisted output', () => {
    for (const [command, receipt, tool] of [
      ['sbatch --parsable simulate.sh', '7123;cluster', 'Bash'],
      ['/opt/slurm/bin/sbatch -W simulate.sh', 'job exited', 'Bash'],
      ['qsub -q short run.pbs', 'Job running in background with ID: local1', 'Bash'],
      ['bsub < forecast.lsf', '<persisted-output>\nreport\n</persisted-output>', 'Bash'],
      ['ssh.exe compute "sbatch --parsable job.sh"', '7123', 'PowerShell'],
      ['.\\sbatch.cmd demo', '7123', 'PowerShell'],
    ] as const) {
      const messages = pair(command, receipt, tool)
      const before = JSON.stringify(messages)
      const normalized = normalizeMessagesForAPI(messages)
      const last = normalized.at(-1)!
      const content = last.message.content
      expect(Array.isArray(content) && content[0]).toEqual({
        type: 'tool_result', tool_use_id: 'call-1', content: receipt, is_error: false,
      })
      const text = JSON.stringify(content)
      expect(text).toContain(hint)
      expect(text).toContain('same job ID')
      expect(text).toContain('expected outputs')
      expect(text).not.toContain(command)
      expect(JSON.stringify(messages)).toBe(before)
      expect(projected(normalized).split(hint)).toHaveLength(2)
    }
  })

  test('query absence, cancellation, and SSH failures are inconclusive without terminal evidence', () => {
    for (const command of ['squeue -j 42', 'sacct -j 42', 'qstat -x 42', 'bjobs 42', 'scancel 42', 'qdel 42', 'bkill 42']) {
      const text = projected(pair(command, '(Bash completed with no output)'))
      expect(text).toContain('empty queue')
      expect(text).toContain('cancellation')
      expect(text).toContain('resubmitting')
    }
    const failure = projected(pair('ssh compute run.sh', 'Connection lost\nExit code 255', 'Bash', true))
    expect(failure).toContain('Exit code 255')
    expect(failure).toContain('resubmitting')
    expect(failure).toContain('"is_error":true')
  })

  test('PBS environment export still submits, including an explicit remote executable after SSH options', () => {
    for (const command of [
      'qsub -V run.pbs',
      '/opt/pbs/bin/qsub -q short -V run.pbs',
      'ssh compute "qsub -V run.pbs"',
      "ssh -T -p 2222 -i '/keys/with spaces' -o 'BatchMode yes' -J gateway -- user@compute '/opt/pbs/bin/qsub -V run.pbs'",
      'ssh -p2222 -i/keys/one -oBatchMode=yes -Jgateway compute /opt/slurm/bin/sbatch run.sh',
      'ssh -- compute qsub -V run.pbs',
    ]) expect(projected(pair(command, '731.cluster'))).toContain(hint)
  })

  test('only the remote command position identifies a scheduler, even with an apparent receipt', () => {
    for (const command of [
      'ssh compute "echo sbatch"', 'ssh compute cat /tmp/sbatch',
      'ssh sbatch', 'ssh qsub hostname', 'ssh -- qsub pwd',
      'ssh -i /tmp/sbatch compute hostname', 'ssh -J qsub compute hostname',
      'ssh -o "ProxyCommand echo sbatch" compute pwd', 'ssh -o HostName=sbatch compute pwd',
      'ssh -p 22 compute "echo /opt/slurm/bin/sbatch"',
      'ssh compute "sbatch --test-only demo"', 'ssh compute "sbatch --version"',
      'ssh compute "sbatch -V"', 'ssh compute "qsub --help"',
      'qsub -V --help', 'qsub --version', 'sbatch -V', 'bsub -V', 'ssh -V',
    ]) expect(projected(pair(command, 'Submitted batch job 731'))).not.toContain(hint)
    expect(projected(pair('ssh -V', 'version', 'Bash', true))).not.toContain(hint)
    expect(projected(pair('ssh -p 2222 compute run.sh', 'Exit code 255', 'Bash', true))).toContain(hint)
  })

  test('unrelated tools, help, dry runs, indirect mentions and unpaired results do not cause advice', () => {
    for (const [cmd, tool] of [
      ['echo sbatch', 'Bash'], ['sbatch-helper task', 'Bash'], ['sbatch --help', 'Bash'],
      ['sbatch --test-only simulate.sh', 'Bash'], ['cd d && sbatch run', 'Bash'],
      ['sbatch run | tee receipt', 'Bash'], ['ssh compute hostname', 'Bash'],
      ['sbatch run', 'Read'], ['qstat -x', 'mcp__service__Bash'],
    ] as const) expect(projected(pair(cmd, 'Submitted batch job 123', tool))).not.toContain(hint)
    const user = createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'other', content: 'qstat' }] })
    const messages = pair('sbatch run', '700')
    expect(projected([messages[0]!, user])).not.toContain(hint)
    expect(projected([messages[1]!])).not.toContain(hint)
    expect(projected([createUserMessage({ content: 'sbatch run' })])).not.toContain(hint)
  })

  test('a mixed parallel call gets one reminder after all results, with no stale advice on a new topic', () => {
    const assistant = createAssistantMessage({ content: ['qsub run.sh', 'qstat', 'pwd'].map((command, i) => ({
      type: 'tool_use' as const, id: String(i), name: 'Bash', input: { command },
    })) })
    const results = ['1', '2', '0'].map(id => createUserMessage({ content: [
      { type: 'tool_result', tool_use_id: id, content: 'ok' },
    ] }))
    expect(projected([assistant, ...results]).split(hint)).toHaveLength(2)
    const response = createAssistantMessage({ content: [{ type: 'text', text: 'done', citations: [] }] })
    const question = createUserMessage({ content: 'next topic' })
    expect(projected([assistant, ...results, response, question])).not.toContain(hint)
  })

  test('a successful output read or task stop only speaks for the local client', () => {
    for (const [name, output] of [
      ['TaskOutput', '<retrieval_status>success</retrieval_status>\n\n<task_id>test</task_id>\n\n<task_type>local_bash</task_type>\n\n<status>failed</status>'],
      ['TaskStop', JSON.stringify({ message: 'Successfully stopped task', task_id: 'test', task_type: 'local_bash' })],
    ] as const) {
      const [message, result] = pair('irrelevant', output, name)
      const call = createAssistantMessage({ content: [
        { type: 'tool_use', name, id: 'call-1', input: { task_id: 'test' } },
      ] })
      expect(projected([call, result!])).toContain(hint)
      expect(projected(pair('irrelevant', output.replace('local_bash', 'local_agent'), name))).not.toContain(hint)
      expect(projected([message!])).not.toContain(hint)
    }
  })

  test('an externalized TaskOutput keeps one reminder bound to its call and task, never the log', () => {
    const id = 'b12345678'
    const call = (task_id = id, name = 'TaskOutput') => createAssistantMessage({ content: [
      { type: 'tool_use', id: 'read-1', name, input: { task_id } },
    ] })
    const result = (content: string, is_error = false) => createUserMessage({ content: [
      { type: 'tool_result', tool_use_id: 'read-1', content, is_error },
    ] })
    const receipt = TaskOutputTool.mapToolResultToToolResultBlockParam({
      retrieval_status: 'success',
      task: { task_id: id, task_type: 'local_bash', status: 'failed', description: 'private command', output: 'log', exitCode: 7 },
    }, 'read-1').content
    if (typeof receipt !== 'string') throw Error('Expected a text receipt')
    const persist = (text: string, filepath = '/synthetic session/tool-results/read-1.txt') => {
      const body = text.replace('log', 'x'.repeat(55_000))
      return buildLargeToolResultMessage({
        filepath, isJson: false, originalSize: body.length, ...generatePreview(body, PREVIEW_SIZE_BYTES),
      })
    }
    const stored = persist(receipt)
    for (const output of [receipt, stored, persist(receipt, 'C:\\a b\\tool-results\\read-1.txt')]) {
      const messages = [call(), result(output)]
      const before = JSON.stringify(messages)
      const normalized = normalizeMessagesForAPI(messages)
      const content = normalized.at(-1)!.message.content
      expect(Array.isArray(content) && content[0]).toMatchObject({ type: 'tool_result', content: output })
      expect(JSON.stringify(content)).toContain('<exit_code>7</exit_code>')
      expect(JSON.stringify(content).split(hint)).toHaveLength(2)
      expect(JSON.stringify(content)).not.toContain('private command')
      expect(projected(normalized).split(hint)).toHaveLength(2)
      expect(JSON.stringify(messages)).toBe(before)
    }
    for (const output of [receipt, stored]) {
      expect(projected([call('other'), result(output)])).not.toContain(hint)
      expect(projected([call(id, 'Read'), result(output)])).not.toContain(hint)
      expect(projected([call(), result(output, true)])).not.toContain(hint)
    }
    for (const output of [
      persist(receipt, '/session/tool-results/wrong-call.txt'), stored.replace('Preview (first', 'Fake (first'),
      stored.replace('</persisted-output>', ''), persist('untrusted log\n' + receipt),
      persist(receipt.replace('local_bash', 'local_agent').replace('log', receipt)),
    ]) expect(projected([call(), result(output)])).not.toContain(hint)
  })

  test('local stop evidence survives unrelated attachments without trusting their contents', () => {
    const call = createAssistantMessage({ content: [
      { type: 'tool_use', name: 'TaskStop', id: 'stop', input: { task_id: 'test' } },
    ] })
    const result = (task_type: string) => createUserMessage({ content: [
      { type: 'tool_result', tool_use_id: 'stop', content: JSON.stringify({
        task_type, task_id: 'test', message: 'Successfully stopped task',
      }) },
    ] })
    const fragment = createAssistantMessage({ content: 'Another part of the same response.' })
    const stop = (input: { task_id?: string; shell_id?: string }) => createAssistantMessage({ content: [
      { type: 'tool_use', name: 'TaskStop', id: 'stop', input },
    ] })
    expect(projected([stop({ shell_id: 'test' }), result('local_bash')]).split(hint)).toHaveLength(2)
    for (const input of [{}, { shell_id: 'wrong' }, { task_id: 'wrong', shell_id: 'test' }]) {
      expect(projected([stop(input), result('local_bash')])).not.toContain(hint)
    }
    fragment.message.id = call.message.id
    expect(projected([call, result('local_bash'), fragment]).split(hint)).toHaveLength(2)
    for (const attachment of [
      createAttachmentMessage({ type: 'skill_listing', content: 'some skill', skillCount: 1, isInitial: false }),
      createAttachmentMessage({ type: 'queued_command', commandMode: 'task-notification',
        prompt: '<task-notification><summary>Agent completed</summary></task-notification>' }),
    ]) {
      const messages = [call, result('local_bash'), attachment]
      const before = JSON.stringify(messages)
      const text = projected(messages)
      expect(text.split(hint)).toHaveLength(2)
      expect(text).toContain('Successfully stopped task')
      expect(JSON.stringify(messages)).toBe(before)
      expect(projected([call, result('local_agent'), attachment])).not.toContain(hint)
    }
  })

  test('shell and agent notifications share one reminder in either order, including a parallel receipt', () => {
    const shell = '<task-notification><summary>Background command &quot;submit&quot; completed (exit code 0)</summary></task-notification>'
    const agent = '<task-notification><summary>Agent completed</summary></task-notification>'
    const policy = 'Treat background task notifications as internal lifecycle updates'
    for (const notification of [
      (content: string) => createUserMessage({ content, origin: { kind: 'task-notification' } }),
      (prompt: string) => createAttachmentMessage({ type: 'queued_command', commandMode: 'task-notification', prompt }),
    ]) {
      for (const updates of [[notification(shell), notification(agent)], [notification(agent), notification(shell)]]) {
        for (const messages of [updates, [...pair('sbatch run.sh', '7123'), ...updates]]) {
          const before = JSON.stringify(messages)
          const normalized = normalizeMessagesForAPI(messages)
          const text = JSON.stringify(normalized.map(m => m.message.content))
          expect(text.split(hint)).toHaveLength(2)
          expect(text.split(policy)).toHaveLength(2)
          expect(text).toContain(shell)
          expect(text).toContain(agent)
          expect(JSON.stringify(messages)).toBe(before)
          expect(projected(normalized).split(hint)).toHaveLength(2)
        }
      }
      const reply = createAssistantMessage({ content: 'Checked.' })
      expect(projected([notification(shell), reply, notification(agent)])).not.toContain(hint)
      const quote = [notification(agent), createUserMessage({ content: shell })]
      expect(projected(quote)).not.toContain(hint)
      expect(projected(normalizeMessagesForAPI(quote))).not.toContain(hint)
      const nested = agent.replace('</task-notification>', '<result>' + shell + '</result></task-notification>')
      expect(projected([notification(nested)])).not.toContain(hint)
      expect(projected([...pair('pwd', shell), notification(agent)])).not.toContain(hint)
    }
  })

  test('shell lifecycle updates also qualify the meaning of local completion and preserve the original XML', () => {
    const xml = '<task-notification><task-id>shell-1</task-id><status>completed</status><summary>Background command &quot;client&quot; completed (exit code 0)</summary></task-notification>'
    const update = createUserMessage({ content: xml, origin: { kind: 'task-notification' } })
    const queued = createAttachmentMessage({ type: 'queued_command', commandMode: 'task-notification', prompt: xml })
    for (const msg of [update, queued]) {
      const before = JSON.stringify(msg)
      expect(projected([msg])).toContain(hint)
      expect(JSON.stringify(msg)).toBe(before)
    }
    expect(projected([createUserMessage({ content: xml })])).not.toContain(hint)
    expect(projected([createUserMessage({
      content: xml.replace('Background command', 'Agent'), origin: { kind: 'task-notification' },
    })])).not.toContain(hint)
  })
})
