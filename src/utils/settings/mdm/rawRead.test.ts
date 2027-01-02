import { expect, spyOn, test } from 'bun:test'
import * as reads from './rawRead.js'
import {
  clearMdmSettingsCache,
  ensureMdmSettingsLoaded,
  getMdmSettings,
  refreshMdmSettings,
} from './settings.js'

test('startup consumes policy A once and polling reads the current policy B', async () => {
  const inherited = process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON
  const policy = (value: string) => ({
    plistStdouts: null,
    hklmStdout: `    Settings    REG_SZ    {"env":{"POLICY_SAMPLE":"${value}"}}`,
    hkcuStdout: null,
  })
  const liveRead = spyOn(reads, 'fireRawRead').mockResolvedValue(policy('B'))
  try {
    process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON = JSON.stringify(policy('stale'))
    reads.startMdmRawRead(async () => policy('A'))
    await ensureMdmSettingsLoaded()
    expect(getMdmSettings().settings.env?.POLICY_SAMPLE).toBe('A')
    expect(liveRead).not.toHaveBeenCalled()
    expect(process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON).toBeUndefined()
    expect((await refreshMdmSettings()).mdm.settings.env?.POLICY_SAMPLE).toBe('B')
    clearMdmSettingsCache()
    await ensureMdmSettingsLoaded()
    expect(getMdmSettings().settings.env?.POLICY_SAMPLE).toBe('B')
    expect(liveRead).toHaveBeenCalledTimes(2)
  } finally {
    liveRead.mockRestore()
    clearMdmSettingsCache()
    if (inherited === undefined) delete process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON
    else process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON = inherited
  }
})

test('legacy environment snapshots cannot replace a live no-policy result', async () => {
  const inherited = process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
    process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON = JSON.stringify({ hklmStdout: 'stale' })
    expect(await reads.fireRawRead()).toEqual({ plistStdouts: null, hklmStdout: null, hkcuStdout: null })
  } finally {
    Object.defineProperty(process, 'platform', platform)
    if (inherited === undefined) delete process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON
    else process.env.CLOUDSPIRE_PREFETCHED_MDM_JSON = inherited
  }
})
