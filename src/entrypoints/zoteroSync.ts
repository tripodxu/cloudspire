import { open, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { BIBLIOGRAPHY_BYTES } from '../server/services/research/library/bibliography.js'
import { fingerprint } from '../server/services/research/library/model.js'
import { pullZotero, syncZotero } from '../server/services/research/library/zoteroSync.js'
import { requireZotero, ZoteroError, type Transport } from '../server/services/research/library/zoteroTransport.js'

const help = [
  'cloudspire zotero-sync <pull|preview|apply> --library <users/ID|groups/ID> --collection <KEY>',
  '  pull    --out new.json [--after previous.json]   下载可供 Cloudspire 文献库导入的题录变化，不删除本地文献。',
  '  preview --input selected.json [--tag TAG]        只读预演。可用文献库选中导出的 JSON、BibTeX 或 RIS。',
  '  apply   --input selected.json [--tag TAG] --approve <预演摘要>   按原计划写入并逐项回读。',
  '请在项目目录运行。密钥仅从当前进程的 CLOUDSPIRE_ZOTERO_API_KEY 读取，不放入命令或对话。',
  '返回码 0 表示已完成，1 表示无法执行，2 表示存在遗漏、移出集合或未核实写入，需查看逐项结果。',
].join('\n')

type Options = {
  cwd?: string; env?: NodeJS.ProcessEnv; transport?: Transport
  stdout?: (line: string) => void; stderr?: (line: string) => void
}

function scoped(root: string, path: string) {
  const child = relative(root, path)
  requireZotero(child && !isAbsolute(child) && !/^(?:\.\.)(?:[\\/]|$)|[:\0]/u.test(child), 'outside-project')
  return path
}

async function read(root: string, path: string) {
  const file = await open(scoped(root, await realpath(resolve(root, path))), 'r')
  try {
    const stat = await file.stat()
    requireZotero(stat.isFile() && stat.size <= BIBLIOGRAPHY_BYTES, 'invalid-input')
    return await file.readFile('utf8')
  } finally {
    await file.close()
  }
}

export async function runZoteroSync(args: string[], options: Options = {}) {
  const stdout = options.stdout ?? console.log, stderr = options.stderr ?? console.error
  if (!args.length || args.length === 1 && ['--help', '-h'].includes(args[0]!)) {
    stdout(help)
    return 0
  }
  try {
    const [command, ...rest] = args
    requireZotero(command === 'pull' || command === 'preview' || command === 'apply', 'invalid-command')
    const { values } = parseArgs({ args: rest, options: {
      library: { type: 'string' }, collection: { type: 'string' }, input: { type: 'string' },
      out: { type: 'string' }, after: { type: 'string' }, tag: { type: 'string', multiple: true },
      approve: { type: 'string' },
    } })
    const { library, collection, input, out, after, approve } = values
    requireZotero(library && collection, 'missing-scope')
    const root = await realpath(options.cwd ?? process.cwd())
    const token = (options.env ?? process.env).CLOUDSPIRE_ZOTERO_API_KEY
    requireZotero(token, 'missing-or-invalid-key')
    const access = { library, collection, token, project: fingerprint(root), transport: options.transport }
    if (command === 'pull') {
      requireZotero(out && /\.json$/iu.test(out) && input === undefined && !values.tag && approve === undefined, 'invalid-options')
      const file = scoped(root, join(await realpath(dirname(resolve(root, out))), basename(out)))
      const result = await pullZotero(access, after === undefined ? undefined : await read(root, after))
      await writeFile(file, JSON.stringify(result), { flag: 'wx', mode: 0o600 })
      const { status, version, removed, omitted } = result.cloudspire
      stdout(JSON.stringify({ status, version, count: result.items.length, removed, omitted }))
      return status === 'partial' ? 2 : 0
    }
    requireZotero(input && out === undefined && after === undefined &&
      (command === 'apply' ? !!approve && /^[a-f0-9]{64}$/u.test(approve) : approve === undefined), 'invalid-options')
    const result = await syncZotero(access, await read(root, input), values.tag ?? [], approve)
    stdout(JSON.stringify(result))
    return result.status === 'partial' ? 2 : 0
  } catch (error) {
    stderr('zotero-sync ' + (error instanceof ZoteroError ? error.message : 'invalid-arguments-file-or-response'))
    return 1
  }
}
