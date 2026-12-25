import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render } from '@testing-library/react'
import '@testing-library/jest-dom'
import { describe, expect, it } from 'vitest'
import { BrandSeal } from './BrandSeal'

describe('BrandSeal', () => {
  it.each(['sm', 'md', 'lg', 'xl'] as const)('uses the installer mark at %s without duplicate accessible names', size => {
    const source = readFileSync(resolve(__dirname, '../../../src-tauri/app-icon.svg'), 'utf8')
    const original = new DOMParser().parseFromString(source, 'image/svg+xml')
    const { container } = render(<BrandSeal size={size} />)
    const paths = (node: ParentNode) => Array.from(node.querySelectorAll('path'), item => item.getAttribute('d'))
    expect(paths(container)).toEqual(paths(original))
    const svg = container.querySelector('svg')!
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveAttribute('fill', 'var(--color-brand)')
    expect(svg.querySelector('path[fill]')).toHaveAttribute('fill', 'var(--color-spire-facet)')
  })
})
