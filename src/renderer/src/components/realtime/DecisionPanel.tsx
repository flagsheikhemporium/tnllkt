import type { JSX } from 'react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'
import { money, type Position } from '@shared/ledger'
import { realtimeRuleLabel, realtimeModelCostUsd, type RealtimeAction, type RealtimeConfig, type RealtimeDecision, type RealtimeExit, type RealtimeGuardrails, type RealtimeState, type RealtimeTick } from '@shared/realtimeAgents'
import { ago, cn, compactNumber, px, signedMoney, signedPct, usd } from '@renderer/lib/format'
import { etDateOf } from '@shared/marketTime'
import { liveEquity, useLivePrice } from './decisions'

/**
 * The right column: what the book is worth this second, everything the model
 * handed back for the selected symbol, and what the engine did with it.
 *
 *   - the book: the open trade's P&L (or the day's), where the price sits
 *     between the stop and the target, and four figures;
 *   - the verdict: the likeliest path and its probability, how confident the
 *     split is, and one bar per answer, grouped by the question that produced
 *     it, each with its threshold as a tick and a check or a cross for whether
 *     it lets the trade through;
 *   - the chain: the checks in the order the engine applies them, ending in
 *     the word the engine acted on.
 *
 * Numbers roll to their new values, so a check can be seen landing; reduced
 * motion turns that off. Nothing flashes: a live tape would never let it stop.
 */
export interface DecisionAt {
  tick: RealtimeTick
  d: RealtimeDecision
}

const COLOR: Record<RealtimeAction, string> = { buy: 'var(--color-up)', sell: 'var(--color-down)', hold: 'var(--color-text-2)' }
const DIM: Record<RealtimeAction, string> = { buy: 'color-mix(in oklab, var(--color-up) 30%, transparent)', sell: 'color-mix(in oklab, var(--color-down) 30%, transparent)', hold: 'var(--color-surface-3)' }
const ORDER: RealtimeAction[] = ['buy', 'sell', 'hold']
/** The direction question's answers, as the model was asked them. */
const DIRECTION: Record<RealtimeAction, string> = { buy: 'Up', sell: 'Down', hold: 'Flat' }
const WARN = 'var(--color-warn)'
const WARN_DIM = 'color-mix(in oklab, var(--color-warn) 30%, transparent)'
const ACCENT = 'var(--color-accent)'
const ACCENT_DIM = 'color-mix(in oklab, var(--color-accent) 42%, transparent)'
const pct = (n: number): string => `${Math.round(n * 100)}%`
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n))
const toneOf = (n: number | null): string => (n === null || n === 0 ? 'text-muted' : n > 0 ? 'text-up' : 'text-down')

/** A number that rolls to its new value over ~450 ms, so a fresh answer is seen arriving. */
function useRolling(target: number, ms = 450): number {
  const [shown, setShown] = useState(target)
  const at = useRef(target)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      at.current = target
      setShown(target)
      return
    }
    const from = at.current
    const start = performance.now()
    let raf = 0
    const step = (t: number): void => {
      // A frame's timestamp is when the frame began, which can be a little
      // before `start`: unclamped, the first step ran the curve backwards and
      // overshot, and a 99% bar read 104% for a frame.
      const k = Math.max(0, Math.min(1, (t - start) / ms))
      const eased = 1 - Math.pow(1 - k, 3)
      at.current = from + (target - from) * eased
      setShown(at.current)
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target, ms])
  return shown
}

/** A group of answers: its name, with what the question asks on hover. */
function GroupLabel({ children, hint, className }: { children: string; hint: string; className?: string }): JSX.Element {
  return (
    <div className={cn('eyebrow mb-1.5', className)} title={hint}>
      {children}
    </div>
  )
}

/** A check when the answer lets the trade through, a cross when it stops it, a blank when it is not a gate here. */
function Pass({ pass }: { pass?: boolean }): JSX.Element {
  return <span className="w-3.5 shrink-0 grid place-items-center">{pass === undefined ? null : pass ? <Check size={13} strokeWidth={2.25} className="text-up" /> : <X size={13} strokeWidth={2.25} className="text-down" />}</span>
}

/** The track a bar or a score sits in, with the threshold drawn as a tick that stands a little proud of it. */
function Track({ marker, children }: { marker?: number; children: JSX.Element }): JSX.Element {
  return (
    <div className="relative flex-1 min-w-0 h-2">
      {children}
      {marker !== undefined && <span className="absolute -top-[3px] -bottom-[3px] w-[1.5px] rounded-full rt-pin" style={{ left: `calc(${clamp01(marker) * 100}% - 0.75px)`, background: 'var(--color-text)', opacity: 0.45 }} />}
    </div>
  )
}

/** One answer as a bar: the label, the probability, its threshold as a tick, and whether it passed. */
function Gauge({ label, value, color, dim, on, marker, pass, hint }: { label: string; value: number; color: string; dim: string; on: boolean; marker?: number; pass?: boolean; hint: string }): JSX.Element {
  const w = useRolling(clamp01(value))
  return (
    <div className="flex items-center gap-2.5 py-1" title={hint}>
      <span className={cn('w-[64px] shrink-0 text-sm truncate', on ? 'text-text font-medium' : 'text-text-3')}>{label}</span>
      <Track marker={marker}>
        <div className="h-full rounded-full bg-surface-2 overflow-hidden">
          <div className="h-full rounded-full rt-gauge" style={{ width: `${w * 100}%`, background: on ? color : dim }} />
        </div>
      </Track>
      <span className={cn('w-9 shrink-0 text-right text-xs font-medium nums', on ? 'text-text' : 'text-text-3')}>{pct(w)}</span>
      <Pass pass={pass} />
    </div>
  )
}

const SETUP_LEVELS = ['chop', 'mixed', 'clean'] as const
const REGIME_LEVELS = ['chopping', 'mixed', 'trending'] as const

/**
 * A Score question drawn as what it is: described levels, a probability on
 * each, and the score as the weighted position between them. Three cells
 * filled by their probabilities, a tick at the minimum a buy needs and a pin
 * at the score itself. Both the setup and the regime answers are this shape.
 */
function ScoreMeter({ label, score, probabilities, confidence, minimum, levels, what }: { label: string; score: number; probabilities?: [number, number, number]; confidence?: number; minimum: number; levels: readonly [string, string, string]; what: string }): JSX.Element {
  const pos = useRolling(clamp01(score / 2))
  const on = score >= minimum
  const pr = probabilities
  const hint = `${what} The model spreads its answer over three levels (${levels.join(', ')}) and the score is the probability-weighted position from 0 to 2. A buy needs at least ${minimum}.${pr ? ` Spread: ${levels.map((l, i) => `${l} ${pct(pr[i])}`).join(', ')}.` : ''}${confidence !== undefined ? ` Confidence ${confidence.toFixed(2)}.` : ''}`
  return (
    <div className="py-1" title={hint}>
      <div className="flex items-center gap-2.5">
        <span className={cn('w-[64px] shrink-0 text-sm truncate', on ? 'text-text font-medium' : 'text-text-3')}>{label}</span>
        <Track marker={minimum / 2}>
          <>
            <div className="absolute inset-0 flex gap-[3px]">
              {levels.map((name, i) => (
                <div key={name} className="flex-1 rounded-full bg-surface-2 overflow-hidden">
                  <div className="h-full rounded-full rt-gauge" style={{ width: `${(pr ? clamp01(pr[i]) : 0) * 100}%`, background: ACCENT_DIM }} />
                </div>
              ))}
            </div>
            <span className="absolute -top-[3px] -bottom-[3px] w-[3px] rounded-full rt-pin" style={{ left: `calc(${pos * 100}% - 1.5px)`, background: on ? ACCENT : 'var(--color-muted)' }} />
          </>
        </Track>
        <span className={cn('w-9 shrink-0 text-right text-xs font-medium nums', on ? 'text-text' : 'text-text-3')}>{(pos * 2).toFixed(2)}</span>
        <Pass pass={on} />
      </div>
      <div className="flex gap-[3px] pl-[74px] pr-[60px] mt-1">
        {levels.map((n) => (
          <span key={n} className="flex-1 text-center text-2xs text-text-3">
            {n}
          </span>
        ))}
      </div>
    </div>
  )
}

/* ───────────────────────────── the gate chain ───────────────────────────── */

interface Gate {
  /** The answer the check reads. */
  name: string
  /** What the model gave. */
  value: string
  /** The comparison it had to satisfy, e.g. `≥ 70%`. */
  test: string
  pass: boolean
  /** False once an earlier gate has already decided the outcome. */
  reached: boolean
}
type Tone = 'up' | 'down' | 'warn' | 'muted' | 'text'
interface Chain {
  gates: Gate[]
  word: string
  tone: Tone
  /** The engine rule that settled it, when it was not the model's own verdict. */
  rule?: string
}

const TONE_STYLE: Record<Tone, React.CSSProperties> = {
  up: { background: 'var(--tint-up)', color: 'var(--color-up)' },
  down: { background: 'var(--tint-down)', color: 'var(--color-down)' },
  warn: { background: 'var(--tint-warn)', color: 'var(--color-warn)' },
  muted: { background: 'var(--color-surface-2)', color: 'var(--color-muted)' },
  text: { background: 'var(--color-surface-2)', color: 'var(--color-text)' }
}

/** The checks in the order the engine applies them (`verdictIntent`), with what each saw. */
function chainFor(src: DecisionAt, g: RealtimeGuardrails): Chain {
  const { d } = src
  const v = d.verdict
  const outcomeTone: Tone = d.fill ? (d.fill.side === 'buy' ? 'up' : 'down') : d.outcome === 'blocked' ? 'warn' : d.outcome === 'error' ? 'down' : 'muted'
  if (!v) return { gates: [], word: d.fill ? (d.fill.side === 'buy' ? 'Buy' : 'Sell') : realtimeRuleLabel(d.rule), tone: outcomeTone, rule: d.fill ? realtimeRuleLabel(d.rule) : undefined }
  const p = (a: RealtimeAction): number => v.probabilities[a] ?? 0
  const held = v.reversal !== undefined || v.trendIntact !== undefined
  const gates: Gate[] = []
  let open = true
  const gate = (name: string, value: string, test: string, pass: boolean): void => {
    gates.push({ name, value, test, pass, reached: open })
    if (open && !pass) open = false
  }
  if (held) {
    if (v.reversal !== undefined) gate('reversal', pct(v.reversal), `< ${pct(g.reversalThreshold)}`, v.reversal < g.reversalThreshold)
    if (v.trendIntact !== undefined) gate('intact', pct(v.trendIntact), `> ${pct(g.minTrendIntact)}`, v.trendIntact > g.minTrendIntact)
    gate('down', pct(p('sell')), `< ${pct(g.sellThreshold)}`, p('sell') < g.sellThreshold)
    if (d.fill) return { gates, word: 'Sell', tone: 'down' }
    // A check that wanted out but was kept — too new to close, or waiting for
    // its second read in a row — held; the chain says why rather than "Sell".
    if (!open) return { gates, word: 'Hold', tone: 'warn', rule: realtimeRuleLabel(d.rule) }
    return { gates, word: 'Hold', tone: 'text' }
  }
  gate('up', pct(p('buy')), `≥ ${pct(g.buyThreshold)}`, p('buy') >= g.buyThreshold)
  if (v.extended !== undefined) gate('extended', pct(v.extended), `< ${pct(g.maxExtended)}`, v.extended < g.maxExtended)
  if (v.setup !== undefined) gate('setup', v.setup.toFixed(2), `≥ ${g.minSetup.toFixed(1)}`, v.setup >= g.minSetup)
  if (v.regime !== undefined) gate('carrying', v.regime.toFixed(2), `≥ ${g.minRegime.toFixed(1)}`, v.regime >= g.minRegime)
  if (v.repeatFail !== undefined) gate('repeat', pct(v.repeatFail), `< ${pct(g.maxRepeat)}`, v.repeatFail < g.maxRepeat)
  if (!open) return { gates, word: 'Hold', tone: 'text' }
  // Every model gate passed: the engine's own rules had the last word.
  if (d.fill) return { gates, word: 'Buy', tone: 'up' }
  return { gates, word: d.outcome === 'blocked' ? 'Held' : 'Hold', tone: outcomeTone, rule: realtimeRuleLabel(d.rule) }
}

function GateChain({ chain }: { chain: Chain }): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5" title="The checks in the order the engine applies them, each with the number the model gave and whether it let the trade through. A cross settles it; later checks are not reached.">
      {chain.gates.map((x) => (
        <Fragment key={x.name}>
          <span className={cn('inline-flex items-center gap-1 rounded-md pl-1.5 pr-2 h-6 text-xs nums bg-surface-2', !x.reached && 'opacity-40')} title={x.reached ? undefined : 'Not reached: an earlier check had already decided.'}>
            {x.pass ? <Check size={12} strokeWidth={2.25} className="text-up" /> : <X size={12} strokeWidth={2.25} className="text-down" />}
            <span className="text-text-2">{x.name}</span>
            <span className="font-medium text-text">{x.value}</span>
            <span className="text-text-3">{x.test}</span>
          </span>
          <ChevronRight size={12} className="text-text-3 shrink-0" />
        </Fragment>
      ))}
      <span className="inline-flex items-center gap-1.5 rounded-md px-2 h-6 text-xs font-semibold" style={TONE_STYLE[chain.tone]}>
        {chain.word}
        {chain.rule && <span className="font-medium opacity-80">· {chain.rule}</span>}
      </span>
    </div>
  )
}

/* ───────────────────────────── the book, live ───────────────────────────── */

/** One figure in the book's grid. */
function Stat({ label, value, tone, title }: { label: string; value: string; tone?: string; title?: string }): JSX.Element {
  return (
    <div className="min-w-0" title={title}>
      <div className="text-2xs text-text-3 truncate">{label}</div>
      <div className={cn('text-[13.5px] font-medium nums truncate mt-0.5', tone)}>{value}</div>
    </div>
  )
}

/**
 * Where the price sits between the stop the engine will take and the target
 * it is working towards, with the entry marked. The bar is the trade: how
 * much room is left before either level, at a glance and moving with the tape.
 */
function TradeBar({ price, entry, stop, target }: { price: number; entry: number; stop: number; target: number }): JSX.Element | null {
  if (!(target > stop)) return null
  const at = (n: number): number => clamp01((n - stop) / (target - stop)) * 100
  const winning = price >= entry
  // Once a trail has ratcheted past the entry, the entry is off the bar's left end.
  const entryOnBar = entry > stop && entry < target
  return (
    <div className="mt-3">
      <div className="relative h-1.5 rounded-full bg-surface-3 overflow-hidden">
        {/* In flow, not absolute: `.rt-gauge` sets position: relative, which beats the utility. */}
        <div className="h-full rt-gauge rounded-full" style={{ width: `${at(price)}%`, background: winning ? 'var(--color-up)' : 'var(--color-down)' }} />
        {entryOnBar && <span className="absolute inset-y-0 w-[1.5px] bg-text/60" style={{ left: `${at(entry)}%` }} title={`Entry ${px(entry, true)}`} />}
      </div>
      <div className="flex items-baseline justify-between mt-1.5 text-2xs nums text-text-3">
        <span title={`Stop ${px(stop, true)}: the engine sells here`}>
          Stop <span className="text-text-2">{px(stop)}</span>
        </span>
        {entryOnBar ? (
          <span>
            Entry <span className="text-text-2">{px(entry)}</span>
          </span>
        ) : (
          <span title={`The trailing stop has moved above the ${px(entry, true)} entry`}>Stop above entry</span>
        )}
        <span title={`Target ${px(target, true)}: the engine takes profit here`}>
          Target <span className="text-text-2">{px(target)}</span>
        </span>
      </div>
    </div>
  )
}

/**
 * The top of the panel: what the book is worth this second. The big figure is
 * the open trade's P&L when there is one and the day's when there is not,
 * both marked at the price the chart is drawing rather than at the last
 * decision's — so it moves with the tape, and a fill lands in it at once.
 */
function LiveBook({ config, symbol, state, position, exit }: { config: RealtimeConfig; symbol: string; state: RealtimeState; position: Position | null; exit: RealtimeExit | null }): JSX.Element {
  const priceOf = useLivePrice()
  const g = config.guardrails
  const live = priceOf(symbol, state.lastQuotes[symbol]) ?? null
  const { equity } = liveEquity(state, priceOf)
  const day = state.dayStartEquity !== null ? Math.round((equity - state.dayStartEquity) * 100) / 100 : null
  const dayPct = state.dayStartEquity !== null && config.allocation > 0 ? (day! / config.allocation) * 100 : null
  const openPnl = position && live ? (live - position.avgCost) * position.qty : null
  const openPct = position && live ? ((live - position.avgCost) / position.avgCost) * 100 : null
  const realizedToday = useMemo(() => {
    const d = state.dayDate
    return d ? Math.round(state.ledger.fills.filter((f) => etDateOf(f.ts) === d).reduce((sum, f) => sum + f.realized, 0) * 100) / 100 : 0
  }, [state.ledger.fills, state.dayDate])
  const hero = openPnl ?? day ?? 0
  const heroPct = openPnl !== null ? openPct : dayPct
  const shown = useRolling(hero, 320)
  const tone = toneOf(hero)
  const stop = exit ? Math.max(exit.stop, g.trailPct !== null ? exit.high * (1 - g.trailPct / 100) : 0) : null
  return (
    <section className="px-4 pt-3.5 pb-4 hair-b last:shadow-none">
      <div className="flex items-baseline gap-2">
        <span className="eyebrow">{position ? 'Open position' : 'Today'}</span>
        {position && (
          <span className="text-2xs text-text-3 nums">
            {position.qty} @ {px(position.avgCost)}
          </span>
        )}
        <span className="flex-1" />
        {position && day !== null && (
          <span className="text-2xs text-text-3 nums" title="Against the book's equity when the day opened">
            Today <span className={cn('font-medium', toneOf(day))}>{signedMoney(day)}</span>
          </span>
        )}
      </div>
      <div className="flex items-baseline gap-2 mt-1">
        <span className={cn('text-[28px] leading-8 font-semibold tracking-[-0.025em] nums', tone)}>{signedMoney(shown)}</span>
        {heroPct !== null && <span className={cn('text-sm font-medium nums', tone)}>{signedPct(heroPct)}</span>}
      </div>
      {position && exit && stop !== null && live !== null && <TradeBar price={live} entry={position.avgCost} stop={stop} target={exit.target} />}
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 mt-4">
        <Stat label="Equity" value={money(equity)} title="Cash plus every position marked at its live price" />
        <Stat label="Cash" value={money(state.ledger.cash)} title={`Of ${money(config.allocation, 0)} allocated`} />
        <Stat label="Realized today" value={signedMoney(realizedToday)} tone={toneOf(realizedToday)} title="Profit and loss booked by today's sells" />
        <Stat label="Realized all time" value={signedMoney(state.ledger.realizedPnl)} tone={toneOf(state.ledger.realizedPnl)} />
      </div>
    </section>
  )
}

/* ───────────────────────────── the panel ───────────────────────────── */

const QUIET = new Set(['quiet', 'quiet.band'])

export function DecisionPanel({ config, symbol, latest, judged, state }: { config: RealtimeConfig; symbol: string; latest: DecisionAt | null; judged: DecisionAt | null; state: RealtimeState }): JSX.Element {
  const g = config.guardrails
  const v = judged?.d.verdict ?? null
  // Fresh: this very tick asked the model. Standing: the newest tick was
  // quiet, so the answers below are the last ones given and still hold.
  const fresh = latest !== null && latest.d.verdict !== undefined
  const standing = latest !== null && judged !== null && !fresh && QUIET.has(latest.d.rule)
  const chainSrc = latest && !QUIET.has(latest.d.rule) ? latest : judged
  const chain = chainSrc ? chainFor(chainSrc, g) : null
  const headlineDecision = chainSrc?.d ?? null
  const headline = headlineDecision?.fill ? (headlineDecision.fill.side === 'buy' ? 'Buy' : 'Sell') : v ? DIRECTION[v.action] : headlineDecision ? realtimeRuleLabel(headlineDecision.rule) : '—'
  const headlineColor = headlineDecision?.fill ? (headlineDecision.fill.side === 'buy' ? 'var(--color-up)' : 'var(--color-down)') : v ? (v.action === 'hold' ? 'var(--color-text)' : COLOR[v.action]) : headlineDecision?.outcome === 'blocked' ? WARN : 'var(--color-muted)'
  const headlinePct = useRolling(v ? (v.probabilities[v.action] ?? 0) : 0)
  const offered = v ? ORDER.filter((a) => v.probabilities[a] !== undefined) : []
  const held = v !== null && (v.reversal !== undefined || v.trendIntact !== undefined)
  const position = state.ledger.positions.find((p) => p.symbol === symbol) ?? null
  // The book below lists positions only when there is more than this one: an
  // older multi-symbol agent's other names. This symbol's is the top of the panel.
  const others = state.ledger.positions.filter((p) => p.symbol !== symbol)
  const priceOf = useLivePrice()
  const tick = judged?.tick ?? null
  const usage = tick?.usage ?? null
  const callMeta = tick ? [tick.model, tick.latencyMs !== undefined ? `${Math.round(tick.latencyMs)} ms` : null, usage ? `${compactNumber(usage.input)} tok` : null, usage ? usd(realtimeModelCostUsd(usage.input)) : null].filter(Boolean).join(' · ') : null
  return (
    <div className="flex flex-col">
      <LiveBook config={config} symbol={symbol} state={state} position={position} exit={state.exits[symbol] ?? null} />

      <section className="px-4 pt-3.5 pb-4 hair-b last:shadow-none">
        <div className="flex items-baseline gap-2">
          <span className="eyebrow" title={position ? `The model is asked whether to keep the position or close it, looking ${g.horizonMin} minutes ahead.` : `The model is asked whether to open a position, looking ${g.horizonMin} minutes ahead.`}>
            {position ? 'Keep or close' : 'Open a trade'} · next {g.horizonMin} min
          </span>
          <span className="flex-1" />
          <span
            className="text-2xs text-text-3 nums truncate"
            title={
              standing && latest
                ? `Standing: the newest check (${realtimeRuleLabel(latest.d.rule).toLowerCase()}, ${ago(latest.tick.at)}) did not ask the model, so these are the last answers it gave.`
                : 'When the model was last asked about this symbol. Below the headline: which versioned model answered, the round trip, and the tokens the call used at list price (input only; output is free).'
            }
          >
            {tick ? `${standing ? 'Standing · asked' : 'Asked'} ${ago(tick.at)}` : 'Not asked yet'}
          </span>
        </div>

        <div className="flex items-end gap-3 mt-2.5">
          <div className="flex items-baseline gap-2 min-w-0" style={{ color: headlineColor }}>
            <span className="text-[26px] leading-7 font-semibold tracking-[-0.02em] truncate">{headline}</span>
            {v && <span className="text-lg leading-7 font-medium nums">{pct(headlinePct)}</span>}
          </div>
          <span className="flex-1" />
          {v && (
            <div className="text-right shrink-0" title={`Confidence ${v.confidence.toFixed(2)}: how peaked the up / down / flat split is. 1 means all the probability on one answer; a low figure means the answers were close and the headline is a narrow win.`}>
              <div className="text-2xs text-text-3">Confidence</div>
              <div className="text-sm font-medium nums mt-0.5">{v.confidence.toFixed(2)}</div>
            </div>
          )}
        </div>
        {callMeta && <div className="text-2xs text-text-3 nums mt-1.5 truncate">{callMeta}</div>}
        {headlineDecision?.fill && (
          // The fill itself, at a glance: the price in the fill's colour, then the size and what it made.
          <div className="text-sm nums mt-2 flex items-baseline gap-2 flex-wrap">
            <span className="font-semibold" style={{ color: headlineColor }}>
              {headlineDecision.fill.side === 'buy' ? 'Bought' : 'Sold'} at {px(headlineDecision.fill.price)}
            </span>
            <span className="text-muted">× {headlineDecision.fill.qty}</span>
            {headlineDecision.econ?.notional !== undefined && <span className="text-muted">{money(headlineDecision.econ.notional)}</span>}
            {headlineDecision.econ?.realized !== undefined && <span className={cn('font-semibold', toneOf(headlineDecision.econ.realized))}>{signedMoney(headlineDecision.econ.realized)}</span>}
          </div>
        )}

        {v && offered.length ? (
          <>
            <GroupLabel className="mt-4" hint={`Where the price is after ${g.horizonMin} minutes. The tick on each bar is the threshold.`}>
              Direction
            </GroupLabel>
            {offered.map((a) => (
              <Gauge
                key={a}
                label={DIRECTION[a]}
                value={v.probabilities[a] ?? 0}
                on={v.action === a}
                color={COLOR[a]}
                dim={DIM[a]}
                marker={a === 'buy' && !held ? g.buyThreshold : a === 'sell' && held ? g.sellThreshold : undefined}
                pass={a === 'buy' && !held ? (v.probabilities.buy ?? 0) >= g.buyThreshold : a === 'sell' && held ? (v.probabilities.sell ?? 0) < g.sellThreshold : undefined}
                hint={a === 'buy' ? `P(higher after ${g.horizonMin} min by more than the noise). A buy needs at least ${pct(g.buyThreshold)}.` : a === 'sell' ? `P(lower after ${g.horizonMin} min by more than the noise). While holding, ${pct(g.sellThreshold)} or more closes the position.` : `P(about where it is after ${g.horizonMin} min: inside the ordinary noise, not enough to trade).`}
              />
            ))}
            {!held && (v.extended !== undefined || v.setup !== undefined || v.regime !== undefined || v.repeatFail !== undefined) && (
              <>
                <GroupLabel className="mt-3.5" hint="Is the move over? How clean is it? Does this name pay today?">
                  Before buying
                </GroupLabel>
                {v.extended !== undefined && <Gauge label="Extended" value={v.extended} on={v.extended >= g.maxExtended} color={WARN} dim={WARN_DIM} marker={g.maxExtended} pass={v.extended < g.maxExtended} hint={`P(the move has already happened, so a buy now would be chasing). A buy is refused at ${pct(g.maxExtended)} or more.`} />}
                {v.setup !== undefined && <ScoreMeter label="Setup" score={v.setup} probabilities={v.setupProbabilities} confidence={v.setupConfidence} minimum={g.minSetup} levels={SETUP_LEVELS} what="Setup quality: how cleanly trend, flow and structure line up for a long entry with a defined risk." />}
                {v.regime !== undefined && <ScoreMeter label="Carrying" score={v.regime} probabilities={v.regimeProbabilities} confidence={v.regimeConfidence} minimum={g.minRegime} levels={REGIME_LEVELS} what="How well this symbol has actually been carrying a move today, judged partly on how the agent's own trades in it turned out: chop takes the stop before the target." />}
                {v.repeatFail !== undefined && <Gauge label="Repeat" value={v.repeatFail} on={v.repeatFail >= g.maxRepeat} color={WARN} dim={WARN_DIM} marker={g.maxRepeat} pass={v.repeatFail < g.maxRepeat} hint={`P(a buy here repeats an entry that has already failed in this symbol today: the same tape that produced a loss). A buy is refused at ${pct(g.maxRepeat)} or more.`} />}
              </>
            )}
            {held && (
              <>
                <GroupLabel className="mt-3.5" hint="Is it turning against us? Does the reason to hold still stand?">
                  While holding
                </GroupLabel>
                {v.reversal !== undefined && <Gauge label="Reversal" value={v.reversal} on={v.reversal >= g.reversalThreshold} color={WARN} dim={WARN_DIM} marker={g.reversalThreshold} pass={v.reversal < g.reversalThreshold} hint={`P(a sharp reversal against the position right now: a decisive turn, not a pause). ${pct(g.reversalThreshold)} or more closes the position on its own.`} />}
                {v.trendIntact !== undefined && <Gauge label="Intact" value={v.trendIntact} on={v.trendIntact > g.minTrendIntact} color="var(--color-up)" dim={DIM.buy} marker={g.minTrendIntact} pass={v.trendIntact > g.minTrendIntact} hint={`P(the move that justified the entry is still intact: the trend and the flow that carried it are still there). At ${pct(g.minTrendIntact)} or less, on ${g.sellConfirmations} checks in a row once the trade is ${g.minHoldSec} s old, the position is closed.`} />}
              </>
            )}
          </>
        ) : (
          <p className="text-xs text-muted mt-3 leading-relaxed">{headlineDecision ? headlineDecision.detail : 'Nothing yet. The first check asks the model and the answers land here.'}</p>
        )}

        {chain && chainSrc && (
          <div className="mt-4">
            <GroupLabel hint="The checks in order, then the word the engine acted on.">What happened</GroupLabel>
            <GateChain key={chainSrc.tick.id} chain={chain} />
            {chainSrc.d.rule !== 'jev.hold' && (
              <p className={cn('text-xs mt-2 leading-relaxed', chainSrc.d.outcome === 'blocked' ? 'text-warn' : chainSrc.d.outcome === 'error' ? 'text-down' : 'text-muted')}>{chainSrc.d.detail}</p>
            )}
          </div>
        )}
      </section>

      {others.length > 0 && (
        <section className="px-4 py-3">
          <div className="eyebrow mb-1.5">Other positions</div>
          {others.map((p) => {
            const last = priceOf(p.symbol, state.lastQuotes[p.symbol])
            const upnl = last ? (last - p.avgCost) * p.qty : null
            return (
              <div key={p.symbol} className="flex items-center gap-2 text-xs py-0.5 nums">
                <span className="font-medium w-16 truncate">{p.symbol}</span>
                <span className="text-muted">
                  {p.qty} @ {px(p.avgCost)}
                </span>
                <span className="flex-1" />
                <span className={cn('font-medium', toneOf(upnl))}>{upnl === null ? '—' : signedMoney(upnl)}</span>
              </div>
            )
          })}
        </section>
      )}
    </div>
  )
}
