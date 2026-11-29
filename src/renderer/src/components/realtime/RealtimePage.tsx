import type { JSX } from 'react'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Check, ChartLine, Circle, CircleAlert, LayoutGrid, LoaderCircle, Lock, Pause, Play, Plus, RotateCcw, SlidersHorizontal, StepForward, Trash2 } from 'lucide-react'
import { useRealtime, type PricePoint } from '@renderer/store/realtimeStore'
import { ago, clockTime, cn, countdown, money, px, signedMoney, signedPct, usd } from '@renderer/lib/format'
import { BrandMark, SectionHead, StatusDot } from '@renderer/components/common/Primitives'
import { Field, Segmented, Sheet } from '@renderer/components/common/Sheet'
import { Splitter, usePanelWidth } from '@renderer/components/common/Splitter'
import { etDateOf, formatEt, nextSessionOpen, sessionLabel, type SessionLabel } from '@shared/marketTime'
import { shortSymbol } from '@shared/tickers'
import {
  clampRealtimeGuardrails,
  isContinuousMarket,
  REALTIME_STREAM_LEG_OFF,
  type AssetClass,
  type RealtimeStreamLeg,
  REALTIME_DEFAULT_INTERVAL_SEC,
  REALTIME_DEFAULTS,
  REALTIME_JEV_USD_PER_MTOK_INPUT,
  REALTIME_MAX_INTERVAL_SEC,
  REALTIME_MIN_INTERVAL_SEC,
  realtimeConfigProblem,
  realtimeUsage,
  type RealtimeConfig,
  type RealtimeGuardrails,
  type RealtimeSummary
} from '@shared/realtimeAgents'
import { RealtimeChart } from './RealtimeChart'
import { RowActivity } from './Activity'
import { SymbolGrid, type RowGroup } from './Grid'
import { liveEquity, useLivePrice, useSymbolDecisions } from './decisions'
import { rowKey, useRowOrder, type Ordering, type RowKey } from './order'
import { TickerPicker, type Picked } from './TickerPicker'
import { DecisionPanel } from './DecisionPanel'
import { Feed } from './Feed'
import { SettingsSheet, StatusBar, Welcome } from './Connections'

/**
 * Real time: a watchlist. Every stock the operator watches is a row on the
 * left — ticker, live price, the session's move, a sparkline, the position
 * if there is one — and clicking a row opens it on the right: the live price
 * as the hero, the model's current verdict with its probabilities, and a
 * dense feed of every check. Each row is its own paper agent underneath
 * (allocation, cadence, standing order, thresholds), which is what adding a
 * ticker creates. The keys the loop needs live in Settings, behind the
 * status bar; until something is watched the window is the setup page.
 */

const SESSION_LABEL: Record<SessionLabel, string> = { open: 'Market open', pre: 'Pre-market', after: 'After hours', closed: 'Market closed' }

interface Clock {
  session: SessionLabel
  nextOpen: Date
  now: number
}

/** The session and the next bell, re-read every 30 s so a countdown stays honest. */
function useSession(): Clock {
  const read = (): Clock => {
    const d = new Date()
    return { session: sessionLabel(d), nextOpen: nextSessionOpen(d), now: d.getTime() }
  }
  const [s, setS] = useState(read)
  useEffect(() => {
    const t = setInterval(() => setS(read()), 30_000)
    return () => clearInterval(t)
  }, [])
  return s
}

/** "Market closed · opens Tomorrow 9:30 AM ET" — the header's whole sentence. */
function sessionSentence(c: Clock): string {
  if (c.session === 'open') return 'Market open'
  return `${SESSION_LABEL[c.session]} · opens ${formatEt(c.nextOpen, true)}`
}

/* ───────────────────────────── the form ───────────────────────────── */

interface FormState {
  name: string
  symbols: string
  /** What the picker chose; the class rides to the engine on create. */
  picked: Picked | null
  allocation: string
  intervalSec: number
  style: string
  g: RealtimeGuardrails
}

const INTERVALS = [1, 2, 5, 10, 15, 30, 60].filter((n) => n >= REALTIME_MIN_INTERVAL_SEC && n <= REALTIME_MAX_INTERVAL_SEC)

function fromConfig(cfg?: RealtimeConfig): FormState {
  return {
    name: cfg?.name ?? '',
    symbols: cfg?.symbols.join(', ') ?? '',
    picked: cfg ? { symbol: cfg.symbols[0] ?? '', kind: kindOf(cfg), name: '' } : null,
    allocation: String(cfg?.allocation ?? 5000),
    intervalSec: cfg?.intervalSec ?? REALTIME_DEFAULT_INTERVAL_SEC,
    style: cfg?.style ?? '',
    g: cfg ? { ...cfg.guardrails } : { ...REALTIME_DEFAULTS }
  }
}

function NumberField({ label, hint, value, onChange, step = 0.1, min, max, suffix, nullable }: { label: string; hint?: string; value: number | null; onChange: (v: number | null) => void; step?: number; min?: number; max?: number; suffix?: string; nullable?: boolean }): JSX.Element {
  return (
    <label className="flex items-center gap-3 px-4 py-2.5 min-h-[var(--h-row)]">
      <span className="min-w-0 flex-1">
        <span className="block text-base">{label}</span>
        {hint && <span className="hint block mt-0.5">{hint}</span>}
      </span>
      <span className="flex items-center gap-1.5 shrink-0">
        <input
          type="number"
          className="input w-24 nums text-right"
          step={step}
          min={min}
          max={max}
          placeholder={nullable ? 'off' : undefined}
          value={value === null ? '' : value}
          onChange={(e) => {
            const raw = e.target.value
            if (raw === '' && nullable) return onChange(null)
            const n = Number(raw)
            if (Number.isFinite(n)) onChange(n)
          }}
        />
        <span className="text-xs text-muted w-5">{suffix}</span>
      </span>
    </label>
  )
}

function TimeField({ label, hint, value, onChange }: { label: string; hint?: string; value: string; onChange: (v: string) => void }): JSX.Element {
  return (
    <label className="flex items-center gap-3 px-4 py-2.5 min-h-[var(--h-row)]">
      <span className="min-w-0 flex-1">
        <span className="block text-base">{label}</span>
        {hint && <span className="hint block mt-0.5">{hint}</span>}
      </span>
      <span className="flex items-center gap-1.5 shrink-0">
        <input type="time" className="input w-28 nums" value={value} onChange={(e) => onChange(e.target.value)} />
        <span className="text-xs text-muted w-5">ET</span>
      </span>
    </label>
  )
}

function AgentForm({ existing, onClose }: { existing?: RealtimeConfig; onClose: () => void }): JSX.Element {
  const createAgent = useRealtime((s) => s.create)
  const updateAgent = useRealtime((s) => s.update)
  const [f, setF] = useState<FormState>(() => fromConfig(existing))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<FormState>): void => setF((prev) => ({ ...prev, ...patch }))
  const setG = (patch: Partial<RealtimeGuardrails>): void => setF((prev) => ({ ...prev, g: { ...prev.g, ...patch } }))
  const symbols = f.symbols.split(/[\s,]+/).filter(Boolean)
  const allocation = Number(f.allocation)
  const kind: AssetClass = f.picked?.kind ?? (existing ? kindOf(existing) : 'stocks')
  const continuous = isContinuousMarket(kind)
  const name = f.name.trim() || (f.picked ? shortSymbol(f.picked) : symbols[0]) || ''
  const problem = realtimeConfigProblem({ name, symbols, allocation: existing ? undefined : allocation, intervalSec: f.intervalSec, assetClass: kind })
  const submit = async (): Promise<void> => {
    if (problem) return setError(problem)
    setBusy(true)
    try {
      const g = clampRealtimeGuardrails(f.g)
      const err = existing
        ? await updateAgent(existing.id, { name, symbols, intervalSec: f.intervalSec, style: f.style, guardrails: g })
        : await createAgent({ name, symbols, allocation, intervalSec: f.intervalSec, style: f.style, guardrails: g, assetClass: kind })
      if (err) setError(err)
      else onClose()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet
      title={existing ? `${existing.symbols.join(' ')} settings` : 'Add ticker'}
      onClose={onClose}
      width={520}
      footer={
        <div className="flex items-center gap-2">
          <span className="text-xs text-down flex-1 min-w-0 leading-snug" title={error ?? problem ?? undefined}>
            {error ?? (f.symbols ? problem : '')}
          </span>
          <button className="btn btn-ghost shrink-0" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary shrink-0" disabled={busy || Boolean(problem)} onClick={() => void submit()}>
            {existing ? 'Save' : 'Start watching'}
          </button>
        </div>
      }
    >
      {existing ? (
        <Field label="Ticker" hint="Fixed for this row. Add another ticker from the header.">
          <input className="input text-md font-medium" value={f.symbols} readOnly aria-label="Ticker" />
        </Field>
      ) : (
        <Field label="What to watch" hint="Tap a popular name, or search by ticker or company.">
          <TickerPicker value={f.picked} onPick={(p) => set({ picked: p, symbols: p.symbol })} />
        </Field>
      )}
      <Field label="Label" hint="Optional. Defaults to the ticker.">
        <input className="input" value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={f.picked ? shortSymbol(f.picked) : symbols[0] || 'NVDA'} aria-label="Label" />
      </Field>
      {!existing && (
        <Field label="Paper allocation" hint="Simulated money. A position is sized from this and the per-symbol limit below.">
          <div className="relative w-40">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none">$</span>
            <input type="number" className="input nums pl-6" min={100} step={100} value={f.allocation} onChange={(e) => set({ allocation: e.target.value })} aria-label="Allocation" />
          </div>
        </Field>
      )}
      <Field label="Check every" hint="How often it re-reads the tape and asks the model. One second needs the live stream, and a tape that has barely moved is not re-asked (see Model spend).">
        <Segmented value={String(f.intervalSec)} onChange={(v) => set({ intervalSec: Number(v) })} options={INTERVALS.map((n) => ({ value: String(n), label: `${n}s` }))} />
      </Field>
      <Field label="Standing order" hint="One or two sentences the model judges for. Leave blank for disciplined intraday momentum.">
        <textarea className="input min-h-[64px] resize-y" value={f.style} onChange={(e) => set({ style: e.target.value })} placeholder="Buy breakouts above the opening range on heavy volume; take profits quickly; never chase an extended spike." aria-label="Standing order" />
      </Field>

      <SectionHead title="Exits" hint={continuous ? 'Checked in code on every tick, before the model is asked; the model cannot move them. Crypto trades around the clock, so nothing is flattened for a close.' : 'Checked in code on every tick, before the model is asked; the model cannot move them.'} className="mt-7" />
      <div className="card overflow-hidden divide-hair mb-6">
        <NumberField label="Stop-loss" value={f.g.stopLossPct} onChange={(v) => setG({ stopLossPct: v ?? REALTIME_DEFAULTS.stopLossPct })} suffix="%" min={0.1} max={20} />
        <NumberField label="Take-profit" value={f.g.takeProfitPct} onChange={(v) => setG({ takeProfitPct: v ?? REALTIME_DEFAULTS.takeProfitPct })} suffix="%" min={0.1} max={50} />
        <NumberField label="Trailing stop" hint="Below the high since entry. Blank turns it off." value={f.g.trailPct} onChange={(v) => setG({ trailPct: v })} suffix="%" min={0.1} max={20} nullable />
        <NumberField label="Trail starts once up" hint="Until the trade has made this much, the hard stop governs. A trail that ratchets from the entry is tighter than the stop and cuts every trade early." value={f.g.trailArmsAtPct} onChange={(v) => setG({ trailArmsAtPct: v ?? REALTIME_DEFAULTS.trailArmsAtPct })} suffix="%" step={0.05} min={0} max={20} />
        {!continuous && <TimeField label="Flatten everything at" hint="Out at market, whatever the price. Nothing is held into the close." value={f.g.flattenAt} onChange={(v) => setG({ flattenAt: v })} />}
      </div>

      <SectionHead title="Entries" hint={continuous ? 'When a buy verdict may become an order. No session windows: crypto never closes.' : 'When a buy verdict may become an order.'} />
      <div className="card overflow-hidden divide-hair mb-6">
        <NumberField label="Max position per symbol" hint="As a share of the allocation." value={f.g.maxPositionPct} onChange={(v) => setG({ maxPositionPct: v ?? REALTIME_DEFAULTS.maxPositionPct })} suffix="%" step={1} min={1} max={100} />
        {!continuous && <TimeField label="No entries before" value={f.g.noEntriesBeforeEt} onChange={(v) => setG({ noEntriesBeforeEt: v })} />}
        {!continuous && <TimeField label="No entries after" value={f.g.noEntriesAfterEt} onChange={(v) => setG({ noEntriesAfterEt: v })} />}
        <NumberField label="Max above VWAP" hint="A buy further above VWAP than this is refused as chasing. Blank turns it off." value={f.g.maxEntryExtensionPct} onChange={(v) => setG({ maxEntryExtensionPct: v })} suffix="%" min={0.1} max={20} nullable />
        <NumberField label="Day loss lock" hint="Down this much of the allocation on the day and buys stop until tomorrow. Sells and exits keep working." value={f.g.maxDailyLossPct} onChange={(v) => setG({ maxDailyLossPct: v ?? REALTIME_DEFAULTS.maxDailyLossPct })} suffix="%" min={0.1} max={50} />
      </div>

      <SectionHead title="Thresholds" hint="The model returns a probability for each answer. Code acts only past these." />
      <div className="card overflow-hidden divide-hair mb-6">
        <NumberField label="Buy when P(up) ≥" value={f.g.buyThreshold} onChange={(v) => setG({ buyThreshold: v ?? REALTIME_DEFAULTS.buyThreshold })} step={0.05} min={0.5} max={0.99} />
        <NumberField label="Sell when P(down) ≥" value={f.g.sellThreshold} onChange={(v) => setG({ sellThreshold: v ?? REALTIME_DEFAULTS.sellThreshold })} step={0.05} min={0.5} max={0.99} />
        <NumberField label="Sell on reversal ≥" hint="A separate yes/no question about a sharp reversal against the position; this alone closes it, at any age." value={f.g.reversalThreshold} onChange={(v) => setG({ reversalThreshold: v ?? REALTIME_DEFAULTS.reversalThreshold })} step={0.05} min={0.5} max={0.99} />
        <NumberField label="Sell when intact ≤" hint="The model's answer to whether the move that justified the entry still stands. Lower means more room." value={f.g.minTrendIntact} onChange={(v) => setG({ minTrendIntact: v ?? REALTIME_DEFAULTS.minTrendIntact })} step={0.05} min={0.05} max={0.9} />
        <NumberField label="Buy only if carrying ≥" hint="How well the symbol has been carrying moves today, from 0 (chop) to 2 (trending), judged partly on how this ticker's own trades turned out." value={f.g.minRegime} onChange={(v) => setG({ minRegime: v ?? REALTIME_DEFAULTS.minRegime })} step={0.1} min={0} max={2} />
        <NumberField label="Refuse a repeat at ≥" hint="Probability that a buy here repeats an entry that already failed in this symbol today." value={f.g.maxRepeat} onChange={(v) => setG({ maxRepeat: v ?? REALTIME_DEFAULTS.maxRepeat })} step={0.05} min={0.05} max={1} />
      </div>

      <SectionHead title="Patience" hint="A trade is opened on a judgment about the next few minutes. These stop it being closed on a re-read seconds later; the stop, the target and a sharp reversal are never delayed." />
      <div className="card overflow-hidden divide-hair mb-6">
        <NumberField label="Leave a new trade alone for" hint="The model cannot close a position younger than this. Levels and reversals still can." value={f.g.minHoldSec} onChange={(v) => setG({ minHoldSec: v ?? REALTIME_DEFAULTS.minHoldSec })} suffix="s" step={5} min={0} max={3600} />
        <NumberField label="Checks in a row to close" hint="How many consecutive checks must want out before the position is sold. A reversal skips this." value={f.g.sellConfirmations} onChange={(v) => setG({ sellConfirmations: v ?? REALTIME_DEFAULTS.sellConfirmations })} step={1} min={1} max={10} />
      </div>

      <SectionHead title="Model spend" hint="Every check that asks the model pays for its input tokens. A tape that has barely moved keeps the last verdict instead: the same situation gets the same answer." />
      <div className="card overflow-hidden divide-hair mb-2">
        <NumberField label="Re-ask after a move of" hint="Since the model last saw the price. 0 asks on every check." value={f.g.askMinMovePct} onChange={(v) => setG({ askMinMovePct: v ?? REALTIME_DEFAULTS.askMinMovePct })} suffix="%" step={0.01} min={0} max={5} />
        <NumberField label="…or at least every" hint="A quiet tape is still re-read this often." value={f.g.askAtLeastEverySec} onChange={(v) => setG({ askAtLeastEverySec: v ?? REALTIME_DEFAULTS.askAtLeastEverySec })} suffix="s" step={1} min={1} max={600} />
      </div>
    </Sheet>
  )
}

/* ───────────────────────────── readiness ───────────────────────────── */

interface Step {
  ok: boolean
  busy?: boolean
  warn?: boolean
  title: string
  detail: string
  /** The fix is a key, which lives in Settings. */
  settings?: boolean
}

/**
 * What the chart shows before there is a price: the three things a check
 * needs, each with its state, the missing one named first. A blank "waiting
 * for the first price…" told the operator nothing about what to do; this
 * tells them, and counts down to the bell when that is the answer.
 */
function Readiness({ symbol, clock, continuous, onSettings }: { symbol: string; clock: Clock; continuous: boolean; onSettings: () => void }): JSX.Element {
  const key = useRealtime((s) => s.key)
  const stream = useRealtime((s) => s.stream)
  // Two sockets: stocks (IEX/SIP/test, on the Alpaca key) and crypto
  // (Coinbase's public feed, no key at all) — a crypto row reads its own
  // leg and never waits on a key.
  const leg: RealtimeStreamLeg = (continuous ? stream?.crypto : stream) ?? REALTIME_STREAM_LEG_OFF
  const streamState = leg.state
  const test = !continuous && stream?.feed === 'test'
  const tape: Step =
    streamState === 'live'
      ? { ok: true, title: 'Live tape', detail: `Stream live · ${continuous ? 'Coinbase' : (stream?.feed ?? 'iex').toUpperCase()}${leg.trades ? ` · ${leg.trades.toLocaleString('en-US')} prints` : ''}` }
      : streamState === 'error'
        ? { ok: false, warn: true, settings: !continuous, title: 'Live tape', detail: `The stream failed: ${leg.detail ?? 'see Settings'}` }
        : streamState === 'connecting' || streamState === 'reconnecting'
          ? { ok: false, busy: true, title: 'Live tape', detail: `${streamState === 'connecting' ? 'Connecting' : 'Reconnecting'} to the stream…` }
          : continuous
            ? { ok: false, title: 'Live tape', detail: leg.detail ?? 'The crypto stream opens when a crypto ticker runs. No key needed.' }
            : !stream?.configured
              ? { ok: false, settings: true, title: 'Live tape', detail: 'Add your Alpaca key in Settings. The free plan streams IEX in real time; the Test feed prints a fake symbol around the clock.' }
              : { ok: false, title: 'Live tape', detail: leg.detail ?? 'Stream off.' }
  const steps: Step[] = [
    key?.hasKey
      ? { ok: true, warn: Boolean(key.error), title: 'Model', detail: key.error ? `Key stored, but the last test failed: ${key.error}` : `TypeSafe key stored${key.models?.[0] ? ` · ${key.models[0]}` : ''}` }
      : { ok: false, settings: true, title: 'Model', detail: 'Add your TypeSafe key in Settings. Without it the engine still runs your exits but makes no new decisions.' },
    tape,
    continuous || clock.session === 'open' || (test && streamState === 'live')
      ? { ok: true, title: 'Market', detail: continuous ? 'Trades around the clock' : clock.session === 'open' ? 'Regular session open' : 'Test feed: checks run around the clock' }
      : { ok: false, title: 'Market', detail: `${SESSION_LABEL[clock.session]}. Opens ${formatEt(clock.nextOpen, true)}, in ${countdown(clock.nextOpen.toISOString(), clock.now)}.` }
  ]
  const missing = steps.find((st) => !st.ok)
  const headline = missing ? (missing.busy ? `${symbol} is connecting` : `${symbol} is waiting`) : `${symbol} is live`
  const sub = !missing
    ? `Waiting for the first print of ${symbol}.`
    : missing.title === 'Market'
      ? 'Every check needs the tape, and the tape starts at the bell. The first price lands here the moment it opens.'
      : missing.busy
        ? 'The first price lands here the moment the stream is up.'
        : 'One thing to do before it can check.'
  const closedHint = !continuous && clock.session !== 'open' && !test && Boolean(stream?.configured) && streamState !== 'error'
  return (
    <div className="max-w-[460px] w-full px-8 pointer-events-auto">
      <div className="flex items-center gap-2.5 mb-1">
        <StatusDot tone={missing ? (missing.busy ? 'busy' : 'off') : 'live'} />
        <h3 className="text-lg font-semibold tracking-[-0.015em] text-text">{headline}</h3>
      </div>
      <p className="text-sm text-muted mb-5 leading-relaxed">{sub}</p>
      <div className="card divide-hair text-left">
        {steps.map((st) => (
          <div key={st.title} className="flex items-start gap-3 px-4 py-3">
            <span className={cn('mt-px shrink-0', st.ok ? (st.warn ? 'text-warn' : 'text-up') : st.warn ? 'text-warn' : st.busy ? 'text-accent' : 'text-text-3')}>
              {st.ok ? <Check size={15} /> : st.warn ? <CircleAlert size={15} /> : st.busy ? <LoaderCircle size={15} className="animate-spin" /> : <Circle size={15} />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-text">{st.title}</span>
              <span className="block text-xs text-muted mt-0.5 leading-relaxed">{st.detail}</span>
            </span>
          </div>
        ))}
      </div>
      {missing?.settings && (
        <button className="btn btn-secondary btn-sm mt-4" onClick={onSettings}>
          Open Settings
        </button>
      )}
      {closedHint && (
        <p className="text-xs text-text-3 mt-3 leading-relaxed">
          To watch it decide now, save the same key with the <span className="text-muted">Test</span> feed in Settings: fake prints, around the clock, paper money.
        </p>
      )}
    </div>
  )
}

/* ───────────────────────────── the watchlist ───────────────────────────── */

/** A row's identity: the agent underneath and the symbol shown. Rows are per symbol, so an older multi-symbol agent still lists each of its names. */
interface WatchKey {
  id: string
  symbol: string
}

/** What a row trades. The store defaults configs written before the field to stocks. */
const kindOf = (cfg: RealtimeConfig): AssetClass => cfg.assetClass ?? 'stocks'

const SPARK_N = 90

function Sparkline({ points, tone }: { points: PricePoint[]; tone: 'up' | 'down' | 'muted' }): JSX.Element | null {
  const pts = points.slice(-SPARK_N)
  const w = 56
  const h = 20
  if (pts.length < 2) return <span className="shrink-0" style={{ width: w, height: h }} />
  let lo = Infinity
  let hi = -Infinity
  for (const p of pts) {
    if (p.p < lo) lo = p.p
    if (p.p > hi) hi = p.p
  }
  const range = hi - lo || 1
  const d = pts.map((p, i) => `${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 1.5 - ((p.p - lo) / range) * (h - 3)).toFixed(1)}`).join(' ')
  const color = tone === 'up' ? 'var(--color-up)' : tone === 'down' ? 'var(--color-down)' : 'var(--color-muted)'
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden className="shrink-0">
      <polyline points={d} fill="none" stroke={color} strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

/** The session's move for a symbol: the last sample against the first, once there are two. */
function sessionChange(points: PricePoint[]): number | null {
  if (points.length < 2) return null
  const a = points[0].p
  const b = points[points.length - 1].p
  return a > 0 ? ((b - a) / a) * 100 : null
}

function WatchRow({ s, symbol, points, active, onSelect, ordering, keys }: { s: RealtimeSummary; symbol: string; points: PricePoint[]; active: boolean; onSelect: () => void; ordering: Ordering; keys: readonly RowKey[] }): JSX.Element {
  const { config, state } = s
  const last = points[points.length - 1]?.p ?? state.lastQuotes[symbol] ?? null
  const change = sessionChange(points)
  const position = state.ledger.positions.find((p) => p.symbol === symbol) ?? null
  const running = config.status === 'running'
  // What this agent is worth right now, marked at the price on screen: cash
  // plus what it holds. Against its allocation, that is what its own buying
  // and selling has made or lost.
  const priceOf = useLivePrice()
  const { equity } = liveEquity(state, priceOf)
  const made = Math.round((equity - config.allocation) * 100) / 100
  const tone: 'up' | 'down' | 'muted' = change === null ? 'muted' : change >= 0 ? 'up' : 'down'
  const key = rowKey(config.id, symbol)
  const drag = ordering.dragProps(key, keys)
  const over = ordering.over?.key === key ? ordering.over.side : null
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? 'true' : undefined}
      {...drag}
      title="Drag to reorder"
      className={cn(
        'w-full block px-3 py-2.5 text-left rounded-lg cursor-grab active:cursor-grabbing transition-colors duration-100',
        active ? 'bg-surface-2' : 'hover:bg-[var(--sel)]',
        ordering.dragKey === key && 'opacity-40',
        over === 'before' && 'rt-drop-t',
        over === 'after' && 'rt-drop-b'
      )}
    >
      <span className="flex items-center gap-2.5">
        <span className="min-w-0 flex-1 flex items-center gap-1.5">
          <span className="text-[13.5px] font-semibold tracking-[-0.005em] truncate">{symbol}</span>
          {position && (
            <span className="text-2xs font-medium text-accent shrink-0" title={`Long ${position.qty} @ ${px(position.avgCost, true)}`}>
              Long
            </span>
          )}
          {!running && <span className="text-2xs text-text-3 shrink-0">Paused</span>}
          {state.buyLocked && <span className="text-2xs text-warn shrink-0">Locked</span>}
        </span>
        {/* The sparkline steps aside before the ticker would truncate. */}
        <span className="hidden @min-[256px]:flex">
          <Sparkline points={points} tone={tone} />
        </span>
        <span className="w-[80px] shrink-0 text-right text-[13px] font-medium nums">{last !== null ? px(last, true) : '—'}</span>
      </span>
      {/* The row's full width, so the figure that matters is never the part that truncates. */}
      <span className="flex items-baseline gap-1.5 mt-1 text-xs nums">
        <span className="text-text-3 truncate" title={`Worth ${money(equity)} now: cash plus what it holds, marked live, against the ${money(config.allocation, 0)} it started with.`}>
          {money(equity)}
        </span>
        <span className={cn('font-medium shrink-0', made > 0 ? 'text-up' : made < 0 ? 'text-down' : 'text-text-3')}>{signedMoney(made)}</span>
        <span className="flex-1" />
        <span className={cn('shrink-0 font-medium', change === null ? 'text-text-3' : change >= 0 ? 'text-up' : 'text-down')} title="The move since the page started watching">
          {change === null ? '—' : signedPct(change)}
        </span>
      </span>
      <RowActivity s={s} symbol={symbol} className="mt-2" />
    </button>
  )
}

function WatchList({ groups, active, onSelect, width, ordering }: { groups: RowGroup[]; active: WatchKey | null; onSelect: (k: WatchKey) => void; width: number; ordering: Ordering }): JSX.Element {
  const samples = useRealtime((x) => x.samples)
  // A name is dragged within its own market: the two sections are separate
  // lists, so dropping a coin among the stocks is simply not offered.
  const section = (title: string, list: RowGroup['rows']): JSX.Element | null => {
    const keys = list.map((r) => rowKey(r.s.config.id, r.symbol))
    return list.length ? (
      <div key={title} className="mb-4">
        <div className="flex items-baseline justify-between px-3 pb-1.5">
          <span className="eyebrow">{title}</span>
          <span className="text-2xs text-text-3 nums">{list.length}</span>
        </div>
        {list.map((r) => (
          <WatchRow
            key={rowKey(r.s.config.id, r.symbol)}
            s={r.s}
            symbol={r.symbol}
            points={samples[r.symbol] ?? []}
            active={active?.id === r.s.config.id && active.symbol === r.symbol}
            onSelect={() => onSelect({ id: r.s.config.id, symbol: r.symbol })}
            ordering={ordering}
            keys={keys}
          />
        ))}
      </div>
    ) : null
  }
  return (
    <aside className="panel shrink-0 min-h-0 flex flex-col hair-r" style={{ width }}>
      <div className="@container flex-1 min-h-0 overflow-y-auto pt-3 pb-2 px-2">{groups.map((g) => section(g.title, g.rows))}</div>
    </aside>
  )
}

/* ───────────────────────────── the detail ───────────────────────────── */

function Dashboard({ s, symbol, clock, onEdit, onSettings }: { s: RealtimeSummary; symbol: string; clock: Clock; onEdit: () => void; onSettings: () => void }): JSX.Element {
  const setStatus = useRealtime((x) => x.setStatus)
  const resetPaper = useRealtime((x) => x.resetPaper)
  const tickNow = useRealtime((x) => x.tickNow)
  const remove = useRealtime((x) => x.remove)
  const samples = useRealtime((x) => x.samples)
  const key = useRealtime((x) => x.key)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'reset' | 'delete' | null>(null)
  // The verdict-and-feed column: dragged wider to read the feed, narrower for the chart.
  const detail = usePanelWidth('rt:width:detail', 400, 300, 760)
  const { config, state } = s
  const usage = realtimeUsage(state)
  const running = config.status === 'running'
  const { ticks, latest, judged } = useSymbolDecisions(config.id, symbol)
  const latencies = useMemo(() => ticks.map((t) => t.latencyMs).filter((n): n is number => typeof n === 'number'), [ticks])
  const lastLat = latencies.length ? latencies[latencies.length - 1] : null
  const avgLat = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null
  const fillsToday = state.ledger.fills.filter((f) => etDateOf(f.ts) === (state.dayDate ?? '')).length
  const firstToday = ticks.find((t) => t.at.slice(0, 10) === state.dayDate)?.at ?? null
  const position = state.ledger.positions.find((p) => p.symbol === symbol) ?? null
  const exit = state.exits[symbol] ?? null
  const effectiveStop = exit ? Math.max(exit.stop, config.guardrails.trailPct !== null ? exit.high * (1 - config.guardrails.trailPct / 100) : 0) : null
  // The label is worth a word only when it says something the ticker does not.
  const showName = config.name !== symbol && config.name !== symbol.split('/')[0]
  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }
  // One line of what this ticker has been doing, each part with its detail on hover.
  const meta: { text: string; title?: string }[] = [
    { text: `Every ${config.intervalSec}s` },
    { text: state.ticksToday > 0 ? `${state.ticksToday.toLocaleString('en-US')} checks today` : state.lastTickAt ? `Last check ${ago(state.lastTickAt)}` : 'No checks yet', title: firstToday ? `First check today at ${clockTime(firstToday)}` : undefined },
    ...(fillsToday > 0 ? [{ text: `${fillsToday} ${fillsToday === 1 ? 'fill' : 'fills'} today`, title: `${state.ledger.fills.length} fills all time` }] : []),
    ...(avgLat !== null ? [{ text: `${avgLat} ms avg`, title: `The model's round trip, averaged over the checks on this page${lastLat !== null ? `. Last ${Math.round(lastLat)} ms.` : '.'}` }] : []),
    ...(usage.total.calls > 0
      ? [
          {
            text: `${usd(usage.today.usd)} model spend today`,
            title: `Today: ${usage.today.calls} calls, ${usage.today.input.toLocaleString('en-US')} input tokens, ${usd(usage.today.usd)}${usage.today.skips ? `, ${usage.today.skips} checks answered from the last verdict` : ''}. All time: ${usage.total.calls} calls, ${usage.total.input.toLocaleString('en-US')} input tokens, ${usd(usage.total.usd)}. Input tokens × $${REALTIME_JEV_USD_PER_MTOK_INPUT} per million; output tokens are free.`
          }
        ]
      : [])
  ]
  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col">
      <div className="shrink-0 px-5 pt-3.5 pb-3.5 flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="text-[19px] leading-6 font-semibold tracking-[-0.02em] shrink-0">{symbol}</h2>
            {showName && <span className="text-sm text-muted truncate">{config.name}</span>}
            <span className="flex items-center gap-1.5 text-xs text-muted shrink-0">
              <StatusDot tone={running ? 'live' : 'off'} />
              {running ? 'Running' : 'Paused'}
            </span>
            {state.buyLocked && (
              <span className="flex items-center gap-1 text-xs text-warn shrink-0" title="Down more than the day loss lock: buys stop until tomorrow. Sells and exits keep working.">
                <Lock size={11} /> Buys locked
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 mt-1 text-xs text-text-3 nums whitespace-nowrap overflow-hidden">
            {meta.map((m, i) => (
              <Fragment key={i}>
                {i > 0 && <span aria-hidden>·</span>}
                <span title={m.title}>{m.text}</span>
              </Fragment>
            ))}
            {!key?.hasKey && (
              <>
                <span aria-hidden>·</span>
                <span className="text-warn">No TypeSafe key: exits run, no new decisions</span>
              </>
            )}
            {state.lastError && key?.hasKey && (
              <>
                <span aria-hidden>·</span>
                <span className="text-down truncate" title={state.lastError}>
                  {state.lastError}
                </span>
              </>
            )}
          </div>
        </div>
        {confirm === 'reset' ? (
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs text-muted">Reset the book to {money(config.allocation)}?</span>
            <button className="btn btn-danger btn-sm" onClick={() => void run(() => resetPaper(config.id)).then(() => setConfirm(null))}>
              Reset
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setConfirm(null)}>
              Keep
            </button>
          </div>
        ) : confirm === 'delete' ? (
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs text-muted">Stop watching {symbol} and delete its log?</span>
            <button className="btn btn-danger-solid btn-sm" onClick={() => void run(() => remove(config.id))}>
              Delete
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setConfirm(null)}>
              Keep
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 shrink-0">
            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => setStatus(config.id, running ? 'paused' : 'running'))}>
              {running ? <Pause size={13} /> : <Play size={13} />} {running ? 'Pause' : 'Resume'}
            </button>
            <button className="btn btn-secondary btn-sm" disabled={busy} title="One check now, whatever the schedule says" onClick={() => void run(() => tickNow(config.id))}>
              <StepForward size={13} /> Check now
            </button>
            <span aria-hidden className="w-px h-4 bg-[var(--line)] mx-1" />
            <button className="btn-icon" title="Ticker settings" aria-label="Ticker settings" onClick={onEdit}>
              <SlidersHorizontal size={15} />
            </button>
            <button className="btn-icon" title="Reset the paper book" aria-label="Reset the paper book" onClick={() => setConfirm('reset')}>
              <RotateCcw size={15} />
            </button>
            <button className="btn-icon btn-icon-danger" title="Stop watching" aria-label="Stop watching" onClick={() => setConfirm('delete')}>
              <Trash2 size={15} />
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 flex gap-3 px-5 pb-5">
        {/* The chart over the log of every check, like a terminal's chart over
            its trade history: the log gets the chart's width, and the verdict
            panel beside them the full height, so the chain at its foot is not
            pushed under the fold. */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3">
          <RealtimeChart
            symbol={symbol}
            points={samples[symbol] ?? []}
            ticks={ticks}
            position={position}
            exit={exit}
            effectiveStop={effectiveStop}
            empty={<Readiness symbol={symbol} clock={clock} continuous={kindOf(config) === 'crypto'} onSettings={onSettings} />}
          />
          <div data-panel="feed" className="card shrink-0 flex flex-col overflow-hidden" style={{ height: 'clamp(150px, 30%, 280px)' }}>
            <Feed ticks={ticks} symbol={symbol} />
          </div>
        </div>
        <Splitter width={detail.width} onResize={detail.set} onReset={detail.reset} grows="right" label="Verdict panel width" />
        <div data-panel="verdict" className="shrink-0 min-h-0 card overflow-y-auto" style={{ width: detail.width }}>
          <DecisionPanel config={config} symbol={symbol} latest={latest} judged={judged} state={state} />
        </div>
      </div>
    </div>
  )
}

/* ───────────────────────────── the page ───────────────────────────── */

const SELECTED_SYMBOL_KEY = 'rt:selected-symbol'
const VIEW_KEY = 'rt:view'
type View = 'focus' | 'grid'
type SheetState = { kind: 'none' } | { kind: 'new' } | { kind: 'edit'; id: string } | { kind: 'settings' }

export function RealtimePage(): JSX.Element {
  const booted = useRealtime((s) => s.booted)
  const boot = useRealtime((s) => s.boot)
  const agents = useRealtime((s) => s.agents)
  const order = useRealtime((s) => s.order)
  const selectedId = useRealtime((s) => s.selectedId)
  const select = useRealtime((s) => s.select)
  const clock = useSession()
  // The watchlist column: dragged wider for long labels, narrower for the chart.
  const list = usePanelWidth('rt:width:list', 300, 240, 560)
  const [symbolSel, setSymbolSel] = useState<string | null>(() => localStorage.getItem(SELECTED_SYMBOL_KEY))
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'focus'))
  const ordering = useRowOrder()
  const showView = (v: View): void => {
    setView(v)
    localStorage.setItem(VIEW_KEY, v)
  }
  const [sheet, setSheet] = useState<SheetState>({ kind: 'none' })
  useEffect(() => {
    void boot()
  }, [boot])
  const rows = useMemo(() => {
    const all = order.flatMap((id) => (agents[id] ? agents[id].config.symbols.map((symbol) => ({ s: agents[id], symbol })) : []))
    return ordering.sort(all, (r) => rowKey(r.s.config.id, r.symbol))
  }, [agents, order, ordering])
  // One split for both views: by what they trade, in the operator's order.
  // A name that is held keeps its place rather than jumping to a Positions
  // group and back the moment a position opens or closes.
  const groups: RowGroup[] = useMemo(
    () =>
      (
        [
          ['Stocks', 'stocks'],
          ['Crypto', 'crypto']
        ] as const
      )
        .map(([title, kind]) => ({ title, rows: rows.filter((r) => kindOf(r.s.config) === kind) }))
        .filter((g) => g.rows.length > 0),
    [rows]
  )
  // The active row: the store's agent plus a symbol of it; anything stale falls back to the first row.
  const active: WatchKey | null = useMemo(() => {
    const own = rows.find((r) => r.s.config.id === selectedId && r.symbol === symbolSel) ?? rows.find((r) => r.s.config.id === selectedId) ?? rows[0]
    return own ? { id: own.s.config.id, symbol: own.symbol } : null
  }, [rows, selectedId, symbolSel])
  const onSelect = (k: WatchKey): void => {
    select(k.id)
    setSymbolSel(k.symbol)
    localStorage.setItem(SELECTED_SYMBOL_KEY, k.symbol)
  }
  const selected = active ? agents[active.id] : undefined
  const openSettings = (): void => setSheet({ kind: 'settings' })
  return (
    <section className="flex-1 min-w-0 h-full flex flex-col bg-bg">
      <header className="drag titlebar h-[var(--h-header)] shrink-0 flex items-center gap-3 hair-b">
        <div className="flex items-center gap-2 min-w-0">
          <BrandMark />
          <span className="text-[13.5px] font-semibold tracking-[-0.01em] whitespace-nowrap">Jev Realtime</span>
          <span className="tag" title="Simulated money: nothing here places a real order">
            Paper
          </span>
        </div>
        <span className="flex-1" />
        <span className="no-drag flex items-center gap-1.5 text-xs text-muted whitespace-nowrap" title={clock.session === 'open' ? 'The regular US session' : `Opens in ${countdown(clock.nextOpen.toISOString(), clock.now)}`}>
          <StatusDot tone={clock.session === 'open' ? 'live' : 'off'} />
          {sessionSentence(clock)}
        </span>
        {rows.length > 0 && (
          <span className="seg no-drag" role="group" aria-label="Layout">
            {(
              [
                ['focus', ChartLine, 'Focus view'],
                ['grid', LayoutGrid, 'Grid view']
              ] as const
            ).map(([v, Icon, title]) => (
              <button
                key={v}
                type="button"
                title={title}
                aria-label={title}
                aria-pressed={view === v}
                onClick={() => showView(v)}
                className={cn('h-6 w-7 grid place-items-center rounded-[5px] transition-colors', view === v ? 'bg-surface text-text shadow-[var(--shadow-1),0_0_0_1px_var(--color-line-faint)]' : 'text-muted hover:text-text')}
              >
                <Icon size={14} />
              </button>
            ))}
          </span>
        )}
        <button className="btn btn-primary btn-sm no-drag" onClick={() => setSheet({ kind: 'new' })}>
          <Plus size={14} /> Add ticker
        </button>
      </header>
      <div className="flex-1 min-h-0 flex">
        {!booted ? (
          <div className="flex-1 grid place-items-center text-sm text-text-3">Loading…</div>
        ) : rows.length === 0 ? (
          <Welcome onAdd={() => setSheet({ kind: 'new' })} />
        ) : (
          <>
            <WatchList groups={groups} active={active} onSelect={onSelect} width={list.width} ordering={ordering} />
            <Splitter width={list.width} onResize={list.set} onReset={list.reset} grows="left" label="Watchlist width" />
            {view === 'grid' ? (
              <SymbolGrid
                groups={groups}
                active={active}
                onSelect={onSelect}
                onOpen={(k) => {
                  onSelect(k)
                  showView('focus')
                }}
                ordering={ordering}
              />
            ) : selected && active ? (
              <Dashboard key={`${active.id}:${active.symbol}`} s={selected} symbol={active.symbol} clock={clock} onEdit={() => setSheet({ kind: 'edit', id: active.id })} onSettings={openSettings} />
            ) : null}
          </>
        )}
      </div>
      <StatusBar onSettings={openSettings} />
      {sheet.kind === 'new' && <AgentForm onClose={() => setSheet({ kind: 'none' })} />}
      {sheet.kind === 'edit' && agents[sheet.id] && <AgentForm existing={agents[sheet.id].config} onClose={() => setSheet({ kind: 'none' })} />}
      {sheet.kind === 'settings' && <SettingsSheet onClose={() => setSheet({ kind: 'none' })} />}
    </section>
  )
}
