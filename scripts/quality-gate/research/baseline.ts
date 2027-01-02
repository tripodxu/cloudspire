import { access, mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { createSandboxedTestEnvironment } from '../../pr/test-environment.js'
import { removeSandboxDirectory } from '../sandbox.js'

export const RESEARCH_BASE = '137d22aef81f8be1f52b02f00799e8a86703d6c6'
export const STUDY_BASE = '1cbf360dadbd0dd53e0347eb04c7abe46cfbc38a'
export type ResearchBaseline = typeof RESEARCH_BASE | typeof STUDY_BASE
export const candidateRoot = resolve(import.meta.dir, '../../..')

async function artifactsRoot() {
  const artifacts = join(candidateRoot, 'artifacts')
  await mkdir(artifacts, { recursive: true })
  const parent = join(await realpath(candidateRoot), 'artifacts')
  if (await realpath(artifacts) !== parent) throw Error('Unsafe artifact root')
  return parent
}

// Only allow explicit output under this checkout's artifacts directory.
// Validate each existing component before creating its children.
export async function researchEvidenceDirectory() {
  const parent = await artifactsRoot()
  const target = process.env.CLOUDSPIRE_RESEARCH_EVIDENCE
  if (!target) return parent
  const path = relative(parent, resolve(target))
  if (!isAbsolute(target) || !path || path.split(/[\\/]/)[0] === '..' || isAbsolute(path)) throw Error('Choose a directory under artifacts')
  let dir = parent
  for (const part of path.split(/[\\/]/)) {
    dir = join(dir, part)
    await mkdir(dir, { recursive: true })
    if (await realpath(dir) !== dir) throw Error('Unexpected evidence directory')
  }
  return dir
}

/** Export only tracked runtime inputs. Both sides resolve the same local
 * dependencies. No index, checkout, sibling worktree or symlink is modified. */
export async function withBaseline<T>(
  run: (baseline: string, candidate: string) => Promise<T>, ref: ResearchBaseline = RESEARCH_BASE,
): Promise<T> {
  if (ref !== RESEARCH_BASE && ref !== STUDY_BASE) throw Error('Unknown research baseline')
  const parent = await artifactsRoot()
  await access(join(candidateRoot, 'node_modules/zod/package.json'))
  const directory = await mkdtemp(join(parent, 'research-base-'))
  const home = join(directory, 'home')
  const baseline = join(directory, 'src-root')
  try {
    const env = createSandboxedTestEnvironment(home, {
      GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', BUN_CONFIG_AUTO_INSTALL: 'disable',
    })
    await mkdir(baseline)
    async function check(cmd: string[]) {
      const child = Bun.spawn(cmd, {
        cwd: candidateRoot, env, stdin: 'ignore', stdout: 'ignore', stderr: 'inherit',
      })
      const code = await child.exited
      if (code !== 0) throw new Error(cmd[0] + ' exited ' + code)
    }
    const archive = join(directory, 'source.tar')
    await check(['git', 'archive', '--format=tar', '--output=' + archive, ref, '--',
      'bin', 'src', 'stubs', 'scripts', 'runtime', 'adapters', 'package.json', 'preload.ts', 'tsconfig.json', 'bunfig.toml'])
    await check(['tar', '-xf', archive, '-C', baseline])
    await access(join(baseline, 'src/entrypoints/cli.tsx'))
    const zod = await realpath(join(candidateRoot, 'node_modules/zod/package.json'))
    for (const root of [baseline, candidateRoot]) {
      if (await realpath(Bun.resolveSync('zod/package.json', root)) !== zod) {
        throw new Error('The baseline and candidate must use the candidate lockfile installation')
      }
    }
    return await run(baseline, candidateRoot)
  } finally {
    await removeSandboxDirectory(directory)
  }
}
