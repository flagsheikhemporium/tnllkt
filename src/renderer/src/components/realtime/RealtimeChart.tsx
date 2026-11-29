// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import type { JSX, ReactNode } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Position } from '@shared/ledger'
import { realtimeRuleLabel, type RealtimeDecision, type RealtimeExit, type RealtimeTick } from '@shared/realtimeAgents'
import type { PricePoint } from '@renderer/store/realtimeStore'
import { clockTimeSec, cn, px, signedPct } from '@renderer/lib/format'
import { smoothPath } from './smooth'

/**
 * The hero: one symbol's live price as a calm sliding line, a strip of
 * decision pips underneath (one per check, in the same language as the
 * watchlist's activity strip), a bead where a fill printed, the last price on
 * a tag that rides the line's end, and two overlays — the price and the
 * stance top-left, what the engine is doing top-right.
 *
 * Every colour is a theme token, so both schemes draw it the same way.
 * Motion is transform/opacity only and keyed per point, so each cue plays
 * once on the instant it belongs to and never again.
 */
const STEP = 8 // px per sample
const ANCHOR_GAP = 96 // the newest point sits this far from the right edge
const PAD_TOP = 92
const PAD_BOTTOM = 64
const EASE = 0.12
const MIN_RANGE_PCT = 0.002 // 0.20% of price, so a quiet tape stays calm
const PIP_W = 3
const STRIP_BOTTOM = 18 // the pips stand on this line, measured up from the bottom edge
const LEVEL_NOTE_BOTTOM = 42

type Kind = 'buy' | 'sell' | 'hold' | 'blocked' | 'quiet' | 'error' | 'none'

function kindOf(d: RealtimeDecision | undefined): Kind {
  if (!d) return 'none'
  if (d.fill) return d.fill.side
  if (d.outcome === 'error') return 'error'
  if (d.outcome === 'blocked') return 'blocked'
  if (d.outcome === 'quiet') return 'quiet'
  return 'hold'
}

/** A pip per check: a fill stands full height in its colour, a refusal amber, a hold a stub, a check not worth asking a faint tick. */
const PIP: Record<Kind, { fill: string; h: number; opacity: number }> = {
  buy: { fill: 'var(--color-up)', h: 14, opacity: 1 },
  sell: { fill: 'var(--color-down)', h: 14, opacity: 1 },
  hold: { fill: 'var(--color-text-3)', h: 7, opacity: 0.7 },
  blocked: { fill: 'var(--color-warn)', h: 10, opacity: 0.85 },
  quiet: { fill: 'var(--color-text-3)', h: 4, opacity: 0.35 },
  error: { fill: 'var(--color-down)', h: 10, opacity: 0.55 },
  none: { fill: 'transparent', h: 0, opacity: 0 }
}

const WORD: Record<Kind, string> = { buy: 'Buying', sell: 'Selling', hold: 'Holding', blocked: 'Held back', quiet: 'Quiet', error: 'No answer', none: 'Waiting' }
const WORD_COLOR: Record<Kind, string> = {
  buy: 'var(--color-up)',
  sell: 'var(--color-down)',
  hold: 'var(--color-text)',
  blocked: 'var(--color-warn)',
  quiet: 'var(--color-muted)',
  error: 'var(--color-down)',
  none: 'var(--color-muted)'
}
const DOT_COLOR: Record<Kind, string> = { ...WORD_COLOR, hold: 'var(--color-text-2)' }

export function RealtimeChart({
  symbol,
  points,
  ticks,
  position,
  exit,
  effectiveStop,
  empty
}: {
  symbol: string
  points: PricePoint[]
  ticks: RealtimeTick[]
  position: Position | null
  exit: RealtimeExit | null
  effectiveStop: number | null
  /** What to show before the first price — the page says why there is none yet. */
  empty?: ReactNode
}): JSX.Element {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const scaleRef = useRef<{ lo: number; hi: number; t: number; symbol: string } | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState<number | null>(null)
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '')

  useEffect(() => {
    const el = panelRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect
      setSize((s) => (Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: Math.round(r.width), h: Math.round(r.height) }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { w, h } = size

  // Decisions for THIS symbol, keyed by the instant of their tick — the tick
  // emits a sample stamped with the same instant, so a pip lands on a point.
  const byTime = useMemo(() => {
    const m = new Map<number, { d: RealtimeDecision; tick: RealtimeTick }>()
    for (const t of ticks) {
      const d = t.decisions.find((x) => x.symbol === symbol)
      if (d) m.set(Date.parse(t.at), { d, tick: t })
    }
    return m
  }, [ticks, symbol])

  const model = useMemo(() => {
    const plotH = h - PAD_TOP - PAD_BOTTOM
    if (w < 160 || plotH < 60 || points.length === 0) return null
    const n = Math.max(2, Math.ceil((w - ANCHOR_GAP) / STEP) + 2)
    const series = points.slice(-n)
    const last = series[series.length - 1]
    const startIdx = points.length - series.length
    const fx = (i: number): number => i * STEP

    let lo = Infinity
    let hi = -Infinity
    let sum = 0
    for (const s of series) {
      if (s.p < lo) lo = s.p
      if (s.p > hi) hi = s.p
      sum += s.p
    }
    const mean = sum / series.length
    const floor = Math.max(mean * MIN_RANGE_PCT, 1e-9)
    if (hi - lo < floor) {
      lo = mean - floor / 2
      hi = mean + floor / 2
    }
    const prev = scaleRef.current
    if (prev && prev.symbol === symbol) {
      if (prev.t === last.t) {
        lo = prev.lo
        hi = prev.hi
      } else {
        lo = prev.lo + (lo - prev.lo) * EASE
        hi = prev.hi + (hi - prev.hi) * EASE
      }
      for (const s of series) {
        if (s.p < lo) lo = s.p
        if (s.p > hi) hi = s.p
      }
      if (hi - lo < floor) {
        const c = (hi + lo) / 2
        lo = c - floor / 2
        hi = c + floor / 2
      }
    }
    scaleRef.current = { lo, hi, t: last.t, symbol }

    const range = hi - lo || 1
    const fy = (p: number): number => PAD_TOP + (1 - (p - lo) / range) * plotH
    const pts = series.map((s, i) => [fx(i), fy(s.p)] as const)
    const line = smoothPath(pts)
    const base = h - PAD_BOTTOM
    const area = `${line} L${pts[pts.length - 1][0].toFixed(1)} ${base} L${pts[0][0].toFixed(1)} ${base} Z`

    const pips: { key: number; x: number; kind: Kind }[] = []
    const beads: { key: number; x: number; y: number; fill: string; side: 'buy' | 'sell'; price: number }[] = []
    series.forEach((s, i) => {
      const hit = byTime.get(s.t)
      if (!hit) return
      const kind = kindOf(hit.d)
      pips.push({ key: s.t, x: fx(i) - PIP_W / 2, kind })
      if (hit.d.fill) beads.push({ key: s.t, x: fx(i), y: fy(s.p), fill: hit.d.fill.side === 'buy' ? 'var(--color-up)' : 'var(--color-down)', side: hit.d.fill.side, price: hit.d.fill.price })
    })
    const ticksY = [0.25, 0.5, 0.75].map((f) => ({ y: PAD_TOP + plotH * f, label: px(lo + (1 - f) * range) }))
    // The position's levels: a dashed line where one sits inside the window,
    // a note along the bottom where it sits outside — the window stays tight
    // to the tape (a stop 1% away would otherwise flatten every move into a band).
    const inside: { y: number; label: string; color: string }[] = []
    const outside: { label: string; color: string; up: boolean }[] = []
    const level = (price: number, name: string, color: string): void => {
      if (price >= lo && price <= hi) inside.push({ y: fy(price), label: `${name} ${px(price)}`, color })
      else outside.push({ label: `${name} ${px(price)}`, color, up: price > hi })
    }
    if (position && exit) level(exit.target, 'Target', 'var(--color-up)')
    if (position && effectiveStop !== null) level(effectiveStop, 'Stop', 'var(--color-down)')
    if (position) level(position.avgCost, 'Entry', 'var(--color-muted)')

    return {
      line,
      area,
      pips,
      beads,
      hot: beads.length ? beads[beads.length - 1] : null,
      ticksY,
      inside,
      outside,
      fx,
      fy,
      series,
      startIdx,
      last,
      base,
      shift: w - ANCHOR_GAP - fx(series.length - 1),
      endY: fy(last.p)
    }
  }, [points, w, h, byTime, symbol, position, exit, effectiveStop])

  const hv = useMemo(() => {
    if (!model || hover === null) return null
    const i = hover - model.startIdx
    const s = model.series[i]
    if (!s) return null
    const x = model.fx(i)
    const hit = byTime.get(s.t)
    const kind = kindOf(hit?.d)
    return {
      x,
      y: model.fy(s.p),
      // The card sits beside the pointer, on whichever side has room.
      left: x + model.shift,
      flip: x + model.shift > w - 200,
      top: Math.min(Math.max(model.fy(s.p) - 86, PAD_TOP - 40), model.base - 80),
      time: clockTimeSec(s.t),
      price: px(s.p),
      what: hit?.d.fill ? `${hit.d.fill.side === 'buy' ? 'Bought' : 'Sold'} ${hit.d.fill.qty} @ ${px(hit.d.fill.price)}` : hit ? realtimeRuleLabel(hit.d.rule) : 'Price sample',
      tint: hit ? WORD_COLOR[kind] : 'var(--color-muted)',
      meta: hit?.tick.latencyMs !== undefined ? `${Math.round(hit.tick.latencyMs)} ms` : hit ? 'No model call' : ''
    }
  }, [model, hover, w, byTime])

  // The latest decision for the overlays: the newest tick that judged this symbol.
  const latest = useMemo(() => {
    for (let i = ticks.length - 1; i >= 0; i--) {
      const d = ticks[i].decisions.find((x) => x.symbol === symbol)
      if (d) return { d, tick: ticks[i] }
    }
    return null
  }, [ticks, symbol])
  const kind = kindOf(latest?.d)
  const conf = latest?.d.verdict ? Math.max(...Object.values(latest.d.verdict.probabilities).map((v) => v ?? 0)) : null
  const lastPrice = points[points.length - 1]?.p ?? latest?.d.price ?? null
  const move = points.length >= 2 && points[0].p > 0 && lastPrice !== null ? ((lastPrice - points[0].p) / points[0].p) * 100 : null
  const statusMeta = [latest?.tick.latencyMs !== undefined ? `${Math.round(latest.tick.latencyMs)} ms` : latest ? 'no model call' : null, conf !== null ? `conf ${conf.toFixed(2)}` : latest ? realtimeRuleLabel(latest.d.rule).toLowerCase() : null].filter(Boolean).join(' · ')
  const tagLabel = model ? px(model.last.p) : ''
  const tagW = Math.max(56, tagLabel.length * 6.9 + 14)

  return (
    <div
      ref={panelRef}
      data-panel="chart"
      className="relative flex-1 min-h-0 card overflow-hidden"
      onPointerMove={(ev) => {
        if (ev.pointerType !== 'mouse' || !model) return
        const r = ev.currentTarget.getBoundingClientRect()
        const i = Math.round((ev.clientX - r.left - model.shift) / STEP)
        setHover(i >= 0 && i < model.series.length ? model.startIdx + i : null)
      }}
      onPointerLeave={() => setHover(null)}
    >
      {!model ? (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-muted">{points.length ? 'Measuring…' : (empty ?? 'Waiting for the first price…')}</div>
      ) : (
        <>
          <svg className="absolute inset-0 block" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
            <defs>
              <linearGradient id={`g${gid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-text)" stopOpacity="0.075" />
                <stop offset="100%" stopColor="var(--color-text)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {model.ticksY.map((t) => (
              <line key={t.y} x1="0" x2={w} y1={t.y} y2={t.y} stroke="var(--color-line-faint)" strokeWidth="1" />
            ))}
            {model.inside.map((l) => (
              <line key={l.label} x1="0" x2={w - tagW - 12} y1={l.y} y2={l.y} stroke={l.color} strokeWidth="1" strokeDasharray="3 4" opacity="0.6" />
            ))}
            <g className="rt-slide" style={{ transform: `translateX(${model.shift.toFixed(1)}px)` }}>
              <path d={model.area} fill={`url(#g${gid})`} />
              <path d={model.line} fill="none" stroke="var(--color-text)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
              {model.beads.map((b) => (
                <g key={b.key}>
                  <circle className={b.key === model.hot?.key ? 'rt-bead-pop' : undefined} cx={b.x} cy={b.y} r="3.4" fill={b.fill} stroke="var(--color-surface)" strokeWidth="1.5" />
                  {/* The fill's price beside its bead — buys above the line, sells below, so a quick round trip does not stack them. A surface-coloured halo keeps it legible over the line. */}
                  <text className="nums" x={b.x} y={b.side === 'buy' ? b.y - 10 : b.y + 18} textAnchor="middle" fontSize="10.5" fontWeight="600" fill={b.fill} stroke="var(--color-surface)" strokeWidth="3" paintOrder="stroke" strokeLinejoin="round">
                    {b.side === 'buy' ? 'B' : 'S'} {px(b.price)}
                  </text>
                </g>
              ))}
              {model.hot && (
                <g key={model.hot.key}>
                  <line className="rt-riser" x1={model.hot.x} x2={model.hot.x} y1={h - STRIP_BOTTOM - 14} y2={model.hot.y} stroke={model.hot.fill} strokeWidth="1" />
                  <circle className="rt-ripple" cx={model.hot.x} cy={model.hot.y} r="3.4" fill="none" stroke={model.hot.fill} strokeWidth="2" />
                </g>
              )}
              {model.pips.map((c, i) => {
                const pip = PIP[c.kind]
                const newest = i === model.pips.length - 1
                return <rect key={c.key} className={newest ? 'rt-cell-pop' : undefined} style={newest ? { transformOrigin: 'center bottom' } : undefined} x={c.x} y={h - STRIP_BOTTOM - pip.h} width={PIP_W} height={pip.h} rx="1" fill={pip.fill} opacity={pip.opacity} />
              })}
              {hv && (
                <g>
                  <line x1={hv.x} x2={hv.x} y1={PAD_TOP - 16} y2={model.base + 8} stroke="var(--color-text)" strokeWidth="1" opacity="0.18" />
                  <circle cx={hv.x} cy={hv.y} r="4.5" fill="var(--color-surface)" stroke="var(--color-text)" strokeWidth="1.6" />
                </g>
              )}
            </g>
            {model.ticksY.map((t) => (
              <text key={`l${t.y}`} className="nums" x={w - 10} y={t.y - 5} textAnchor="end" fontSize="10.5" fill="var(--color-text-3)">
                {t.label}
              </text>
            ))}
            <g className="rt-tag" style={{ transform: `translateY(${model.endY.toFixed(1)}px)` }}>
              <line x1={w - ANCHOR_GAP + 8} x2={w - tagW - 8} y1="0" y2="0" stroke="var(--color-muted)" strokeWidth="1" strokeDasharray="1 3" opacity="0.7" />
              <circle className="rt-halo" cx={w - ANCHOR_GAP} cy="0" r="4" fill="var(--color-text)" />
              <circle cx={w - ANCHOR_GAP} cy="0" r="3.6" fill="var(--color-text)" />
              <rect x={w - tagW - 6} y="-10.5" width={tagW} height="21" rx="5" fill="var(--color-text)" />
              <text className="nums" x={w - 6 - tagW / 2} y="4" textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--color-surface)">
                {tagLabel}
              </text>
            </g>
          </svg>
          <div aria-hidden className="absolute top-0 bottom-0 left-0 w-16 pointer-events-none" style={{ background: 'linear-gradient(90deg, var(--color-surface), transparent)' }} />

          {/* A level inside the window is named on its own line, over the fade so it stays readable. */}
          {model.inside.map((l) => (
            <span key={l.label} className="absolute left-4 -translate-y-1/2 inline-flex items-center h-[18px] px-1.5 rounded-[4px] bg-surface text-2xs font-medium nums pointer-events-none" style={{ top: l.y, color: l.color, boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${l.color} 35%, transparent)` }}>
              {l.label}
            </span>
          ))}

          {model.outside.length > 0 && (
            <div className="absolute left-4 flex items-center gap-4 pointer-events-none text-2xs font-medium nums" style={{ bottom: LEVEL_NOTE_BOTTOM }}>
              {model.outside.map((l) => (
                <span key={l.label} style={{ color: l.color }}>
                  {l.label} {l.up ? '↑' : '↓'}
                </span>
              ))}
            </div>
          )}

          <div className="absolute top-4 left-5 pointer-events-none">
            <div className="text-[30px] leading-9 font-semibold tracking-[-0.025em] nums">{lastPrice !== null ? px(lastPrice) : '—'}</div>
            <div className="flex items-center gap-x-2 mt-0.5 text-xs text-muted nums whitespace-nowrap">
              {move !== null && <span className={cn('font-medium', move >= 0 ? 'text-up' : 'text-down')}>{signedPct(move)}</span>}
              {move !== null && <span aria-hidden className="text-text-3">·</span>}
              <span>{position ? `Long ${position.qty} @ ${px(position.avgCost)}` : 'No position'}</span>
            </div>
          </div>

          <div className="absolute top-4 right-4 flex flex-col items-end gap-1.5 pointer-events-none">
            <span key={`${latest?.tick.id ?? 'none'}-${kind}`} className="inline-flex items-center gap-1.5 h-6 px-2 rounded-md bg-surface-2 text-xs font-medium fade-in" style={{ color: WORD_COLOR[kind] }}>
              <span className="dot" style={{ background: DOT_COLOR[kind] }} />
              {WORD[kind]}
            </span>
            {statusMeta && <span className="text-2xs text-text-3 nums whitespace-nowrap">{statusMeta}</span>}
          </div>

          {hv && (
            <div className="absolute pointer-events-none card-float px-3 py-2 min-w-[132px] whitespace-nowrap" style={{ left: hv.flip ? hv.left - 14 : hv.left + 14, top: hv.top, transform: hv.flip ? 'translateX(-100%)' : undefined }}>
              <div className="text-2xs text-text-3 nums">{hv.time}</div>
              <div className="text-[15px] font-semibold tracking-[-0.01em] nums mt-0.5">{hv.price}</div>
              <div className="text-xs font-medium mt-0.5" style={{ color: hv.tint }}>
                {hv.what}
              </div>
              {hv.meta && <div className="text-2xs text-text-3 nums mt-0.5">{hv.meta}</div>}
            </div>
          )}
        </>
      )}
    </div>
  )
}
