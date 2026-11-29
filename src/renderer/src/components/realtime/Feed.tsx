// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import type { JSX } from 'react'
import { useMemo } from 'react'
import { realtimeRuleLabel, type RealtimeDecision, type RealtimeTick } from '@shared/realtimeAgents'
import { clockTimeSec, cn, compactNumber, px, signedMoney } from '@renderer/lib/format'

type Kind = 'buy' | 'sell' | 'hold' | 'blocked' | 'quiet' | 'error'

function kindOf(d: RealtimeDecision): Kind {
  if (d.fill) return d.fill.side
  if (d.outcome === 'error') return 'error'
  if (d.outcome === 'blocked') return 'blocked'
  if (d.outcome === 'quiet') return 'quiet'
  return 'hold'
}

const WORD: Record<Kind, string> = { buy: 'Buy', sell: 'Sell', hold: 'Hold', blocked: 'Held', quiet: 'Quiet', error: 'Error' }
const WORD_CLASS: Record<Kind, string> = { buy: 'text-up', sell: 'text-down', hold: 'text-text', blocked: 'text-warn', quiet: 'text-text-3', error: 'text-down' }
const ROW_TINT: Record<Kind, string> = {
  buy: 'color-mix(in oklab, var(--color-up) 7%, transparent)',
  sell: 'color-mix(in oklab, var(--color-down) 7%, transparent)',
  hold: 'transparent',
  blocked: 'color-mix(in oklab, var(--color-warn) 6%, transparent)',
  quiet: 'transparent',
  error: 'color-mix(in oklab, var(--color-down) 5%, transparent)'
}
/** The columns, shared by the header and every row so they line up. Confidence and latency step aside when the log is narrow. */
const COL = {
  time: 'w-[76px] shrink-0',
  word: 'w-10 shrink-0',
  price: 'w-[84px] shrink-0 text-right',
  conf: 'w-9 shrink-0 text-right hidden @min-[500px]:block',
  lat: 'w-14 shrink-0 text-right hidden @min-[500px]:block'
}

/**
 * One row per check for the selected symbol, newest first: the time to the
 * second, what the engine did, the price it did it at (a fill's own price, in
 * the fill's colour), the model's confidence and latency, and what happened —
 * a fill's size and, for a sell, what it made; the tokens a model call used;
 * or the rule that held the verdict back. Every check the page holds is here;
 * the list scrolls under a header that stays put.
 */
export function Feed({ ticks, symbol }: { ticks: RealtimeTick[]; symbol: string }): JSX.Element {
  const rows = useMemo(() => {
    const out: { tick: RealtimeTick; d: RealtimeDecision }[] = []
    for (let i = ticks.length - 1; i >= 0; i--) {
      const d = ticks[i].decisions.find((x) => x.symbol === symbol)
      if (d) out.push({ tick: ticks[i], d })
    }
    return out
  }, [ticks, symbol])

  return (
    <section className="@container flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden pt-3">
      <div className="px-4 pb-1.5 flex items-baseline gap-2">
        <span className="eyebrow">Checks</span>
        <span className="text-2xs text-text-3 nums">{rows.length.toLocaleString('en-US')}</span>
      </div>
      <div className="h-6 flex items-center gap-3 px-4 text-2xs text-text-3 hair-b whitespace-nowrap" aria-hidden>
        <span className={COL.time}>Time</span>
        <span className={COL.word}>Action</span>
        <span className={COL.price}>Price</span>
        <span className={COL.conf}>Conf</span>
        <span className={COL.lat}>Latency</span>
        <span className="flex-1 min-w-0 pl-2">Detail</span>
      </div>
      <div className="relative flex-1 min-h-0 overflow-y-auto">
        {rows.length === 0 ? (
          <div className="h-7 flex items-center px-4 text-xs text-text-3">No checks yet</div>
        ) : (
          rows.map(({ tick, d }, i) => {
            const kind = kindOf(d)
            const conf = d.verdict ? Math.max(...Object.values(d.verdict.probabilities).map((v) => v ?? 0)).toFixed(2) : ''
            const lat = tick.latencyMs !== undefined && d.verdict ? `${Math.round(tick.latencyMs)} ms` : ''
            const price = d.fill ? d.fill.price : d.price
            let detail: JSX.Element | string
            let muted = false
            if (d.fill) {
              detail = (
                <>
                  <span className="text-text-2">× {d.fill.qty}</span>
                  {d.econ?.realized !== undefined && <span className={cn('ml-2 font-semibold', d.econ.realized >= 0 ? 'text-up' : 'text-down')}>{signedMoney(d.econ.realized)}</span>}
                </>
              )
            } else if (kind === 'hold') {
              // What the answer cost in tokens.
              detail = tick.usage ? `${compactNumber(tick.usage.input)} tok` : ''
              muted = true
            } else {
              detail = realtimeRuleLabel(d.rule)
              muted = kind === 'quiet'
            }
            return (
              <div key={tick.id} className={cn('h-7 flex items-center gap-3 px-4 whitespace-nowrap overflow-hidden text-xs nums', i === 0 && 'rt-row-new')} style={{ background: ROW_TINT[kind] }} title={d.detail}>
                <span className={cn(COL.time, 'text-text-3')}>{clockTimeSec(tick.at)}</span>
                <span className={cn(COL.word, 'font-medium', WORD_CLASS[kind])}>{WORD[kind]}</span>
                <span className={cn(COL.price, d.fill ? cn('font-semibold', WORD_CLASS[kind]) : 'text-text-2')}>{price !== null ? px(price) : '—'}</span>
                <span className={cn(COL.conf, 'text-text-3')}>{conf}</span>
                <span className={cn(COL.lat, 'text-text-3')}>{lat}</span>
                <span className={cn('flex-1 min-w-0 truncate pl-2', muted ? 'text-text-3' : WORD_CLASS[kind])}>{detail}</span>
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}
