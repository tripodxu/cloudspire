import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation } from '@/i18n'
import type { AccessMode, ConnectionState, Preferences, ReviewLimits, Target, TargetKind } from '@/pages/research/github/client'

type DialogProps = { close(): void; busy: boolean; error?: string }
const hint = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const kinds: TargetKind[] = [
  'repository', 'organization', 'developer', 'topic', 'keyword', 'release',
  'issue', 'pr', 'branch', 'file', 'directory', 'dependency', 'project',
]

function Footer({ busy, close, error, label, disabled }: DialogProps & { label: string; disabled?: boolean }) {
  const t = useTranslation()
  return <>
    {error && <div role="alert" className="text-sm text-[var(--color-error)]">{error}</div>}
    <div className="flex justify-end gap-2">
      <Button variant="secondary" disabled={busy} onClick={close}>{t('research.github.cancel')}</Button>
      <Button type="submit" loading={busy} disabled={disabled}>{label}</Button>
    </div>
  </>
}

// Accept copy/paste from the repository and clone views. Keep the access
// host fixed and never widen a deep link to a repository-wide subscription.
function repository(input: string, host: string) {
  let value = input.trim()
  const address = value.toLowerCase()
  const prefixes = ['https://' + host + '/', 'git@' + host + ':', 'ssh://git@' + host + '/', host + '/']
  const prefix = prefixes.find(p => address.startsWith(p.toLowerCase()))
  if (prefix) value = value.slice(prefix.length)
  value = value.replace(/\/$/, '').replace(/\.git$/i, '')
  return /^(?!-)[a-z\d-]{1,100}(?<!-)\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i.test(value) ? value : ''
}

export function FollowDialog(props: DialogProps & {
  mode: AccessMode; host?: string; submit(value: Target): void; refresh?(value: Target): void
}) {
  const t = useTranslation()
  const [kind, setKind] = useState<TargetKind>('repository')
  const [value, setValue] = useState('')
  const [detail, setDetail] = useState('')
  const [invalid, setInvalid] = useState(false)
  const host = props.host ?? 'github.com'
  const discovery = ['topic', 'organization', 'developer', 'keyword']
  const repo = !discovery.includes(kind)
  const extra = repo && kind !== 'repository'
  const label = kind === 'issue' || kind === 'pr' ? t('research.github.id')
    : kind === 'file' || kind === 'directory' ? t('research.github.path')
    : kind === 'branch' ? t('research.github.branch')
    : kind === 'project' ? t('research.github.paper')
    : kind === 'dependency' ? t('research.github.dependency')
    : t('research.github.release')
  const hintText = kind === 'project' ? t('research.github.paperHint')
    : kind === 'dependency' ? t('research.github.dependencyHint') : undefined
  const disabled = !value.trim() || extra && kind !== 'release' && !detail.trim()
  function follow(send: (target: Target) => void) {
    if (disabled || props.busy) return
    const name = repo ? repository(value, host) : value.trim()
    if (!name) return setInvalid(true)
    send({ kind, value: name, ...(extra && detail.trim() ? { detail: detail.trim() } : {}) })
  }
  return (
    <Modal open onClose={props.close} title={t('research.github.add')} width={450} typography="interface">
      <form className="flex flex-col gap-4" onSubmit={event => {
        event.preventDefault()
        follow(props.submit)
      }}>
        <SelectField<TargetKind> label={t('research.github.kind')} value={kind} options={kinds
          .filter(k => props.mode !== 'private' || !discovery.includes(k))
          .map(k => ({ value: k, label: t(`research.github.kind.${k}`) }))}
          onChange={next => { if (repo === discovery.includes(next)) setValue(''); setKind(next); setDetail(''); setInvalid(false) }} />
        <Input required label={repo ? t('research.github.value') : t(`research.github.kind.${kind}`)}
          value={value} maxLength={repo ? 512 : 256} autoComplete="off" spellCheck={false}
          hint={repo ? t('research.github.linkHint') : undefined} error={invalid ? t('research.github.invalidRepo', { host }) : props.error}
          placeholder={repo ? t('research.github.valueHint') : undefined} onChange={e => { setValue(e.target.value); setInvalid(false) }} />
        {extra && <Input required={kind !== 'release'} label={label} value={detail} maxLength={256} hint={hintText}
          autoComplete="off" spellCheck={false} onChange={e => setDetail(e.target.value)} />}
        {props.refresh ? <>
          {props.mode === 'offline' && <p className={hint}>{t('research.github.enablePublic', { host })}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={props.busy} onClick={props.close}>{t('research.github.cancel')}</Button>
            <Button type="submit" variant="secondary" disabled={disabled || props.busy}>
              {t(props.mode === 'offline' ? 'research.github.followOnly' : 'research.github.follow')}
            </Button>
            <Button loading={props.busy} disabled={disabled} onClick={() => follow(props.refresh!)}>{t('research.github.syncNow')}</Button>
          </div>
        </> : <Footer {...props} error={undefined} label={t('research.github.follow')} disabled={disabled} />}
      </form>
    </Modal>
  )
}

export function AccessDialog(props: DialogProps & { state: ConnectionState; submit(mode: AccessMode, host: string): void }) {
  const t = useTranslation()
  const [host, setHost] = useState(props.state.host)
  const [mode, setMode] = useState(props.state.mode)
  return (
    <Modal open onClose={props.close} title={t('research.github.network')} width={460} typography="interface">
      <form className="flex flex-col gap-4" onSubmit={e => { e.preventDefault(); props.submit(mode, host.trim().toLowerCase()) }}>
        <Input required label={t('research.github.host')} value={host} autoComplete="off" spellCheck={false}
          hint={t('research.github.hostHint')} error={props.error} maxLength={253} onChange={e => setHost(e.target.value)} />
        <SelectField<AccessMode> label={t('research.github.network')} value={mode} onChange={setMode}
          options={(['offline', 'public', 'private'] as const).map(value => ({ value, label: t(`research.github.${value}`) }))} />
        <div className={hint}>
          <p>{t(`research.github.${mode}Hint`)}</p>
          <p>{t('research.github.resetHint')}</p>
        </div>
        <Footer {...props} error={undefined} label={t('research.github.save')}
          disabled={!host.trim() || mode === props.state.mode && host.trim() === props.state.host} />
      </form>
    </Modal>
  )
}

const hours = Array.from({ length: 24 }, (_, i) => ({ value: String(i), label: String(i).padStart(2, '0') + ':00' }))

export function ScheduleDialog(props: DialogProps & { state: ConnectionState; submit(prefs: Preferences): void }) {
  const t = useTranslation()
  const [p, set] = useState(props.state.preferences)
  function hour(key: 'hour' | 'quietStart' | 'quietEnd') {
    return <SelectField label={t(`research.github.${key}`)} value={String(p[key])} options={hours}
      onChange={v => set({ ...p, [key]: Number(v) })} />
  }
  return (
    <Modal open onClose={props.close} title={t('research.github.schedule')} width={500} typography="interface">
      <form className="flex flex-col gap-4" onSubmit={e => { e.preventDefault(); props.submit({ ...p, zone: p.zone.trim() }) }}>
        <p className={hint}>{t('research.github.scheduleHint')}</p>
        <div className="grid grid-cols-2 items-start gap-3">
          <SelectField<Preferences['auto']> label={t('research.github.auto')} value={p.auto}
            disabled={props.state.mode === 'offline'}
            options={(['off', 'hourly', 'daily', 'weekly'] as const).map(value => ({ value, label: t(`research.github.${value}`) }))}
            onChange={auto => set({ ...p, auto })} />
          <SelectField<Preferences['digest']> label={t('research.github.digest')} value={p.digest}
            options={(['daily', 'weekly'] as const).map(value => ({ value, label: t(`research.github.${value}`) }))}
            onChange={digest => set({ ...p, digest })} />
          <Input label={t('research.github.zone')} required value={p.zone} maxLength={80} error={props.error}
            onChange={e => set({ ...p, zone: e.target.value })} />
          {(p.auto === 'weekly' || p.auto === 'daily') && hour('hour')}
        </div>
        <SelectField<Preferences['notify']> label={t('research.github.alerts')} value={p.notify}
          options={(['off', 'important', 'all'] as const).map(value => ({ value, label: t(`research.github.${value}`) }))}
          onChange={notify => set({ ...p, notify })} />
        {p.notify !== 'off' && <div className="grid grid-cols-2 gap-3">{hour('quietStart')}{hour('quietEnd')}</div>}
        <Footer {...props} error={undefined} label={t('research.github.save')} disabled={!p.zone.trim()} />
      </form>
    </Modal>
  )
}

export function ReviewDialog(props: DialogProps & {
  choices: { id: string; label: string }[]
  privateMode: boolean
  submit(ids: string[], consent: boolean, limits: ReviewLimits): void
}) {
  const t = useTranslation()
  const [consent, setConsent] = useState(false)
  const [ids, setIds] = useState(() => [props.choices[0]!.id])
  const [calls, setCalls] = useState('6')
  const [tokens, setTokens] = useState('524288')
  const selected = props.choices.filter(item => ids.includes(item.id))
  const disabled = !selected.length || (props.privateMode && !consent)
  return (
    <Modal open onClose={props.close} title={t('research.github.agent')} width={460} typography="interface">
      <form className="flex flex-col gap-4" onSubmit={e => {
        e.preventDefault()
        if (!props.busy && !disabled) props.submit(selected.map(item => item.id), consent, {
          maxModelCalls: Number(calls), maxModelTokens: Number(tokens), maxContextTokens: Number(tokens) / 2,
        })
      }}>
        <p className="break-words text-sm leading-6">{t('research.github.agentHint', {
          target: selected.length === 1 ? selected[0]!.label : t('research.github.watchlist') + ' (' + selected.length + ')',
        })}</p>
        {props.choices.length > 1 && (
          <fieldset className="flex max-h-44 flex-col gap-2 overflow-y-auto break-all">
            <legend className="mb-2 text-sm font-medium">{t('research.github.watchlist')}</legend>
            {props.choices.map(item => (
              <Checkbox key={item.id} label={item.label} checked={ids.includes(item.id)} disabled={props.busy} onChange={e => {
                setConsent(false)
                setIds(e.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id))
              }} />
            ))}
          </fieldset>
        )}
        <div className="grid grid-cols-2 gap-3">
          <SelectField label={t('research.github.calls')} value={calls}
            options={['1', '3', '6', '9', '12'].map(value => ({ value, label: value }))}
            onChange={value => { setCalls(value); setConsent(false) }} />
          <SelectField label={t('research.github.tokens')} value={tokens}
            options={['65536', '131072', '262144', '524288', '1048576'].map(value => ({ value, label: value }))}
            onChange={value => { setTokens(value); setConsent(false) }} />
        </div>
        <p className={hint}>{t('research.github.budget', { context: Number(tokens) / 2 })}</p>
        {props.privateMode && <Checkbox label={t('research.github.privateConsent')} checked={consent} onChange={e => setConsent(e.target.checked)} />}
        <Footer {...props} label={t('research.github.openAgent')} disabled={disabled} />
      </form>
    </Modal>
  )
}
