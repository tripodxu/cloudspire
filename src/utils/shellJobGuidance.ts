import type { MessageParam, ToolResultBlockParam, ToolUseBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import { BASH_TOOL_NAME } from '../tools/BashTool/toolName.js'
import { POWERSHELL_TOOL_NAME } from '../tools/PowerShellTool/toolName.js'
import { TASK_OUTPUT_TOOL_NAME } from '../tools/TaskOutputTool/constants.js'
import { TASK_STOP_TOOL_NAME } from '../tools/TaskStopTool/prompt.js'
import { jsonParse } from './slowOperations.js'

// A conditional reminder, never a job-state parser or permission to take action.
// Keep commands, IDs, hosts and remote output out of the added text.
export const SHELL_JOB_GUIDANCE = 'For remote jobs: A submission receipt or local client exit alone cannot prove job success or cancellation. An empty queue or disconnected client leaves the outcome unknown. Check the same job ID and terminal state before resubmitting, and verify exit status and expected outputs before reporting success.'

const scheduler = /^(?:sbatch|squeue|sacct|scancel|qsub|qstat|qdel|bsub|bjobs|bkill)$/
const infoFlag = /(?:^|\s)(?:--help|--version|--usage|--test-only)(?=\s|$)/
const versionFlag = /(?:^|\s)-V(?=\s|$)/

function programName(first: string) {
  return first.slice(Math.max(first.lastIndexOf('/'), first.lastIndexOf('\\')) + 1).replace(/\.(?:exe|cmd|ps1)$/i, '')
}

// Consume only simple SSH options and the destination. Never search arguments
// for a scheduler name: a host, identity file or echoed string can share it.
function sshCommand(args: string) {
  if (args.length > 8192) return
  const word = /\s*(?:"([^"]*)"|'([^']*)'|([^\s'"]+))(?=\s|$)/y
  function next() {
    const match = word.exec(args)
    return match?.[1] ?? match?.[2] ?? match?.[3]
  }
  let host = next()
  while (host?.startsWith('-')) {
    if (host === '--') {
      host = next()
      break
    }
    if (/^-[pioJlF]/.test(host)) {
      if (host.length === 2 && !next()) return
    } else if (!/^-[46AaCfnqTtvXxY]+$/.test(host)) return
    host = next()
  }
  if (!host) return
  let remote = next()
  if (remote === '--') remote = next()
  if (remote) return remote.trim() + args.slice(word.lastIndex)
}

function jobCommand(input: unknown, failed: boolean) {
  if (!input || typeof input !== 'object' || !('command' in input) || typeof input.command !== 'string') return false
  const command = input.command.trim()
  // Don't infer anything from a compound shell, an arbitrary wrapper, or tool output.
  const first = command.split(/\s/, 1)[0] ?? ''
  const name = programName(first)
  if (name !== 'ssh' && !scheduler.test(name)) return false
  if (/[\r\n;&|`]/.test(command)) return false
  const remote = name === 'ssh' ? sshCommand(command.slice(first.length)) : undefined
  const program = remote ? programName(remote.split(/\s/, 1)[0] ?? '') : name
  if (name === 'ssh' && !failed && !scheduler.test(program)) return false
  // In PBS, qsub -V exports the environment to the submitted job.
  const invocation = remote ?? command
  return !infoFlag.test(invocation) && (program === 'qsub' || !versionFlag.test(invocation))
}

// Match buildLargeToolResultMessage's text preview at offset zero. The path is
// only a cross-check against the tool-use ID, never a file to open.
const storedTask = /^<persisted-output>\nOutput too large \(\d+(?:\.\d)?KB\)\. Full output saved to: [^\r\n]+[\\/]tool-results[\\/]([^\\/\r\n]+)\.txt\n\nPreview \(first 2KB\):\n/
const taskHeader = /^<retrieval_status>(?:success|timeout|not_ready)<\/retrieval_status>\n\n<task_id>([\w.-]+)<\/task_id>\n\n<task_type>local_bash<\/task_type>\n\n<status>/

function localClient(call: ToolUseBlockParam, output: unknown) {
  const { input } = call
  if (typeof output !== 'string' || !input || typeof input !== 'object') return false
  const taskId = ('task_id' in input ? input.task_id : undefined) ??
    (call.name === TASK_STOP_TOOL_NAME && 'shell_id' in input ? input.shell_id : undefined)
  if (typeof taskId !== 'string' || !taskId) return false
  if (call.name === TASK_OUTPUT_TOOL_NAME) {
    let start = 0
    if (output.startsWith('<persisted-output>')) {
      const prefix = storedTask.exec(output)
      if (!prefix || prefix[1] !== call.id || !output.endsWith('\n</persisted-output>')) return false
      start = prefix[0].length
    }
    return taskHeader.exec(output.slice(start))?.[1] === taskId
  }
  if (call.name !== TASK_STOP_TOOL_NAME) return false
  try {
    const result = jsonParse(output)
    return result?.task_type === 'local_bash' && result.task_id === taskId
  } catch {
    return false
  }
}

type Turn = { type: string; message: Pick<MessageParam, 'content'> }
// Identity keeps a second normalization idempotent without trusting quoted text.
const reminder = Object.freeze({ type: 'text' as const, text: '<system-reminder>\n' + SHELL_JOB_GUIDANCE + '\n</system-reminder>' })

// Project onto the latest API exchange only. Raw tool results, persisted-output
// envelopes, approval feedback, transcripts and SDK lifecycle events are unchanged.
export function withShellJobGuidance<T extends Turn>(
  messages: T[],
  shellUpdate = false,
  originalReceipt: (block: ToolResultBlockParam) => ToolResultBlockParam['content'] = block => block.content,
): T[] {
  const user = messages.at(-1)
  const assistant = messages.at(-2)
  if (user?.type !== 'user') return messages
  const raw = user.message.content
  const calls = assistant?.type === 'assistant' ? assistant.message.content : undefined
  if (!shellUpdate && (!Array.isArray(raw) || !Array.isArray(calls))) return messages
  const content = typeof raw === 'string' ? [{ type: 'text' as const, text: raw }] : raw
  // Parallel tool results may be out of order. Avoid indexing ordinary exchanges.
  let byId: Map<string, ToolResultBlockParam> | undefined
  const relevant = shellUpdate || (Array.isArray(calls) && calls.some(call => {
    if (call.type !== 'tool_use') return false
    const shell = call.name === BASH_TOOL_NAME || call.name === POWERSHELL_TOOL_NAME
    if (!shell && call.name !== TASK_OUTPUT_TOOL_NAME && call.name !== TASK_STOP_TOOL_NAME) return false
    if (!byId && content.length > 1) {
      byId = new Map()
      for (const block of content) if (block.type === 'tool_result') byId.set(block.tool_use_id, block)
    }
    const block = byId ? byId.get(call.id) : content[0]
    return block?.type === 'tool_result' && block.tool_use_id === call.id &&
      (shell ? jobCommand(call.input, !!block.is_error) : !block.is_error && localClient(call, originalReceipt(block)))
  }))
  if (!relevant || content.includes(reminder)) return messages
  return [...messages.slice(0, -1), { ...user, message: { ...user.message, content: [...content, reminder] } }]
}
