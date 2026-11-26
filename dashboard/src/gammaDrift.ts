/**
 * Net gamma drift: intraday traded gamma accumulated against the standing
 * book, and the wall verdicts built on it.
 *
 * The API owns the math. This module only decides what the screen may say.
 * A missing value stays an em dash with a reason, never a zero. The verdict
 * is a heuristic: volume cannot tell opening trades from closing trades.
 *
 * Units: USD millions of dollar-gamma per 1% spot move. Call gamma is shown
 * positive and put gamma negative (a display convention, not a claim about
 * dealer inventory).
 */
import { DASH, optSignedGex } from '@/format'
import { cleanSymbol, normalizeMaxDte } from '@/gammaResistance'

export type WallState = 'hold' | 'fail' | 'undecided' | 'broken' | 'unmeasured'
export type WallLean = 'hold' | 'break'

export interface DriftPoint {
  t: string // ISO UTC timestamp of the sample
  spot: number
  book_net_m: number | null // OI-based net gamma repriced at this sample's spot
  call_flow_m: number // call gamma traded in this interval (>= 0)
  put_flow_m: number // put gamma traded in this interval (<= 0)
  cum_net_m: number // cumulative (call + put) flow since session start  <-- THE NET GAMMA DRIFT LINE
  call_wall_cum_m: number | null // cumulative net flow inside the call-wall zone
  put_wall_cum_m: number | null // cumulative net flow inside the put-wall zone
  opening: boolean // true only for the first sample (lump since open)
}

export interface WallDrift {
  side: 'call' | 'put'
  level: number // wall strike
  zone_lo: number // strikes inside [zone_lo, zone_hi] count as "at the wall"
  zone_hi: number
  oi_gamma_m: number // standing OI abs dollar-gamma inside the zone (normalizer)
  engaged: boolean // spot is within engage_pct of the wall
  distance_pct: number // (level - spot) / spot
  window_call_m: number // call gamma traded in zone over the last window_minutes (>= 0)
  window_put_m: number // put gamma traded in zone over the window (<= 0)
  window_net_m: number // window_call_m + window_put_m
  build_share: number | null // window_net_m / oi_gamma_m
  activity_share: number | null // (window_call_m - window_put_m) / oi_gamma_m
  state: WallState
  lean: WallLean | null // only when state === 'undecided' (neither side building)
  lean_reason: string | null
  net_gamma_at_wall_m: number | null // standing book net gamma repriced with spot AT the wall
  sentence: string // plain-English one-liner, server-written
}

export interface GammaDriftPayload {
  symbol: string
  max_dte: number
  session_date: string | null // exchange-local date, YYYY-MM-DD
  source: string // e.g. 'lse_live' | 'yfinance_delayed' | 'cached_chain'
  delayed: boolean
  asof: string | null
  spot: number | null
  measurable: boolean
  reason: string | null // code when not measurable
  zero_gamma: number | null
  walls: { call: WallDrift | null; put: WallDrift | null }
  series: DriftPoint[] // chronological, may be length 0 or 1
  strike_flow: { strike: number; call_m: number; put_m: number }[] // session cumulative per strike, put_m <= 0
  window_minutes: number
  thresholds: { engage_pct: number; build_share: number; activity_share: number }
  warnings: string[]
  method: string // short method note, server-written
}

export type DriftTone = 'call' | 'put' | 'flip' | 'dim'

export interface DriftHeadline {
  value: string | null
  tone: DriftTone
  sub: string
}

export function gammaDriftPath(symbol: string, maxDte: number): string {
  const sym = cleanSymbol(symbol, '')
  const dte = normalizeMaxDte(maxDte)
  return `/api/gamma/drift?symbol=${encodeURIComponent(sym)}&max_dte=${dte}`
}

export function wallStateLabel(state: WallState): string {
  switch (state) {
    case 'hold':
      return 'Holding'
    case 'fail':
      return 'Failing'
    case 'undecided':
      return 'Undecided'
    case 'broken':
      return 'Broken'
    case 'unmeasured':
      return 'Unmeasured'
    default: {
      const unreachable: never = state
      return unreachable
    }
  }
}

export function wallStateTone(state: WallState): DriftTone {
  switch (state) {
    case 'hold':
      return 'call'
    case 'fail':
      return 'put'
    case 'undecided':
      return 'flip'
    case 'broken':
    case 'unmeasured':
      return 'dim'
    default: {
      const unreachable: never = state
      return unreachable
    }
  }
}

export function leanLabel(lean: WallLean | null): string {
  if (lean == null) return DASH
  switch (lean) {
    case 'hold':
      return 'Leans hold'
    case 'break':
      return 'Leans break'
    default: {
      const unreachable: never = lean
      return unreachable
    }
  }
}

export function driftReasonCopy(code: string | null | undefined): string {
  switch (code) {
    case 'spot_missing':
      return 'The chain has no underlying price.'
    case 'chain_unavailable':
      return 'No live chain is available.'
    case 'no_walls':
      return 'No call or put wall could be located.'
    case 'unmeasured':
      return 'The chain cannot be measured.'
    case 'open_interest_unavailable':
      return 'Open interest is missing, so gamma is withheld.'
    default:
      return 'This read is withheld.'
  }
}

export function driftHeadline(payload: GammaDriftPayload): DriftHeadline {
  const series = payload.series
  const last = series.length ? series[series.length - 1] : null
  if (!last || !Number.isFinite(last.cum_net_m)) {
    return {
      value: null,
      tone: 'dim',
      sub: payload.reason ? driftReasonCopy(payload.reason) : 'Waiting for the first live sample.',
    }
  }
  const v = last.cum_net_m
  const tone: DriftTone = v > 0 ? 'call' : v < 0 ? 'put' : 'dim'
  const n = series.length
  return {
    value: optSignedGex(v),
    tone,
    sub: `Cumulative since session start · ${n} ${n === 1 ? 'sample' : 'samples'}`,
  }
}
