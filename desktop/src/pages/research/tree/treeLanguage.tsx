import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/Button'
import { ensureLocaleLoaded, translate, useTranslation, type Locale, type TranslationKey } from '@/i18n'
import { getLocaleCatalogRevision, subscribeLocaleCatalog } from '@/i18n/catalog'
import type { BrainstormClient, SelectionView } from '@/pages/research/brainstorm/client'
import { useSettingsStore } from '@/stores/settingsStore'
import { researchLanguage } from '../../../../../src/shared/researchLanguage'
import { allowsTreeModel, type ResearchNode, type TreeView } from '../../../../../src/shared/researchTree'
import { displayTreeText, translatableFields } from '../../../../../src/shared/researchTreeLanguage'

export type TreeTranslator = ReturnType<typeof useTranslation> & {
  language?: Locale
  translations?: ReadonlyMap<string, string>
}

// A Chinese research turn can be opened under an English application locale.
// An older English project must still offer translation in a Chinese UI.
export function useResearchLanguage(question?: string, requested?: Locale) {
  const setting = useSettingsStore(state => state.locale)
  if (requested === 'zh' || requested === 'zh-TW') return requested
  const language = researchLanguage(question ?? '', setting)
  if (language === 'zh' || language === 'zh-TW') return language
  return setting
}

export function useResearchTranslation(language: Locale, translations?: ReadonlyMap<string, string>): TreeTranslator {
  const revision = useSyncExternalStore(subscribeLocaleCatalog, getLocaleCatalogRevision, getLocaleCatalogRevision)
  useEffect(() => { void ensureLocaleLoaded(language) }, [language])
  return useMemo(() => {
    void revision
    const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(language, key, params)
    return Object.assign(t, { language, translations })
  }, [language, revision, translations])
}

type View = {
  t: TreeTranslator
  client: BrainstormClient
  model?: SelectionView['model']
  key: string
  remember: (id: string, text: string) => void
}

export const TreeLanguage = createContext<View | undefined>(undefined)
export function useTreeTranslation(): TreeTranslator {
  const fallback = useTranslation()
  return useContext(TreeLanguage)?.t ?? fallback
}

export function useTreeLanguage(client: BrainstormClient, language: Locale, tree?: TreeView, model?: SelectionView['model']): View {
  const key = JSON.stringify([tree?.id, tree?.revision, tree?.unavailable, tree?.localOnly, model?.id, language])
  const [cache, set] = useState<{ key: string; values: Map<string, string> }>()
  const t = useResearchTranslation(language, cache?.key === key ? cache.values : undefined)
  function remember(id: string, text: string) {
    set(prev => ({ key, values: new Map(prev?.key === key ? prev.values : []).set(id, text) }))
  }
  return { t, client, model, key, remember }
}

export function NodeTranslation({ tree, node }: { tree: TreeView; node: ResearchNode }) {
  const view = useContext(TreeLanguage)
  const language = view?.t.language
  if (!view || (language !== 'zh' && language !== 'zh-TW') || !node.text) return null
  const translated = view.t.translations?.has(node.id)
  const localized = displayTreeText(node, language) !== node.text
  const eligible = !translated && translatableFields(node, language).length > 0
  if (!eligible && !translated && !localized) return null
  return <div className="space-y-1 text-xs leading-5 text-[var(--color-text-secondary)]">
    {translated && <p role="status">{view.t('research.tree.translated')}</p>}
    {(translated || localized) && <details>
      <summary className="cursor-pointer">{view.t('research.insights.original')}</summary>
      <p className="whitespace-pre-wrap" dir="auto">{node.text}</p>
    </details>}
    {eligible && <Translate key={view.key + node.id} {...{ tree, node, view, language }} />}
  </div>
}

function Translate({ tree, node, view, language }: {
  tree: TreeView; node: ResearchNode; view: View; language: 'zh' | 'zh-TW'
}) {
  const { t, model, client } = view
  const [state, set] = useState<'idle' | 'confirm' | 'sending' | 'error'>('idle')
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  if (!model || node.outdated || !allowsTreeModel(tree, node.id, [], [], node.text)) {
    return <p>{t('research.tree.translationUnavailable')}</p>
  }
  async function send() {
    if (pending.current || !model || state !== 'confirm') return
    const controller = new AbortController()
    pending.current = controller
    set('sending')
    try {
      const result = await client.translateTree(tree.id, {
        expectedRevision: tree.revision, nodeId: node.id, language, modelId: model.id, confirm: true,
      }, controller.signal)
      if (!controller.signal.aborted && !client.closed) view.remember(node.id, result.text)
    } catch {
      if (!controller.signal.aborted) set('error')
    } finally {
      pending.current = undefined
    }
  }
  if (state === 'sending') return <p role="status">{t('research.tree.translating')}</p>
  if (state === 'confirm') return <div className="space-y-1">
    <p>{t('research.tree.translationNotice', { model: model.label })}</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" onClick={() => void send()}>{t('research.tree.confirmTranslation')}</Button>
      <Button size="sm" variant="ghost" onClick={() => set('idle')}>{t('common.cancel')}</Button>
    </div>
  </div>
  return <>
    {state === 'error' && <p role="status">{t('research.tree.translationFailed')}</p>}
    <Button size="sm" variant="ghost" onClick={() => set('confirm')}>{t('research.tree.translate')}</Button>
  </>
}
