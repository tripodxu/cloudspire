import { describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  COST_FABLE_52,
  COST_OPUS_55,
  COST_TIER_2_10,
  COST_TIER_3_15,
  COST_TIER_5_25,
} from './modelCostTiers.js'
import { migrateFileHistorySnapshot } from './fileHistorySnapshot.js'
import { walkProjectDirsUpToHome } from './projectDirs.js'
import { OPENAI_CODEX_REDIRECT_PATH } from '../services/openaiAuth/constants.js'

describe('headless sidecar imports', () => {
  for (const [modulePath, dialog] of [
    ['./ide.ts', 'IdeOnboardingDialog.js'],
    ['../entrypoints/init.ts', 'InvalidConfigDialog.js'],
  ] as const) {
    it(`only keeps ${dialog} in interactive builds`, async () => {
      for (const headless of [false, true]) {
        const build = await Bun.build({
          entrypoints: [resolve(import.meta.dir, modulePath)],
          target: 'bun',
          external: ['*'],
          features: headless ? ['CLOUDSPIRE_HEADLESS_SIDECAR'] : [],
          minify: { syntax: true },
          write: false,
        })
        const output = await build.outputs[0]!.text()
        expect(output.includes(dialog)).toBe(!headless)
      }
    })
  }
})

describe('Wave 1 leaf module contracts', () => {
  it('exposes canonical model cost tier constants without importing model registry', () => {
    expect(COST_TIER_3_15).toMatchObject({ inputTokens: 3, outputTokens: 15 })
    expect(COST_TIER_2_10).toMatchObject({ inputTokens: 2, outputTokens: 10 })
    expect(COST_TIER_5_25).toMatchObject({ inputTokens: 5, outputTokens: 25 })
    expect(COST_OPUS_55).toMatchObject({ inputTokens: 4, outputTokens: 20 })
    expect(COST_FABLE_52).toMatchObject({ inputTokens: 8, outputTokens: 40 })
  })

  it('upgrades legacy file history snapshots to schemaVersion 2 while preserving newer versions', () => {
    const legacy = migrateFileHistorySnapshot({
      messageId: 'msg-1',
      trackedFileBackups: {},
      timestamp: '2026-01-01T00:00:00.000Z',
    })
    expect(legacy.schemaVersion).toBe(2)

    const future = migrateFileHistorySnapshot({
      messageId: 'msg-2',
      trackedFileBackups: {},
      timestamp: '2026-01-01T00:00:00.000Z',
      schemaVersion: 3,
    })
    expect(future.schemaVersion).toBe(3)
  })

  it('stops walking project directories at the repository git root', () => {
    const root = mkdtempSync(join(tmpdir(), 'cloudspire-project-dirs-'))
    try {
      const repoRoot = join(root, 'repo')
      const nested = join(repoRoot, 'packages', 'app')
      mkdirSync(join(repoRoot, '.git'), { recursive: true })
      mkdirSync(nested, { recursive: true })
      writeFileSync(join(repoRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n')

      const walked = walkProjectDirsUpToHome(nested)
      expect(walked).toEqual([
        resolve(nested),
        resolve(join(repoRoot, 'packages')),
        resolve(repoRoot),
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps OPENAI_CODEX_REDIRECT_PATH constant aligned with OAuth callback path', () => {
    expect(OPENAI_CODEX_REDIRECT_PATH).toBe('/auth/callback')
  })
})
