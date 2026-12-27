import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LibraryBig, BookOpen, Power } from 'lucide-react'
import { afterEach, expect, it, vi } from 'vitest'
import { ResearchHeader, ResearchStart } from '@/components/research/ResearchHeader'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { ensureLocaleLoaded, isLocaleLoaded, translate } from '@/i18n/catalog'

afterEach(cleanup)

it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('keeps the named action, scope and closing control accessible in %s', async locale => {
  await ensureLocaleLoaded(locale)
  expect(isLocaleLoaded(locale)).toBe(true)
  const title = translate(locale, 'research.library.title')
  const enable = translate(locale, 'research.library.enable')
  const disable = translate(locale, 'research.library.disable')
  const scope = 'D:/a/long/project/path/that/does/not/fit/in/the/available/column'
  const open = vi.fn()
  const close = vi.fn()
  const { rerender } = render(
    <ResearchStart icon={LibraryBig} title={title} intro={translate(locale, 'research.library.intro')}
      status={translate(locale, 'research.library.closed')} note={translate(locale, 'research.library.scope')}
      features={[[BookOpen, translate(locale, 'research.library.useRead')]]}>
      <Button onClick={open}>{enable}</Button>
    </ResearchStart>,
  )
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: enable }))
  expect(open).toHaveBeenCalledOnce()
  rerender(
    <ResearchHeader icon={LibraryBig} title={title} scope={scope}>
      <IconButton label={disable} icon={<Power size={16} strokeWidth={1.75} />} onClick={close} />
    </ResearchHeader>,
  )
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(title)
  expect(screen.getByText(scope)).toHaveAttribute('title', scope)
  fireEvent.click(screen.getByRole('button', { name: disable }))
  expect(close).toHaveBeenCalledOnce()
})
