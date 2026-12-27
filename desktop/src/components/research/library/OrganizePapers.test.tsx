import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { translate } from '@/i18n'
import { button, change, deferred, label, language, pick, transport } from '@/components/research/library/catalog.testHelpers'
import { OrganizePapers } from '@/components/research/library/OrganizePapers'

function setup() {
  const { api, grant, post } = transport()
  const props = {
    api, picks: [pick('a', 'file1'), pick('a', 'file2'), pick('b')], current: true, linked: false,
    names: ['First · preprint.pdf · rev1', 'First · journal.pdf · rev2', 'Second · book.pdf · rev3'],
    onClose: vi.fn(), onApplied: vi.fn(),
  }
  return { ...render(<OrganizePapers {...props} />), props, post, grant }
}

const apply = () => button('organizeApply')
const submit = () => fireEvent.click(apply())
const receipt = { total: 2, changedIds: ['a'] }

describe('OrganizePapers', () => {
  it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('reviews the selection with untouched fields in %s', async locale => {
    await language(locale)
    const { props, post } = setup()
    const dialog = screen.getByRole('dialog', { name: label('organize') })
    expect(dialog).toHaveTextContent(label('organizeHint'))
    expect(dialog).not.toHaveTextContent('research.library.')
    for (const name of props.names) expect(dialog).toHaveTextContent(name)
    expect(screen.getByLabelText(label('status'))).toHaveValue('')
    expect(screen.getByLabelText(label('organizeMode'))).toHaveValue('add')
    for (const box of screen.getAllByRole('textbox')) expect(box).toHaveValue('')
    change('folder', '  ')
    change('tags', ' \n\n ')
    expect(apply()).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: translate(locale, 'common.cancel') }))
    expect(props.onClose).toHaveBeenCalledOnce()
    expect(post).not.toHaveBeenCalled()
  })

  it('trims names, preserves punctuation, removes exact names and counts unique editions only once', async () => {
    const { props, post } = setup()
    const update = deferred<typeof receipt>()
    post.mockReturnValueOnce(update.promise)
    change('folder', '  Methods/Tests  ')
    change('status', 'paused')
    change('organizeMode', 'remove')
    change('collections', ' Review \n\n Review\r\nCurrent ')
    change('tags', ' Control; phase 1\ncontrol; phase 1 ')
    change('categories', '文献')
    change('topics', '    ')
    submit()
    expect(post).toHaveBeenCalledExactlyOnceWith('organize', {
      requestId: expect.any(String), expectedPicks: props.picks, mode: 'remove',
      changes: {
        folder: 'Methods/Tests', status: 'paused', collections: ['Review', 'Current'],
        tags: ['Control; phase 1', 'control; phase 1'], categories: ['文献'],
      },
    })
    expect(props.onApplied).not.toHaveBeenCalled()
    expect(apply()).toBeDisabled()
    expect(screen.getByLabelText(label('tags'))).toBeDisabled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).not.toHaveBeenCalled()
    await act(async () => update.resolve(receipt))
    expect(props.onApplied).toHaveBeenCalledExactlyOnceWith(receipt)
  })

  it('validates the trimmed folder, name length and number of values without truncating or posting a partial update', () => {
    const { post } = setup()
    change('status', 'read')
    change('folder', 'f'.repeat(513))
    expect(screen.getByLabelText(label('folder'))).toBeInvalid()
    expect(apply()).toBeDisabled()
    change('folder', '  ' + 'f'.repeat(512) + '  ')
    change('tags', 'x'.repeat(513))
    expect(screen.getByLabelText(label('tags'))).toBeInvalid()
    expect(apply()).toBeDisabled()
    change('tags', 'x'.repeat(512))
    const values = Array.from({ length: 129 }, (_, i) => 'Topic ' + i)
    change('topics', values.join('\n'))
    expect(screen.getByLabelText(label('topics'))).toBeInvalid()
    expect(apply()).toBeDisabled()
    change('topics', values.slice(1).join('\n'))
    expect(apply()).toBeEnabled()
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps drafts and replays an uncertain write only with the same selection and normalized changes', async () => {
    const { post, props } = setup()
    post.mockRejectedValueOnce(new Error('private detail')).mockRejectedValueOnce(new ApiError(409, 'stale'))
      .mockResolvedValueOnce(receipt)
    change('tags', ' Local ')
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent(label('error'))
    expect(screen.getByLabelText(label('tags'))).toHaveValue(' Local ')
    expect(document.body).not.toHaveTextContent('private detail')
    change('tags', 'Local')
    submit()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(label('changed')))
    expect(post.mock.calls[1]).toEqual(post.mock.calls[0])
    change('tags', 'Different')
    submit()
    await waitFor(() => expect(props.onApplied).toHaveBeenCalledExactlyOnceWith(receipt))
    expect(post.mock.calls[2]![1].requestId).not.toBe(post.mock.calls[0]![1].requestId)
  })

  it.each([
    { total: 3, changedIds: ['a'] },
    { total: 2, changedIds: ['unselected'] },
    { total: 2, changedIds: ['a', 'a'] },
  ])('rejects a mismatched receipt %j', async result => {
    const { post, props } = setup()
    post.mockResolvedValueOnce(result)
    change('status', 'read')
    submit()
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(props.onApplied).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
  })
})
