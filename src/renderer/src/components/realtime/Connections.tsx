import type { JSX, ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Check, Plus, RefreshCw, Settings } from 'lucide-react'
import { useRealtime } from '@renderer/store/realtimeStore'
import { ago, cn, usd } from '@renderer/lib/format'
import { BrandMark, StatusDot, type DotTone } from '@renderer/components/common/Primitives'
import { Sheet } from '@renderer/components/common/Sheet'
import {
  REALTIME_JEV_USD_PER_MTOK_INPUT,
  REALTIME_STREAM_FEED_LABEL,
  REALTIME_STREAM_LEG_OFF,
  realtimeUsage,
  sumRealtimeUsage,
  type RealtimeStreamFeed,
  type RealtimeStreamState
} from '@shared/realtimeAgents'

/**
 * The three services the app talks to, and where the operator manages them:
 * TypeSafe (the model, a key), Alpaca (stock prices, a key) and Coinbase
 * (crypto prices, no key). The same two key forms serve the first-run setup
 * page and the Settings sheet; the status bar at the bottom of the window
 * says how each one is doing and opens Settings.
 */

export const RESTART_MSG = 'The app needs a restart to pick up the Real time engine — quit it and run `npm run dev` again.'
const TYPESAFE_KEYS_URL = 'https://console.typesafe.ai/settings/keys'
const TYPESAFE_DOCS_URL = 'https://docs.typesafe.ai/'
const ALPACA_URL = 'https://alpaca.markets/'

const STREAM_STATE_LABEL: Record<RealtimeStreamState, string> = { off: 'Off', connecting: 'Connecting…', live: 'Live', reconnecting: 'Reconnecting…', error: 'Error' }
const FEED_SHORT: Record<RealtimeStreamFeed, string> = { iex: 'IEX', sip: 'SIP', test: 'Test feed' }

export function legTone(state: RealtimeStreamState | undefined): DotTone {
  return state === 'live' ? 'live' : state === 'connecting' || state === 'reconnecting' ? 'busy' : state === 'error' ? 'warn' : 'off'
}

/** IPC wraps a thrown Error as "Error invoking remote method 'x': Error: <msg>". */
function ipcError(e: unknown): string {
  return ((e as Error)?.message ?? String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function ExtLink({ href, children }: { href: string; children: ReactNode }): JSX.Element {
  return (
    <button type="button" className="inline-flex items-center gap-0.5 text-xs text-muted hover:text-text shrink-0 transition-colors" onClick={() => void window.tb.openExternal(href)}>
      {children}
      <ArrowUpRight size={12} />
    </button>
  )
}

/* ───────────────────────────── the key forms ───────────────────────────── */

export function TypeSafeKeyForm(): JSX.Element {
  const key = useRealtime((s) => s.key)
  const setKey = useRealtime((s) => s.setKey)
  const clearKey = useRealtime((s) => s.clearKey)
  const testKey = useRealtime((s) => s.testKey)
  const [value, setValue] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const stored = Boolean(key?.hasKey)
  useEffect(() => setEditing(!stored), [stored])
  const bridgeMissing = typeof window.tb.realtime?.setKey !== 'function'
  const notice = err ?? (bridgeMissing ? RESTART_MSG : null)
  const save = async (): Promise<void> => {
    if (!value.trim()) return
    setBusy(true)
    setErr(null)
    try {
      await setKey(value.trim())
      setValue('')
      setEditing(false)
      await testKey()
    } catch (e) {
      setErr(bridgeMissing ? RESTART_MSG : ipcError(e))
    } finally {
      setBusy(false)
    }
  }
  const tone: DotTone = key?.error ? 'warn' : key?.testedAt ? 'live' : 'off'
  const line = key?.error ? `The last test failed: ${key.error}` : key?.testedAt ? `Working${key.models?.length ? ` · ${key.models.join(', ')}` : ''} · tested ${ago(key.testedAt)}` : 'Stored · not tested yet'
  return (
    <div>
      {editing ? (
        <div className="flex items-center gap-2">
          <input
            className="input mono text-xs h-8 flex-1 min-w-0"
            type="password"
            autoComplete="off"
            aria-label="TypeSafe API key"
            placeholder="Paste your TypeSafe key"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save()
            }}
          />
          <button className="btn btn-primary btn-sm" disabled={busy || !value.trim()} onClick={() => void save()}>
            Save
          </button>
          {stored && (
            <button className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
              Cancel
            </button>
          )}
        </div>
      ) : (
        <>
          <StatusLine tone={tone} warn={Boolean(key?.error)}>
            {line}
          </StatusLine>
          <div className="flex items-center gap-1 mt-2 -ml-2.5">
            <button
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                void testKey().finally(() => setBusy(false))
              }}
            >
              <RefreshCw size={12} className={cn(busy && 'animate-spin')} /> Test
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setEditing(true)}>
              Replace
            </button>
            <button className="btn btn-ghost-danger btn-sm" onClick={() => void clearKey()}>
              Remove
            </button>
          </div>
        </>
      )}
      {notice && <p className="text-xs text-down mt-2 leading-snug">{notice}</p>}
    </div>
  )
}

export function AlpacaKeyForm(): JSX.Element {
  const stream = useRealtime((s) => s.stream)
  const setStreamKey = useRealtime((s) => s.setStreamKey)
  const clearStreamKey = useRealtime((s) => s.clearStreamKey)
  const [editing, setEditing] = useState(false)
  const [keyId, setKeyId] = useState('')
  const [secret, setSecret] = useState('')
  const [feed, setFeed] = useState<RealtimeStreamFeed>('iex')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const configured = Boolean(stream?.configured)
  useEffect(() => {
    setEditing(!configured)
    if (stream?.feed) setFeed(stream.feed)
  }, [configured, stream?.feed])
  const save = async (): Promise<void> => {
    if (!keyId.trim() || !secret.trim()) return
    setBusy(true)
    setErr(null)
    try {
      await setStreamKey({ keyId: keyId.trim(), secret: secret.trim(), feed })
      setKeyId('')
      setSecret('')
      setEditing(false)
    } catch (e) {
      setErr(ipcError(e))
    } finally {
      setBusy(false)
    }
  }
  const state = stream?.state ?? 'off'
  const line = `${REALTIME_STREAM_FEED_LABEL[stream?.feed ?? 'iex']} · ${state === 'live' && stream ? `${stream.symbols.length ? stream.symbols.join(' ') : 'no symbols'} · ${stream.trades.toLocaleString('en-US')} prints` : `${STREAM_STATE_LABEL[state] ?? state}${stream?.detail ? ` · ${stream.detail}` : ''}`}`
  return (
    <div>
      {editing ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <input className="input mono text-xs h-8" autoComplete="off" aria-label="Alpaca key id" placeholder="Key ID" value={keyId} onChange={(e) => setKeyId(e.target.value)} />
            <input
              className="input mono text-xs h-8"
              type="password"
              autoComplete="off"
              aria-label="Alpaca secret"
              placeholder="Secret"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void save()
              }}
            />
          </div>
          <div className="flex items-center gap-2">
            <select className="select text-xs h-8 flex-1 min-w-0" aria-label="Feed" value={feed} onChange={(e) => setFeed(e.target.value as RealtimeStreamFeed)}>
              {(Object.keys(REALTIME_STREAM_FEED_LABEL) as RealtimeStreamFeed[]).map((f) => (
                <option key={f} value={f}>
                  {REALTIME_STREAM_FEED_LABEL[f]}
                </option>
              ))}
            </select>
            <button className="btn btn-primary btn-sm" disabled={busy || !keyId.trim() || !secret.trim()} onClick={() => void save()}>
              Save
            </button>
            {configured && (
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
                Cancel
              </button>
            )}
          </div>
          <p className="hint">IEX is free and real time. The Test feed prints a fake symbol around the clock, for trying the app while the market is closed.</p>
        </div>
      ) : (
        <>
          <StatusLine tone={legTone(state)}>{line}</StatusLine>
          <div className="flex items-center gap-1 mt-2 -ml-2.5">
            <button className="btn btn-ghost btn-sm" onClick={() => setEditing(true)}>
              Replace
            </button>
            <button className="btn btn-ghost-danger btn-sm" onClick={() => void clearStreamKey()}>
              Remove
            </button>
          </div>
        </>
      )}
      {err && <p className="text-xs text-down mt-2 leading-snug">{err}</p>}
    </div>
  )
}

function CryptoStatus(): JSX.Element {
  const leg = useRealtime((s) => s.stream?.crypto) ?? REALTIME_STREAM_LEG_OFF
  const line = leg.state === 'live' ? `Live · ${leg.symbols.join(' ')} · ${leg.trades.toLocaleString('en-US')} prints` : `${STREAM_STATE_LABEL[leg.state] ?? leg.state} · ${leg.detail ?? 'opens when a crypto ticker runs'}`
  return <StatusLine tone={legTone(leg.state)}>{line}</StatusLine>
}

/** A service's state in a sentence, led by its dot. Wraps rather than truncates: it is the thing being read. */
function StatusLine({ tone, warn, children }: { tone: DotTone; warn?: boolean; children: string }): JSX.Element {
  return (
    <div className="flex items-start gap-2 min-w-0">
      <StatusDot tone={tone} className="mt-[7px]" />
      <span className={cn('text-sm leading-relaxed min-w-0 break-words', warn ? 'text-warn' : 'text-text-2')}>{children}</span>
    </div>
  )
}

/* ───────────────────────────── Settings ───────────────────────────── */

function Service({ title, blurb, link, children }: { title: string; blurb: string; link?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section className="card p-4">
      <div className="flex items-baseline gap-2">
        <h3 className="text-md font-semibold tracking-[-0.01em]">{title}</h3>
        <span className="flex-1" />
        {link}
      </div>
      <p className="hint mt-0.5 mb-3.5">{blurb}</p>
      {children}
    </section>
  )
}

export function SettingsSheet({ onClose }: { onClose: () => void }): JSX.Element {
  return (
    <Sheet title="Settings" onClose={onClose} width={540}>
      <div className="space-y-3">
        <Service title="TypeSafe" blurb="Jev, the model behind every call. Pay as you go: a few cents an hour per ticker." link={<ExtLink href={TYPESAFE_KEYS_URL}>Get a key</ExtLink>}>
          <TypeSafeKeyForm />
        </Service>
        <Service title="Alpaca" blurb="Live US stock prices from your own market-data key. The free plan is enough." link={<ExtLink href={ALPACA_URL}>Get a free key</ExtLink>}>
          <AlpacaKeyForm />
        </Service>
        <Service title="Coinbase" blurb="Crypto prices from Coinbase's public feed. No key needed.">
          <CryptoStatus />
        </Service>
      </div>
      <p className="hint mt-4">
        Keys are stored encrypted on this computer and sent only to the service they belong to.{' '}
        <button type="button" className="link" onClick={() => void window.tb.openExternal(TYPESAFE_DOCS_URL)}>
          TypeSafe docs
        </button>
      </p>
    </Sheet>
  )
}

/* ───────────────────────────── the status bar ───────────────────────────── */

export function StatusBar({ onSettings }: { onSettings: () => void }): JSX.Element {
  const key = useRealtime((s) => s.key)
  const stream = useRealtime((s) => s.stream)
  const agents = useRealtime((s) => s.agents)
  const fleet = useMemo(() => realtimeUsage(sumRealtimeUsage(Object.values(agents).map((a) => a.state))), [agents])
  const crypto = stream?.crypto ?? REALTIME_STREAM_LEG_OFF
  const stocksText = !stream?.configured ? 'no key' : stream.state === 'live' ? `${FEED_SHORT[stream.feed]} · ${stream.trades.toLocaleString('en-US')} prints` : `${FEED_SHORT[stream.feed]} · ${STREAM_STATE_LABEL[stream.state].toLowerCase()}`
  const cryptoText = crypto.state === 'live' ? `${crypto.trades.toLocaleString('en-US')} prints` : STREAM_STATE_LABEL[crypto.state].toLowerCase()
  const model = key?.models?.[0] ?? null
  const modelTone: DotTone = !key?.hasKey || key.error ? 'warn' : 'live'
  const modelText = !key?.hasKey ? 'no key' : key.error ? 'key failed' : (model ?? 'key stored')
  return (
    <footer className="statusbar">
      <button type="button" className="statusbar-item" onClick={onSettings} title={stream?.detail ?? (stream?.configured ? 'US stocks from your Alpaca key' : 'Add an Alpaca key in Settings to stream US stocks')}>
        <StatusDot tone={stream?.configured ? legTone(stream.state) : 'off'} />
        <span className="text-text-2">Stocks</span>
        <span className="nums truncate">{stocksText}</span>
      </button>
      <button type="button" className="statusbar-item" onClick={onSettings} title={crypto.detail ?? "Crypto from Coinbase's public feed, no key"}>
        <StatusDot tone={legTone(crypto.state)} />
        <span className="text-text-2">Crypto</span>
        <span className="nums truncate">{cryptoText}</span>
      </button>
      <button type="button" className="statusbar-item" onClick={onSettings} title={key?.error ? `The last key test failed: ${key.error}` : key?.hasKey ? 'The model the stored TypeSafe key can use' : 'Add a TypeSafe key in Settings: without it no new decisions are made'}>
        <StatusDot tone={modelTone} />
        <span className="text-text-2">Model</span>
        <span className={cn('truncate', modelTone === 'warn' && 'text-warn')}>{modelText}</span>
      </button>
      <span className="flex-1" />
      {fleet.total.calls > 0 && (
        <span
          className="statusbar-item nums"
          title={`TypeSafe spend across every ticker. Today: ${fleet.today.calls} calls, ${fleet.today.input.toLocaleString('en-US')} input tokens${fleet.today.skips ? `, ${fleet.today.skips} checks answered without a call` : ''}. All time: ${fleet.total.calls} calls, ${fleet.total.input.toLocaleString('en-US')} input tokens. Input tokens × $${REALTIME_JEV_USD_PER_MTOK_INPUT} per million; output tokens are free.`}
        >
          Spend {usd(fleet.today.usd)} today · {usd(fleet.total.usd)} total
        </span>
      )}
      <button type="button" className="statusbar-item" onClick={onSettings}>
        <Settings size={12} />
        Settings
      </button>
    </footer>
  )
}

/* ───────────────────────────── first run ───────────────────────────── */

function Step({ n, done, title, note, link, children }: { n: number; done?: boolean; title: string; note?: string; link?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <li className="card p-4 flex items-start gap-3.5">
      <span className={cn('mt-px h-5 w-5 shrink-0 rounded-full grid place-items-center text-2xs font-semibold nums', done ? 'bg-up text-white' : 'text-muted shadow-[inset_0_0_0_1px_var(--color-hairline-strong)]')}>
        {done ? <Check size={12} strokeWidth={2.5} /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 min-h-5">
          <h3 className="text-md font-semibold tracking-[-0.01em]">{title}</h3>
          {note && <span className="text-xs text-text-3">{note}</span>}
          <span className="flex-1" />
          {link}
        </div>
        <div className="mt-3">{children}</div>
      </div>
    </li>
  )
}

/** What the window shows until something is watched: the keys, then the first ticker. */
export function Welcome({ onAdd }: { onAdd: () => void }): JSX.Element {
  const key = useRealtime((s) => s.key)
  const stream = useRealtime((s) => s.stream)
  return (
    <div className="flex-1 min-w-0 min-h-0 overflow-y-auto">
      <div className="max-w-[580px] mx-auto px-6 pt-[8vh] pb-12 fade-in">
        <BrandMark size={32} />
        <h1 className="text-[24px] font-semibold tracking-[-0.025em] mt-5">Set up Jev Realtime</h1>
        <p className="text-base text-muted mt-1.5 leading-relaxed max-w-[56ch] text-pretty">Paper-trading agents that read a live market and decide every second. Your stops and targets run in code, and nothing here touches real money.</p>
        <ol className="mt-7 space-y-2.5">
          <Step n={1} done={Boolean(key?.hasKey)} title="TypeSafe key" note="Required" link={<ExtLink href={TYPESAFE_KEYS_URL}>Get a key</ExtLink>}>
            <TypeSafeKeyForm />
          </Step>
          <Step n={2} done={Boolean(stream?.configured)} title="Alpaca key" note="Optional, for US stocks" link={<ExtLink href={ALPACA_URL}>Get a free key</ExtLink>}>
            <AlpacaKeyForm />
            {!stream?.configured && <p className="hint mt-2">Crypto needs no key: prices come from Coinbase&apos;s public feed.</p>}
          </Step>
          <Step n={3} title="Pick something to watch">
            <p className="hint mb-3">A stock or a coin, some paper money, and how often to check.</p>
            <button className="btn btn-primary btn-sm" onClick={onAdd}>
              <Plus size={14} /> Add ticker
            </button>
          </Step>
        </ol>
      </div>
    </div>
  )
}
