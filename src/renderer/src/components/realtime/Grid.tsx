import type { JSX } from 'react'
import { useId, useMemo } from 'react'
import { Maximize2 } from 'lucide-react'
import { realtimeRuleLabel, type RealtimeAction, type RealtimeSummary } from '@shared/realtimeAgents'
import type { PricePoint } from '@renderer/store/realtimeStore'
import { useRealtime } from '@renderer/store/realtimeStore'
import { cn, px, signedMoney, signedPct } from '@renderer/lib/format'
import { RowActivity } from './Activity'
import { useSymbolDecisions } from './decisions'
import { rowKey, type Ordering, type RowKey } from './order'

/**
 * Every watched name at once. One tile per row of the watchlist, carrying
 * what the focused view says in its first screenful — the live price and the
 * session's move, the model's last word with its distribution, the position
 * if there is one, and the recent checks — so a book of six can be read
 * without opening any of them. Tiles drag into the same order as the list.
 */
const COLOR: Record<RealtimeAction, string> = { buy: 'var(--color-up)', sell: 'var(--color-down)', hold: 'var(--color-muted)' }
const WORD: Record<RealtimeAction, string> = { buy: 'Up', sell: 'Down', hold: 'Flat' }
const ORDER: RealtimeAction[] = ['buy', 'sell', 'hold']

/** The tile's chart: the session's samples as a line over a soft fill, in the move's colour. */
function TileChart({ points, tone }: { points: PricePoint[]; tone: 'up' | 'down' | 'muted' }): JSX.Element {
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const w = 300
  const h = 64
  const path = useMemo(() => {
    const pts = points.slice(-600)
    if (pts.length < 2) return null
    let lo = Infinity
    let hi = -Infinity
    for (const p of pts) {
      if (p.p < lo) lo = p.p
      if (p.p > hi) hi = p.p
    }
    const range = hi - lo || 1
    const xy = pts.map((p, i) => [(i / (pts.length - 1)) * w, h - 3 - ((p.p - lo) / range) * (h - 8)] as const)
    const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
    return { line, area: `${xy[0][0].toFixed(1)},${h} ${line} ${xy[xy.length - 1][0].toFixed(1)},${h}` }
  }, [points])
  const color = tone === 'up' ? 'var(--color-up)' : tone === 'down' ? 'var(--color-down)' : 'var(--color-muted)'
  if (!path) return <div className="h-16 flex items-center justify-center text-2xs text-text-3">Waiting for prices…</div>
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden className="block">
      <defs>
        <linearGradient id={`t${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.2" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={path.area} fill={`url(#t${gid})`} />
      <polyline points={path.line} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** The up / down / flat split as one bar: each answer's share of the probability, the model's pick at full strength. */
function Split({ probabilities, action }: { probabilities: Partial<Record<RealtimeAction, number>>; action: RealtimeAction }): JSX.Element {
  const parts = ORDER.filter((a) => (probabilities[a] ?? 0) > 0)
  const total = parts.reduce((s, a) => s + (probabilities[a] ?? 0), 0) || 1
  return (
    <div className="flex h-1.5 gap-[2px] mt-2 rounded-full overflow-hidden" title={ORDER.filter((a) => probabilities[a] !== undefined).map((a) => `${WORD[a]} ${Math.round((probabilities[a] ?? 0) * 100)}%`).join(' · ')}>
      {parts.map((a) => (
        <span key={a} className="h-full rt-gauge first:rounded-l-full last:rounded-r-full" style={{ width: `${((probabilities[a] ?? 0) / total) * 100}%`, background: COLOR[a], opacity: a === action ? 1 : 0.4 }} />
      ))}
    </div>
  )
}

function SymbolTile({ s, symbol, active, onSelect, onOpen, ordering, keys }: { s: RealtimeSummary; symbol: string; active: boolean; onSelect: () => void; onOpen: () => void; ordering: Ordering; keys: readonly RowKey[] }): JSX.Element {
  const { config, state } = s
  const samples = useRealtime((x) => x.samples[symbol])
  const points = samples ?? []
  const { latest, judged } = useSymbolDecisions(config.id, symbol)
  const last = points[points.length - 1]?.p ?? state.lastQuotes[symbol] ?? null
  const change = points.length >= 2 && points[0].p > 0 ? ((points[points.length - 1].p - points[0].p) / points[0].p) * 100 : null
  const tone: 'up' | 'down' | 'muted' = change === null ? 'muted' : change >= 0 ? 'up' : 'down'
  const position = state.ledger.positions.find((p) => p.symbol === symbol) ?? null
  const upnl = position && last ? (last - position.avgCost) * position.qty : null
  const v = judged?.d.verdict ?? null
  const key = rowKey(config.id, symbol)
  const drag = ordering.dragProps(key, keys)
  const dragging = ordering.dragKey === key
  const over = ordering.over?.key === key ? ordering.over.side : null
  return (
    <div
      {...drag}
      role="button"
      tabIndex={0}
      aria-current={active ? 'true' : undefined}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className={cn('group card p-3.5 flex flex-col cursor-pointer select-none', active && 'ring-1 ring-[var(--ring)]', dragging && 'opacity-40', over === 'before' && 'rt-drop-l', over === 'after' && 'rt-drop-r')}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[14px] font-semibold tracking-[-0.01em] truncate">{symbol}</span>
            {config.status !== 'running' && <span className="text-2xs text-text-3">Paused</span>}
            {state.buyLocked && <span className="text-2xs text-warn">Locked</span>}
          </div>
          <div className="text-2xs text-text-3 truncate mt-0.5 nums">
            {position ? (
              <>
                <span className="text-accent font-medium">Long</span> {position.qty} @ {px(position.avgCost)}
                {upnl !== null && <span className={cn('ml-1.5 font-medium', upnl >= 0 ? 'text-up' : 'text-down')}>{signedMoney(upnl)}</span>}
              </>
            ) : (
              'No position'
            )}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[13px] font-medium nums">{last !== null ? px(last, true) : '—'}</div>
          <div className={cn('text-xs font-medium nums mt-0.5', change === null ? 'text-text-3' : change >= 0 ? 'text-up' : 'text-down')}>{change === null ? '—' : signedPct(change)}</div>
        </div>
        <button
          type="button"
          className="btn-icon shrink-0 -mr-1.5 -mt-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
          title={`Open ${symbol}`}
          aria-label={`Open ${symbol}`}
          onClick={(e) => {
            e.stopPropagation()
            onOpen()
          }}
        >
          <Maximize2 size={13} />
        </button>
      </div>

      <div className="mt-3 -mx-0.5">
        <TileChart points={points} tone={tone} />
      </div>

      <div className="mt-2.5">
        {v ? (
          <>
            <div className="flex items-baseline gap-2">
              <span className="text-[15px] font-semibold leading-none" style={{ color: v.action === 'hold' ? 'var(--color-text)' : COLOR[v.action] }}>
                {WORD[v.action]}
              </span>
              <span className="text-sm font-medium nums" style={{ color: v.action === 'hold' ? 'var(--color-text)' : COLOR[v.action] }}>
                {Math.round((v.probabilities[v.action] ?? 0) * 100)}%
              </span>
              <span className="flex-1" />
              <span className="text-2xs text-text-3 nums" title="How peaked the up / down / flat split is">
                Confidence {v.confidence.toFixed(2)}
              </span>
            </div>
            <Split probabilities={v.probabilities} action={v.action} />
          </>
        ) : (
          <div className="text-2xs text-text-3">{latest ? latest.d.detail : 'No checks yet'}</div>
        )}
        {latest && (
          <div className={cn('text-2xs mt-2 truncate', latest.d.outcome === 'blocked' ? 'text-warn' : latest.d.outcome === 'error' ? 'text-down' : 'text-text-3')} title={latest.d.detail}>
            {realtimeRuleLabel(latest.d.rule)}
            {latest.d.fill ? ` · ${latest.d.fill.side === 'buy' ? 'bought' : 'sold'} ${latest.d.fill.qty} at ${px(latest.d.fill.price)}` : ''}
          </div>
        )}
      </div>

      <RowActivity s={s} symbol={symbol} className="mt-auto pt-2.5" />
    </div>
  )
}

export interface RowGroup {
  title: string
  rows: { s: RealtimeSummary; symbol: string }[]
}

export function SymbolGrid({ groups, active, onSelect, onOpen, ordering }: { groups: RowGroup[]; active: { id: string; symbol: string } | null; onSelect: (k: { id: string; symbol: string }) => void; onOpen: (k: { id: string; symbol: string }) => void; ordering: Ordering }): JSX.Element {
  return (
    <div className="flex-1 min-w-0 min-h-0 overflow-y-auto px-5 pb-5 pt-3.5">
      {groups.map((g) => {
        // Each market is its own list, as it is on the left: a tile drags
        // among its own kind, and the two views stay in the same order.
        const keys = g.rows.map((r) => rowKey(r.s.config.id, r.symbol))
        return (
          <div key={g.title} className="mb-5 last:mb-0">
            <div className="flex items-baseline gap-2 pb-2 px-0.5">
              <span className="eyebrow">{g.title}</span>
              <span className="text-2xs text-text-3 nums">{g.rows.length}</span>
            </div>
            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(288px, 1fr))' }}>
              {g.rows.map((r) => (
                <SymbolTile
                  key={rowKey(r.s.config.id, r.symbol)}
                  s={r.s}
                  symbol={r.symbol}
                  active={active?.id === r.s.config.id && active.symbol === r.symbol}
                  onSelect={() => onSelect({ id: r.s.config.id, symbol: r.symbol })}
                  onOpen={() => onOpen({ id: r.s.config.id, symbol: r.symbol })}
                  ordering={ordering}
                  keys={keys}
                />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
