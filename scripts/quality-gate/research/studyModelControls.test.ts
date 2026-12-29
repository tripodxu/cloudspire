import { expect, test } from 'bun:test'
import { buildProviderManagedEnv } from '../../../src/server/services/providerRuntimeEnv'
import { get3PModelCapabilityOverride } from '../../../src/utils/model/modelSupportOverrides'
import { runWithAgentProviderRoute } from '../../../src/utils/model/providerEnvScope'
import { studyModelControls } from './studyModelControls'

test('retains the selected preset’s reasoning constraints without copying its managed environment', () => {
  const model = 'glm-5.3'
  const managed = buildProviderManagedEnv({
    id: 'fixture', name: 'Fixture', presetId: 'zhipuglm', apiKey: 'fake-key',
    baseUrl: 'https://fixture.invalid', apiFormat: 'anthropic', runtimeKind: 'anthropic_compatible',
    models: { main: model, opus: model + '[1m]', sonnet: model, haiku: 'other' },
    imageGeneration: { model: 'image', apiKey: 'fake-image-key' },
  })
  const env = studyModelControls(model, managed)
  expect(env).toEqual({
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: 'thinking,required_thinking,effort,max_effort',
  })
  runWithAgentProviderRoute({ providerId: 'fixture', providerName: 'Fixture', model, env }, () => {
    expect(get3PModelCapabilityOverride(model, 'required_thinking')).toBe(true)
    expect(get3PModelCapabilityOverride(model, 'xhigh_effort')).toBe(false)
  })
})

test('preserves the CLI’s first matching tier and the caller’s model spelling, filtering even inside a capability list', () => {
  expect(studyModelControls('vendor/Model', {
    ANTHROPIC_DEFAULT_FABLE_MODEL: ' VENDOR/model:1M ',
    ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES:
      ' THINKING, adaptive_thinking, Interleaved_thinking, fake-key, effort, thinking, xhigh_effort ',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'vendor/Model',
    ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: 'required_thinking',
    CLAUDE_CODE_EXTRA_BODY: '{"force":true}',
    CLOUDSPIRE_SEND_DISABLED_THINKING: '1',
    ANTHROPIC_AUTH_TOKEN: 'fake-token',
  })).toEqual({
    ANTHROPIC_DEFAULT_FABLE_MODEL: 'vendor/Model',
    ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES:
      'thinking,adaptive_thinking,interleaved_thinking,effort,xhigh_effort',
  })
})

test('explicit opt-outs stay disabled even when a lower-priority mapping would enable thinking', () => {
  for (const capabilities of ['none', '', 'unrecognized']) {
    expect(studyModelControls('model', {
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'model',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'model',
      ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES: capabilities,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'model',
      ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES: 'thinking',
    })).toEqual({
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'model',
      ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES: 'none',
    })
  }
})

test('does not infer overrides for an unpinned model, a namespace mismatch or a first-party route', () => {
  const managed = {
    ANTHROPIC_MODEL: 'model',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'vendor/model',
    ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: 'thinking',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'model',
  }
  expect(studyModelControls('model', managed)).toEqual({})
  expect(studyModelControls('vendor/model', { ...managed, ANTHROPIC_BASE_URL: 'https://api.anthropic.com' })).toEqual({})
})
