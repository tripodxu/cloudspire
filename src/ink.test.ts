import { expect, spyOn, test } from 'bun:test'
import { PassThrough } from 'node:stream'
import { createElement } from 'react'
import type { RenderOptions } from './ink.js'

function terminal() {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const stderr = new PassThrough()
  let output = ''
  stdout.on('data', chunk => { output += chunk.toString() })
  return {
    options: { stdout, stdin, stderr, exitOnCtrlC: false, patchConsole: false } as unknown as RenderOptions,
    output: () => output,
    close: () => {
      stdin.destroy()
      stdout.destroy()
      stderr.destroy()
    },
  }
}

test('importing terminal primitives keeps the renderer dormant until the first render', async () => {
  const renderer = require.resolve('./ink/root.ts')
  const ink = await import('./ink.js')
  expect(ink.Text).toBeDefined()
  expect(Boolean(require.cache[renderer])).toBe(false)
  const { default: instances } = await import('./ink/instances.js')
  const config = await import('./utils/config.js')
  const read = spyOn(config, 'getGlobalConfig').mockReturnValue({ theme: 'dark' } as ReturnType<typeof config.getGlobalConfig>)
  const first = terminal()
  const second = terminal()
  try {
    const app = await ink.render(createElement(ink.Text, null, 'first'), first.options)
    try {
      expect(instances.has(first.options.stdout!)).toBe(true)
      app.rerender(createElement(ink.Text, null, 'updated'))
    } finally {
      app.unmount()
      app.cleanup()
    }
    expect(instances.has(first.options.stdout!)).toBe(false)
    expect(first.output()).toContain('updated')

    const root = await ink.createRoot(second.options)
    try {
      expect(instances.has(second.options.stdout!)).toBe(true)
      root.render(createElement(ink.Text, null, 'second'))
    } finally {
      root.unmount()
    }
    expect(second.output()).toContain('second')
    expect(instances.has(second.options.stdout!)).toBe(false)
  } finally {
    first.close()
    second.close()
    read.mockRestore()
  }
})
