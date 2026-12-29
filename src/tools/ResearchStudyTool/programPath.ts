// Receipt correlation only. Never execute a command, infer permission or
// resolve a path against the current machine's cwd, PATH or filesystem.
function absolute(path: string, windows: boolean) {
  if (path.length > 4096) return false
  if (windows ? !/^[a-z]:[\\/]/i.test(path) : !path.startsWith('/')) return false
  const tail = path.slice(windows ? 3 : 1)
  const separator = windows ? path[2]! : '/'
  if (tail.includes(':') || tail.includes(separator === '/' ? '\\' : '/')) return false
  const device = /^(?:con|prn|aux|nul|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i
  return tail.split(separator).every(part => part && part !== '.' && part !== '..' &&
    (!windows || (!/[. ]$/.test(part) && !device.test(part))))
}

// A bounded subset of whole literal words. No expansion, concatenated
// quoting, shell escapes or additional statements, even inside quotes.
function literalWords(command: string, windows: boolean) {
  if (command.length > 8192 || /[^\p{L}\p{M}\p{N}\t .+_:/\\='&"-]/u.test(command)) return
  let text = command.trim()
  if (windows && /^&[ \t]/.test(text)) text = text.slice(1).trimStart()
  else if (windows && /^['"]/.test(text)) return
  if (text.includes('&') || (!windows && text.includes('\\'))) return
  const word = /(?:'([^'"]+)'|"([^'"]+)"|([^'"\s]+))(?:[ \t]+|$)/y
  const words: string[] = []
  while (word.lastIndex < text.length) {
    const match = word.exec(text)
    if (!match || words.length >= 64) return
    const value = match[1] ?? match[2] ?? match[3]!
    if (value.includes('\t') || value.endsWith('\\') || /(?:^|[=\\/])\.\.(?:[\\/]|$)/.test(value)) return
    words.push(value)
  }
  return words
}

// Only standalone switches that do not replace the script with another
// operation. Keep the absolute script argument verbatim for artifact matching.
export function invokedProgram(tool: string, command: unknown): { script: string, files: string[] } | undefined {
  const windows = tool === 'PowerShell'
  if ((!windows && tool !== 'Bash') || typeof command !== 'string') return
  const words = literalWords(command, windows)
  if (!words || words.length < 2) return
  const executable = words[0]!
  if (/[\\/]/.test(executable) && !absolute(executable, windows)) return
  const file = executable.split(/[\\/]/).at(-1)!
  const name = windows ? file.toLowerCase().replace(/\.exe$/, '') : file
  let index = 1
  let extension: RegExp
  if (/^python(?:3(?:\.\d{1,2})?)?$/.test(name) || (windows && name === 'py')) {
    extension = /\.py$/i
    if (name === 'py' && /^-3(?:\.\d{1,2})?$/.test(words[index]!)) index++
    while (/^-(?:I|B|E|S|s|u|O|OO|P)$/.test(words[index] ?? '')) index++
  } else if (name === (windows ? 'rscript' : 'Rscript')) {
    extension = /\.r$/i
    while (/^--(?:vanilla|no-save|no-restore|no-environ|no-site-file|no-init-file)$/.test(words[index] ?? '')) index++
  } else if (name === 'julia') {
    extension = /\.jl$/i
    while (/^--(?:project=\.|startup-file=no|threads=(?:auto|[1-9]\d*))$/.test(words[index] ?? '')) index++
  } else if (name === 'node') {
    extension = /\.[cm]?js$/i
    while (/^--(?:no-warnings|enable-source-maps)$/.test(words[index] ?? '')) index++
  } else if (name === 'bun') {
    extension = /\.(?:[cm]?[jt]s|[jt]sx)$/i
    if (words[index] === 'run') index++
  } else return
  const script = words[index]
  if (!script || !absolute(script, windows) || !extension.test(script)) return
  if (words.slice(index + 1).some(arg => /^(?:-[cme]|--eval)(?:=|$)/.test(arg))) return
  // Any literal file argument can indicate shared data. The flag name
  // cannot prove whether the program actually consumed or produced it.
  const files = words.slice(index + 1).map(arg => arg.replace(/^--?[\w.-]+=/, ''))
    .filter(arg => absolute(arg, windows))
  return { script, files }
}
