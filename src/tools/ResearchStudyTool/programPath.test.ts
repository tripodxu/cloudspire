import { expect, test } from 'bun:test'
import { invokedProgram } from './programPath.js'

test('associates one literal interpreter invocation with its exact script, not a later argument', () => {
  for (const [command, path] of [
    ['python /tmp/analysis.py', '/tmp/analysis.py'],
    ['  python3.13 -I -B "/资料/实验 1.py" --input "/数据/一 月.csv" --fold=3 ', '/资料/实验 1.py'],
    ["'/work/tools dir/python3' -u '/work/test script.py' --limit -0.1 /work/other.py", '/work/test script.py'],
    ['Rscript --vanilla /lab/input.R --quiet', '/lab/input.R'],
    ['julia --project=. --startup-file=no /compute/a.jl 2', '/compute/a.jl'],
    ['julia --threads=2 /compute/a.jl --output /data/out', '/compute/a.jl'],
    ['node --no-warnings /lab/validate.mjs --source=/data/series.csv', '/lab/validate.mjs'],
    ['bun /work/review.ts', '/work/review.ts'],
    ["bun run '/work/复核 程序.ts' --name '短 序列'", '/work/复核 程序.ts'],
  ] as const) expect(invokedProgram('Bash', command)?.script).toBe(path)
})

test('PowerShell preserves Windows paths and requires invocation for a quoted executable', () => {
  for (const [command, path] of [
    ['Python.EXE -I -B "D:\\资料 目录\\运行.py" --label "数据 一"', 'D:\\资料 目录\\运行.py'],
    ['py -3.13 -B C:\\单次\\run.py', 'C:\\单次\\run.py'],
    ['C:/tools/python3.exe -I D:/单次/run.py', 'D:/单次/run.py'],
    ["& 'C:\\Program Files\\Python\\python.exe' 'E:\\Lab Data\\run.py' --limit 2", 'E:\\Lab Data\\run.py'],
    ['Rscript.exe --vanilla C:\\a\\run.r', 'C:\\a\\run.r'],
    ['node C:/work/check.cjs --input D:/readings.csv', 'C:/work/check.cjs'],
    ['bun.exe run "D:\\work\\file 1.ts"', 'D:\\work\\file 1.ts'],
  ] as const) expect(invokedProgram('PowerShell', command)?.script).toBe(path)
})

test('rejects non-script operations, indirect execution, malformed words and shell expressions', () => {
  for (const command of [
    'echo python /work/source.py', 'cat /work/source.py', 'env python /work/source.py',
    '/work/source.py', 'python', 'python -c /work/source.py', 'python -m /work/source.py',
    'python --version /work/source.py', 'Rscript -e /work/script.R', 'julia -e /work/x.jl',
    'node --eval /work/code.js', 'node --check /work/code.js', 'bun test /work/code.ts',
    'python /work/a.R', 'node /work/a.py', 'python /work/x.py.bak', 'julia /work/x.jl/',
    'python /work/x.py && echo ok', 'python /work/x.py | cat', 'python /work/x.py >/tmp/save',
    'python /work/x.py 2>&1', 'python /work/x.py <in', 'python /work/x.py; true',
    'python /work/x.py\npwd', 'python /work/x.py\r', 'python /work/x.py &',
    'python /work/x.py # done', 'python /work/x.py --limit $(nproc)',
    'python /work/x.py \u0060date\u0060', 'python "/work/$name.py"', 'python /work/{a,b}.py',
    'python /work/x*.py', 'python /work/x[1].py', 'python /work/x?.py',
    'python "/work/a.py', 'python /work/"a".py', "python '/work/a.py'bad",
    'python /work/a\\ b.py', 'python /work/x.py --input /work/../data',
    'python /work/a.py --eval=1', 'python /work/x.py \u0000', 'python /work/a\u202eb.py',
  ]) expect(invokedProgram('Bash', command)).toBeUndefined()
})

test('rejects ambiguous paths, shells and excessive inputs without guessing the host platform', () => {
  for (const path of ['a.py', './a.py', '../a.py', '~/a.py', '//host/a.py', '/./a.py', '/a/../b.py',
    '/a//b.py', 'C:/work/a.py', 'C:\\work\\a.py', '/mnt/x\\a.py']) {
    expect(invokedProgram('Bash', 'python "' + path + '"')).toBeUndefined()
  }
  for (const command of [
    'python /work/source.py', 'python C:file.py', 'python \\lab\\a.py', 'python \\\\host\\lab\\a.py',
    'python C:\\lab\\..\\a.py', 'python C:\\lab\\a.py:alternate.py', 'python C:\\lab.\\a.py',
    'python C:\\lab\\\\a.py', 'python C:\\lab\\NUL.py', 'python C:\\lab/a.py',
    'python C:\\lab\\COM¹.py', 'python C:\\lab\\Lpt2.txt\\a.py',
    'python \'C:\\lab\\a"b.py\'', 'python C:\\a.py --input \'C:\\x"y\'',
    '"C:\\Python\\python.exe" C:\\lab\\a.py', '& $python C:\\run.py',
    '& "C:\\tools\\python.exe" -c C:\\file.py', 'py -m C:\\file.py',
    'python.exe C:\\run.py; Write-Output ok', 'python C:\\run.py | Out-Null',
    'python C:\\run.py --% stuff', 'python C:\\run.py @args', 'python "C:\\$name.py"',
    'python C:\\a.py \u0060n', 'python C:\\a.py $(Get-Date)', 'python.exe C:\\a.py *> out',
  ]) expect(invokedProgram('PowerShell', command)).toBeUndefined()
  for (const tool of ['mcp__example__Bash', 'TaskOutput', 'Read', 'bash']) {
    expect(invokedProgram(tool, 'python /work/run.py')).toBeUndefined()
  }
  for (const value of [null, 0, {}, [], '', 'python /' + 'a'.repeat(9000) + '.py', 'python /a.py' + ' x'.repeat(200)]) {
    expect(invokedProgram('Bash', value)).toBeUndefined()
  }
})
