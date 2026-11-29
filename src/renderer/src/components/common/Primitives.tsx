// free signals: https://194-242-56-10.sslip.io/m/gh
import type { JSX, ReactNode } from 'react'
import { cn } from '@renderer/lib/format'

/**
 * The app's mark: a tile with the tape running through it, ending in the
 * live dot the chart draws on the newest price. Drawn from theme tokens, so
 * it inverts with the scheme instead of needing two assets.
 */
export function BrandMark({ size = 20, className }: { size?: number; className?: string }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden className={cn('shrink-0', className)}>
      <rect width="20" height="20" rx="5.5" fill="var(--color-text)" />
      <path d="M4.5 13 L8 9.5 L10.75 12 L14.75 7" fill="none" stroke="var(--color-bg)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="14.75" cy="7" r="1.9" fill="var(--color-up)" />
    </svg>
  )
}

/** What a status dot says: running or live, working on it, needs a look, or nothing to report. */
export type DotTone = 'live' | 'busy' | 'warn' | 'off'

const DOT: Record<DotTone, string> = {
  live: 'var(--color-up)',
  busy: 'var(--color-accent)',
  warn: 'var(--color-warn)',
  off: 'color-mix(in oklab, var(--color-muted) 55%, transparent)'
}

export function StatusDot({ tone, className }: { tone: DotTone; className?: string }): JSX.Element {
  return <span aria-hidden className={cn('dot', className)} style={{ background: DOT[tone] }} />
}

export function SectionHead({ title, hint, right, className }: { title: string; hint?: ReactNode; right?: ReactNode; className?: string }): JSX.Element {
  return (
    <div className={cn('flex items-start gap-3 mb-2.5', className)}>
      <div className="min-w-0 flex-1">
        <h4 className="text-base font-semibold tracking-[-0.01em]">{title}</h4>
        {hint !== undefined && <p className="hint mt-0.5">{hint}</p>}
      </div>
      {right && <div className="shrink-0">{right}</div>}
    </div>
  )
}
