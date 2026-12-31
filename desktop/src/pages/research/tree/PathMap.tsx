import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { ChevronDown, ChevronRight, ChevronUp, Crosshair, GitBranch, Maximize, Minus, Pause, Pin, Plus, Search, Star, X } from 'lucide-react'
import { Badge, type Tone } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { useTreeTranslation as useTranslation } from './treeLanguage'
import { treePath, type ResearchNode, type TreeView } from '../../../../../src/shared/researchTree'
import { nodeText } from './record'

const tone: Record<ResearchNode['status'], Tone> = {
  supported: 'success', completed: 'success', failed: 'danger', refuted: 'danger', running: 'info',
  pending: 'neutral', unverified: 'neutral', blocked: 'warning', disputed: 'warning', stopped: 'warning',
}

export function NodeStatus({ node, compact = false }: { node: ResearchNode; compact?: boolean }) {
  const t = useTranslation()
  return <Badge tone={node.outdated ? 'warning' : tone[node.status]} size="sm" wrap>
    {node.outdated ? t(compact ? 'research.tree.recheck' : 'research.tree.outdated') : t(`research.tree.status.${node.status}`)}
  </Badge>
}

type Point = { node: ResearchNode, depth: number, y: number, children: Point[], parent?: Point }
const stepX = 226
const stepY = 94
const boxWidth = 184
const boxHeight = 76
const edge = 12

/** Parent-first rows form a tree even when a newer branch was appended well after a sibling.
 * Assign one lane per leaf. Use an explicit stack so deep paths cannot exhaust the call stack. */
export function positionNodes(nodes: ResearchNode[], collapsed: ReadonlySet<string>) {
  const byId = new Map<string, Point>()
  for (const node of nodes) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined
    const point: Point = { node, parent, depth: parent ? parent.depth + 1 : 0, y: 0, children: [] }
    parent?.children.push(point)
    byId.set(node.id, point)
  }
  const root = byId.get(nodes[0]!.id)!
  const stack = [root]
  const points: Point[] = []
  let width = 0
  let height = 0
  while (stack.length) {
    const p = stack.pop()!
    width = Math.max(width, p.depth * stepX + boxWidth)
    points.push(p)
    if (!p.children.length || collapsed.has(p.node.id)) {
      p.y = height + boxHeight / 2 + edge
      height += stepY
    } else {
      p.children.sort((a, b) => Number(!!b.node.priority) - Number(!!a.node.priority))
      for (let i = p.children.length - 1; i >= 0; i--) stack.push(p.children[i]!)
    }
  }
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!
    if (p.y === 0) p.y = (p.children[0]!.y + p.children.at(-1)!.y) / 2
  }
  return { points, byId, width: width + edge * 2, height: height + edge * 2 - stepY + boxHeight }
}

type Props = { tree: TreeView, selected: ResearchNode, onSelect: (id: string) => void }

// Search includes folded branches. A #number from a Markdown export always
// refers to insertion order, independently of priority or the current layout.
function TreeSearch({ tree, selected, onSelect, close }: Props & { close: () => void }) {
  const t = useTranslation()
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  useLayoutEffect(() => { input.current?.focus() }, [])
  const query = value.normalize('NFKC').trim().toLowerCase()
  const matches = useMemo(() => {
    if (!query) return []
    if (/^#\d+$/.test(query)) {
      const direct = tree.nodes[Number(query.slice(1)) - 1]
      return direct ? [direct] : []
    }
    return tree.nodes.filter(row => [
      nodeText(row, tree, t), row.text, row.agentId, row.runId, row.id, row.ticketId, ...row.evidence,
      t(`research.tree.kind.${row.kind}`), t(row.outdated ? 'research.tree.outdated' : `research.tree.status.${row.status}`),
    ].some(part => part?.normalize('NFKC').toLowerCase().includes(query)))
  }, [query, tree, t])
  const index = matches.findIndex(row => row.id === selected.id)
  function move(increment: number) {
    if (!matches.length) return
    const start = index < 0 && increment < 0 ? 0 : index
    onSelect(matches[(start + increment + matches.length) % matches.length]!.id)
  }
  return <div className="flex min-w-0 items-center gap-1 border-b border-[var(--color-border)] p-2">
    <Input ref={input} size="sm" containerClassName="min-w-0 flex-1" value={value}
      aria-label={t('research.tree.search')} placeholder={t('research.tree.searchHint')} onChange={e => setValue(e.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') { event.preventDefault(); move(event.shiftKey ? -1 : 1) }
        if (event.key === 'Escape') { event.stopPropagation(); close() }
      }} />
    {query && <span className="text-xs tabular-nums text-[var(--color-text-secondary)]" aria-live="polite">
      {index + 1}/{matches.length}
    </span>}
    <IconButton size="sm" tone="muted" icon={<ChevronUp size={15} strokeWidth={1.75} />}
      label={t('search.findInPage.previousMatch')} disabled={!matches.length} onClick={() => move(-1)} />
    <IconButton size="sm" tone="muted" icon={<ChevronDown size={15} strokeWidth={1.75} />}
      label={t('search.findInPage.nextMatch')} disabled={!matches.length} onClick={() => move(1)} />
    <IconButton size="sm" tone="muted" icon={<X size={15} strokeWidth={1.75} />}
      label={t('search.findInPage.close')} onClick={close} />
  </div>
}

// Keep layout and navigation complete, but mount only nearby cards and the
// current keyboard target. Round to cell boundaries to avoid rerendering on
// every pixel of scroll when following a long or very wide tree.
function useVisiblePoints(viewport: RefObject<HTMLDivElement>, points: Point[], active: Point, zoom: number) {
  const [area, setArea] = useState({ left: 0, top: 0, right: 5, bottom: 8 })
  const large = points.length > 128
  useLayoutEffect(() => {
    const view = viewport.current
    if (!view || !large) return
    function measure() {
      if (!view) return
      const col = stepX * zoom
      const row = stepY * zoom
      const next = {
        left: Math.floor(view.scrollLeft / col) - 2,
        top: Math.floor(view.scrollTop / row) - 2,
        right: Math.ceil((view.scrollLeft + view.clientWidth) / col) + 2,
        bottom: Math.ceil((view.scrollTop + view.clientHeight) / row) + 2,
      }
      setArea(old => old.left === next.left && old.right === next.right &&
        old.top === next.top && old.bottom === next.bottom ? old : next)
    }
    measure()
    view.addEventListener('scroll', measure, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(view)
    return () => {
      observer?.disconnect()
      view.removeEventListener('scroll', measure)
    }
  }, [viewport, large, zoom])
  return useMemo(() => large ? points.filter(p => p === active ||
    p.depth >= area.left && p.depth <= area.right && p.y >= area.top * stepY && p.y <= area.bottom * stepY)
    : points, [large, points, active, area])
}

export function PathMap({ tree, selected, onSelect }: Props) {
  const t = useTranslation()
  const [searching, search] = useState(false)
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [zoom, scale] = useState(1)
  const viewport = useRef<HTMLDivElement>(null)
  const focused = useRef<HTMLButtonElement>(null)
  const keyboard = useRef(false)
  const path = useMemo(() => new Set(treePath(tree, selected.id).map(n => n.id)), [tree, selected.id])
  // A selection made from a finding or a citation reveals its ancestors.
  const folded = useMemo(() => new Set([...closed].filter(id => !path.has(id) || id === selected.id)), [closed, path, selected.id])
  const { points, width, height, byId } = useMemo(() => positionNodes(tree.nodes, folded), [tree.nodes, folded])
  const active = byId.get(selected.id)!
  const collapsed = folded.has(selected.id)
  const visible = useVisiblePoints(viewport, points, active, zoom)

  function locate() {
    const area = viewport.current
    const node = focused.current
    if (!area || !node) return
    const view = area.getBoundingClientRect()
    const item = node.getBoundingClientRect()
    area.scrollTo?.({
      left: area.scrollLeft + item.left - view.left - (area.clientWidth - item.width) / 2,
      top: area.scrollTop + item.top - view.top - (area.clientHeight - item.height) / 2,
    })
  }
  useLayoutEffect(() => {
    locate()
    if (keyboard.current) focused.current?.focus({ preventScroll: true })
    keyboard.current = false
  }, [selected.id, active.y, active.depth, zoom])

  function fit() {
    const view = viewport.current
    if (view) scale(Math.max(0.3, Math.min(1, view.clientWidth / width, view.clientHeight / height)))
  }

  function toggle() {
    const next = new Set(folded)
    if (collapsed) next.delete(selected.id)
    else next.add(selected.id)
    setClosed(next)
  }
  function move(e: KeyboardEvent<HTMLButtonElement>) {
    const index = points.indexOf(active)
    let target: Point | undefined
    switch (e.key) {
      case 'ArrowUp': target = points[index - 1]; break
      case 'ArrowDown': target = points[index + 1]; break
      case 'Home': target = points[0]; break
      case 'End': target = points.at(-1); break
      case 'ArrowLeft':
        if (!collapsed && active.children.length) toggle()
        else target = active.parent
        break
      case 'ArrowRight':
        if (collapsed) toggle()
        else target = active.children[0]
        break
      default: return
    }
    e.preventDefault()
    if (target && target !== active) {
      keyboard.current = true
      onSelect(target.node.id)
    }
  }

  return <div className="min-w-0 overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-border)]">
    <div className="flex flex-wrap items-center gap-1 border-b border-[var(--color-border)] px-2 py-1.5">
      <Button variant="ghost" size="sm" onClick={() => onSelect(points[0]!.node.id)}
        icon={<GitBranch size={14} strokeWidth={1.75} aria-hidden="true" />}>{t('research.tree.root')}</Button>
      {!!active.children.length && <Button variant="ghost" size="sm" onClick={toggle}
        icon={collapsed ? <ChevronRight size={14} strokeWidth={1.75} /> : <ChevronDown size={14} strokeWidth={1.75} />}>
        {t(collapsed ? 'research.tree.unfold' : 'research.tree.fold')}
      </Button>}
      <div className="ms-auto flex items-center gap-0.5">
        <IconButton size="sm" tone="muted" icon={<Search size={15} strokeWidth={1.75} />}
          label={t('research.tree.search')} aria-expanded={searching} onClick={() => search(!searching)} />
        <IconButton size="sm" tone="muted" icon={<Minus size={14} strokeWidth={1.75} />}
          label={t('research.tree.zoomOut')} disabled={zoom <= 0.3} onClick={() => scale(Math.max(0.3, zoom - 0.15))} />
        <Button size="xs" variant="ghost" className="tabular-nums" onClick={() => scale(1)}>{Math.round(zoom * 100)}%</Button>
        <IconButton size="sm" tone="muted" icon={<Plus size={14} strokeWidth={1.75} />}
          label={t('research.tree.zoomIn')} disabled={zoom >= 1.75} onClick={() => scale(Math.min(1.75, zoom + 0.15))} />
        <IconButton size="sm" tone="muted" icon={<Maximize size={14} strokeWidth={1.75} />}
          label={t('research.tree.fit')} onClick={fit} />
        <IconButton size="sm" tone="muted" icon={<Crosshair size={16} strokeWidth={1.75} />}
          label={t('research.tree.locate')} onClick={locate} />
      </div>
    </div>
    {searching && <TreeSearch tree={tree} selected={selected} onSelect={onSelect}
      close={() => { search(false); focused.current?.focus({ preventScroll: true }) }} />}
    <div ref={viewport} className="relative grid h-[clamp(220px,40vh,480px)] overflow-auto overscroll-contain bg-[var(--color-surface-hover)]">
      <div className="relative m-auto overflow-clip" style={{ width: width * zoom, height: height * zoom }}>
        <div role="tree" aria-label={t('research.tree.map')} className="relative origin-top-left"
          style={{ width, height, transform: 'scale(' + zoom + ')' }}>
          <svg aria-hidden="true" width={width} height={height} className="pointer-events-none absolute inset-0">
            {visible.map(({ node, parent, depth, y }) => {
              if (!parent) return null
              const x = edge + depth * stepX
              const half = (stepX - boxWidth) / 2
              return <path key={node.id} fill="none" strokeWidth={path.has(node.id) ? 1.75 : 1.25}
                stroke={path.has(node.id) ? 'var(--color-brand)' : 'var(--color-text-tertiary)'}
                strokeDasharray={node.kind === 'correction' ? '4 3' : undefined}
                d={`M${x - 2 * half} ${parent.y} C${x - half} ${parent.y} ${x - half} ${y} ${x} ${y}`} />
            })}
          </svg>
          {visible.map(({ node, depth, y, children }) => {
            const current = node.id === selected.id
            const name = nodeText(node, tree, t)
            return <button type="button" role="treeitem" key={node.id} aria-level={depth + 1} title={name}
              ref={current ? focused : undefined} aria-selected={current} tabIndex={current ? 0 : -1}
              aria-expanded={children.length ? !folded.has(node.id) : undefined}
              style={{ top: y - boxHeight / 2, left: edge + depth * stepX, width: boxWidth, height: boxHeight }}
              onKeyDown={move} onClick={() => onSelect(node.id)}
              className={`absolute flex cursor-pointer flex-col gap-1 overflow-hidden rounded-[var(--radius-card-inner)] border px-2.5 py-2 text-start focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${current
                ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)]'
                : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-text-secondary)]'}`}>
              <span className="flex h-5 w-full items-center gap-1 overflow-hidden text-xs text-[var(--color-text-secondary)]">
                <span className="min-w-0 flex-1 truncate">{t(`research.tree.kind.${node.kind}`)}</span>
                {node.paused && <Pause size={12} strokeWidth={1.75} aria-label={t('research.tree.paused')} />}
                {node.priority && <Star size={12} strokeWidth={1.75} aria-label={t('research.tree.priority')} />}
                {node.shared && <Pin size={12} strokeWidth={1.75} aria-label={t('research.tree.shared')} />}
                <NodeStatus node={node} compact />
              </span>
              <span dir="auto" className="line-clamp-2 text-[13px] leading-[18px] text-[var(--color-text-primary)] [overflow-wrap:anywhere]">{name}</span>
            </button>
          })}
        </div>
      </div>
    </div>
  </div>
}
