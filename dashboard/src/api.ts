/**
 * Typed client for edge/tools/api_server.py.
 *
 * Every call funnels through `req()` so a dead backend surfaces as a typed
 * error rather than an unhandled rejection. In a trading surface a silently
 * stale panel is worse than a visibly broken one, so callers are expected to
 * render the error, not swallow it.
 */

const BASE = String(import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')
const configuredTimeoutMs = Number(import.meta.env.VITE_API_TIMEOUT_MS ?? 30_000)
const REQUEST_TIMEOUT_MS =
  Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0 ? configuredTimeoutMs : 30_000
import type { RegimeBreadthPayload, MarketRegimePayload } from './regimeContracts'
import { gammaResistancePath, type GammaResistancePayload } from './gammaResistance'
import { liveOptionsPath, type LiveOptionsPayload } from './liveOptions'
import { gammaDriftPath, type GammaDriftPayload } from './gammaDrift'

export type {
  MarketRegimePayload,
  PrimaryRegimeType,
  CalibratedConfidence,
  TrendContext,
  VolatilityContext,
  StructureContext,
  FlowContext,
  TransitionRisk,
  ModelAgreement,
  DynamicExplanation,
  RegimeStructuralLevels,
  RegimeQuality,
} from './regimeContracts'
import type {
  ExecutionGatePayload,
  MicrostructureRegimeSnapshot,
  StateEstimationPayload,
  AnchoredVwapPayload,
  SystematicSignalsPayload,
  BacktestTearsheet,
} from './microstructureContracts'
import type { PriceDrawTelemetryPayload } from './priceDrawContracts'

export type {
  PriceDrawTelemetryPayload,
  PriceDrawLevel,
  PriceDrawLevelType,
  MarketRegimeType,
  DominantDirectionType,
} from './priceDrawContracts'
import type {
  VpaAnalysisResult,
  VpaAnalyzeRequest,
  VpaSampleMeta,
  VpaCodexPayload,
  VpaHealthPayload,
} from './vpaContracts'
import type { AmtAnalysisResult, AmtHealthPayload, AmtPlaybookPayload } from './amtContracts'
import type {
  LiquidityAnalysisResult,
  LiquidityAnchors,
  LiquidityThresholdsPayload,
} from './liquidityContracts'

export type {
  VpaKeyCandle,
  VpaStoppingTopping,
  VpaTestCandles,
  VpaSupportResistance,
  VpaForensicBreakdown,
  VpaPrimaryScenario,
  VpaAlternativeScenario,
  VpaTradeExecutionGuide,
  VpaAnalysisResult,
  VpaAnalyzeRequest,
  VpaSampleMeta,
  VpaCodexPayload,
  VpaBarsMeta,
  VpaLevel,
  VpaLevelKind,
  VpaVapBin,
  VpaVolumeAtPrice,
  VpaEvidenceItem,
  VpaEvidenceDirection,
  VpaProbabilityBasis,
  VpaVisionStatus,
  VpaEngineMode,
  VpaTimeframeOption,
  VpaHealthPayload,
  VpaDynamicTrend,
  VpaCongestionPattern,
  VpaConfidenceBasis,
  VpaThresholdsStatus,
  VpaBar,
} from './vpaContracts'

export type {
  VpaRead,
  VpaStance,
  VpaTone,
  VpaSignalRead,
  VpaStructureRead,
  VpaTradePlanRead,
  VpaRiskLadder,
  VpaRiskRung,
  VpaRiskRole,
} from './vpaRead'
export { readVpa, buildRiskLadder } from './vpaRead'

export type {
  AmtBarsMeta,
  AmtAnalyzeFailure,
  AmtProfileBin,
  AmtCompositeProfile,
  AmtContextProfile,
  AmtBalanceWindow,
  AmtSession,
  AmtRegimeComponents,
  AmtRegimeWeights,
  AmtRegimeRaw,
  AmtRegime,
  AmtZone,
  AmtLocation,
  AmtActivity,
  AmtRotationStats,
  AmtEvidenceItem,
  AmtEvidenceDirection,
  AmtDirectionalLean,
  AmtTradePlan,
  AmtPlaybookRule,
  AmtBar,
  AmtAnalyzeSuccess,
  AmtAnalysisResult,
  AmtTimeframeOption,
  AmtHealthPayload,
  AmtPlaybookPayload,
} from './amtContracts'

type AuthTokenProvider = () => Promise<string | null>
let authTokenProvider: AuthTokenProvider | null = null

/** Clerk is initialized in App.vue, after this module is evaluated. Keeping
 * the token callback injectable avoids importing a Vue composable into the
 * transport layer and works for both same-origin and split-domain GCP setups. */
export function configureApiAuth(provider: AuthTokenProvider): void {
  authTokenProvider = provider
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly endpoint: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

const inFlightGetRequests = new Map<string, Promise<unknown>>()
const memoryCache = new Map<string, { ts: number; data: unknown }>()

export function clearApiCache(pathPrefix?: string): void {
  if (!pathPrefix) {
    memoryCache.clear()
    return
  }
  for (const key of memoryCache.keys()) {
    if (key.startsWith(pathPrefix)) {
      memoryCache.delete(key)
    }
  }
}

async function executeReq<T>(
  path: string,
  init?: RequestInit,
  opts?: { timeoutMs?: number },
): Promise<T> {
  let res: Response
  const controller = new AbortController()
  const forwardAbort = () => controller.abort(init?.signal?.reason)
  if (init?.signal?.aborted) forwardAbort()
  else init?.signal?.addEventListener('abort', forwardAbort, { once: true })
  const timeoutMs =
    opts?.timeoutMs != null && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : REQUEST_TIMEOUT_MS
  const timeout = setTimeout(
    () => controller.abort(new DOMException('Request timed out', 'TimeoutError')),
    timeoutMs,
  )
  try {
    const headers = new Headers(init?.headers)
    headers.set('Accept', 'application/json')
    const token = authTokenProvider ? await authTokenProvider() : null
    if (token) headers.set('Authorization', `Bearer ${token}`)
    res = await fetch(`${BASE}${path}`, {
      ...init,
      credentials: 'include',
      headers,
      signal: controller.signal,
    })
  } catch {
    const timedOut = controller.signal.aborted && !init?.signal?.aborted
    throw new ApiError(
      timedOut
        ? `API request timed out after ${Math.round(timeoutMs / 1000)}s: ${path}`
        : `backend unreachable — is api_server.py running on :8787?`,
      0,
      path,
    )
  } finally {
    clearTimeout(timeout)
    init?.signal?.removeEventListener('abort', forwardAbort)
  }
  if (!res.ok) {
    let detail = res.statusText
    try {
      const body = (await res.json()) as { error?: string }
      if (body?.error) detail = body.error
    } catch {
      /* non-JSON error body; keep statusText */
    }
    // Vite's proxy returns a bare 500 "Internal Server Error" when nothing is
    // listening on :8787. Surface a more actionable message on a trading desk.
    if (
      (res.status === 500 || res.status === 502 || res.status === 504) &&
      (!detail || detail === 'Internal Server Error' || detail === 'Bad Gateway')
    ) {
      detail = `API ${res.status} on ${path} — is edge/tools/api_server.py running on :8787?`
    }
    if (res.status === 401) {
      detail = detail || 'Your Clerk session is missing or expired. Sign in again.'
    }
    throw new ApiError(detail, res.status, path)
  }
  return (await res.json()) as T
}

async function req<T>(path: string, init?: RequestInit, opts?: { timeoutMs?: number }): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase()
  // Coalesce in-flight concurrent identical GET requests
  if (method === 'GET' && !init?.signal && !init?.body) {
    const existing = inFlightGetRequests.get(path)
    if (existing) {
      return existing as Promise<T>
    }
    const promise = executeReq<T>(path, init, opts).finally(() => {
      inFlightGetRequests.delete(path)
    })
    inFlightGetRequests.set(path, promise)
    return promise
  }
  return executeReq<T>(path, init, opts)
}

/**
 * Upper bound on distinct cached paths.
 *
 * The TTL is only checked on read, so an expired entry is never reclaimed --
 * it just stops being served. Without a cap, an operator who leaves the desk
 * open and pages through symbols accumulates one payload per distinct path
 * (financials, ownership, government, insiders, ... x every symbol viewed)
 * for the lifetime of the tab. `clearApiCache` is the only other eviction
 * path and nothing outside tests calls it.
 */
const MAX_CACHE_ENTRIES = 200

async function cachedReq<T>(
  path: string,
  ttlMs = 15_000,
  init?: RequestInit,
  opts?: { timeoutMs?: number },
): Promise<T> {
  const now = Date.now()
  const hit = memoryCache.get(path)
  if (hit && now - hit.ts < ttlMs) {
    return Promise.resolve(hit.data as T)
  }
  const result = await req<T>(path, init, opts)
  // Re-insert last so Map iteration order stays oldest-write-first, which is
  // what makes the eviction below drop the least recently written entry.
  memoryCache.delete(path)
  memoryCache.set(path, { ts: now, data: result })
  while (memoryCache.size > MAX_CACHE_ENTRIES) {
    const oldest = memoryCache.keys().next()
    if (oldest.done) break
    memoryCache.delete(oldest.value)
  }
  return result
}

/* ------------------------------------------------------------------ types */

export type Verdict = 'GO' | 'NO-GO' | 'UNKNOWN' | string

export interface VolReadout {
  VIX: number
  term_slope: number
  tail_risk: number
  date: string
}

export interface DirectionalSignal {
  symbol: string
  [k: string]: unknown
}

export interface PeadCandidate {
  symbol: string
  [k: string]: unknown
}

export interface LeaderboardRow {
  [k: string]: unknown
}

export type ScanDepth = 'quick' | 'deep'

export interface ScanSummary {
  depth: ScanDepth
  elapsed_seconds: number
  pead_universe_symbols: number
  pead_attempted_symbols: number
  pead_evaluated_symbols: number
  pead_qualified_symbols: number
  pead_unavailable_symbols: number
  pead_failed_symbols: number
  pead_confidence_kind: 'ordinal_score' | string
  pead_gate_verdict: Verdict
  directional_model_universe_symbols: number
  directional_attempted_symbols: number
  directional_scored_symbols: number
  directional_failed_symbols: number
  directional_warning_count: number
  signal_overlap_symbols?: number
  signal_agreement_symbols?: number
  signal_conflict_symbols?: number
  activity_market_universe_symbols: number
  activity_local_scanned_symbols: number
  activity_local_flagged_symbols: number
  activity_live_requested_symbols: number
  activity_live_completed_symbols: number
  activity_live_with_prints_symbols: number
  qlib_score_kind?: string
  qlib_source?: string
  qlib_attempted_symbols?: number
  qlib_scored_symbols?: number
  qlib_failed_symbols?: number
  qlib_priority_routed_symbols?: number
  qlib_asof?: string | null
  qlib_quality?: string
}

export type ScanJobState = 'queued' | 'running' | 'completed' | 'failed'

export interface ScanJobResult {
  status: 'ok'
  message: string
  asof?: string
  data: StatusPayload
}

export interface ScanJob {
  id: string
  depth: ScanDepth
  state: ScanJobState
  stage: string
  progress: number
  message: string
  started_at: string | null
  updated_at: string | null
  elapsed_seconds: number
  error: string | null
  result?: ScanJobResult
}

export interface ScanJobPayload {
  status: ScanJobState | 'idle' | 'missing'
  message: string
  job: ScanJob | null
}

export interface ActivityFlagRow {
  symbol: string
  activity_score: number
  score_kind: 'ordinal_activity'
  activity_rank: number
  flags: string[]
  context_side: 'long' | 'short' | 'mixed' | 'neutral' | string
  pead_side?: 'long' | 'short' | null
  pead_horizon?: 'session_open' | string | null
  directional_side?: 'long' | 'short' | null
  directional_horizon?: string | null
  signal_alignment?: 'agree' | 'conflict' | 'pead_only' | 'directional_only' | 'none' | string
  /** Descriptive activity lean for the desk (bullish/bearish/mixed/neutral). */
  activity_lean?: 'bullish' | 'bearish' | 'mixed' | 'neutral' | string
  activity_lean_source?: string
  activity_lean_label?: string
  calibrated_probability: number | null
  live: boolean
  live_asof: string | null
  premium: number | null
  print_count: number
  call_print_count: number
  put_print_count: number
  contract_count?: number
  call_premium?: number | null
  put_premium?: number | null
  call_put_imbalance?: number | null
  put_flow_pct?: number | null
  otm_premium?: number | null
  otm_flow_pct?: number | null
  average_otm_pct?: number | null
  sweep_count?: number
  sweep_contracts?: number
  sweep_premium?: number
  sweep_otm_contracts?: number
  sweep_otm_premium?: number
  unusual_contracts?: number
  average_price?: number | null
  /** Latest underlying price carried from the provider tape when observed. */
  spot?: number | null
  flow_focus?: Partial<
    Record<
      'call' | 'put',
      {
        right: 'call' | 'put'
        occ_symbol?: string | null
        strike: number | null
        expiry: string | null
        dte?: number | null
        underlying_price?: number | null
        otm_pct?: number | null
        price: number | null
        price_estimated?: boolean
        premium: number | null
        contracts: number | null
        timestamp: string | null
        contract_multiplier?: number | null
      }
    >
  >
  flow_focus_rejections?: Partial<Record<'call' | 'put', string[]>>
  average_dte?: number | null
  signed_print_count?: number
  ret_1d: number | null
  volume_vs_20d_median: number | null
  price_impulse: 'up' | 'down' | 'flat' | string
  sources: string[]
  decision_authorized: false
  note: string
  qlib_score?: number | null
  qlib_rank?: number | null
  qlib_score_kind?: string
  qlib_source?: string
  qlib_asof?: string | null
}

export interface ActivityScan {
  schema_version: string
  asof: string
  depth: ScanDepth
  rows: ActivityFlagRow[]
  qlib_scan?: {
    quality?: string
    score_kind?: string
    source?: string
    asof?: string | null
    coverage?: Record<string, number>
    warnings?: string[]
    decision_authorized?: boolean
    top_rows?: Array<Record<string, unknown>>
  }
  coverage: {
    market_universe: number
    local_requested: number
    local_scanned: number
    local_failed: number
    local_flagged: number
    local_asof: string | null
    live_requested: number
    live_completed: number
    live_with_activity: number
    qlib_attempted?: number
    qlib_scored?: number
    qlib_failed?: number
    qlib_priority_routed?: number
  }
  warnings: string[]
  decision_authorized: false
  score_kind: 'ordinal_activity'
  qlib_score_kind?: string
  caveats: string[]
}

/** Market-wide unusual options flow board (`/api/unusual-flow`). */
export interface UnusualFlowRow extends Omit<ActivityFlagRow, 'score_kind'> {
  score_kind: 'ordinal_unusual_flow' | string
  unusual_score?: number
  local_activity_score?: number | null
  call_put_imbalance?: number | null
  flagged_contracts?: number | null
  momentum_contracts?: number | null
  moonshot_contracts?: number | null
  top_position_contracts?: number | null
  average_heat?: number | null
}

export type TopTickerCategory =
  | 'unusual_otm'
  | 'unusual_volume'
  | 'unusual_premium'
  | 'sweeps'
  | 'momentum'
  | 'call_premium'
  | 'put_premium'

export interface TopTickerRow {
  symbol: string
  score: number
  bullish_share: number | null
  bearish_share: number | null
  call_share?: number | null
  put_share?: number | null
  share_basis?: string
  print_count?: number
}

export interface OptionsTopTickers {
  categories: Partial<Record<TopTickerCategory, TopTickerRow[]>>
  category_labels?: Partial<Record<TopTickerCategory, string>>
  tickers?: Array<{
    symbol: string
    bullish_share: number | null
    bearish_share: number | null
    share_basis?: string
    print_count?: number
  }>
}

export interface UnusualFlowPayload {
  schema_version: string
  asof: string | null
  generated_at?: string
  rows: UnusualFlowRow[]
  tape?: MarketFlowPrint[]
  top_tickers?: OptionsTopTickers
  presets?: Record<string, { label?: string; print_count?: number }>
  summary?: UnusualFlowSummary
  feed_status?: 'live' | 'no_prints' | 'unavailable' | string
  feed_reason?: string | null
  coverage: {
    market_universe: number
    local_scanned: number
    local_flagged: number
    live_requested: number
    live_completed: number
    live_with_activity: number
    unusual_shown: number
    provider_requests?: number
    provider_requests_completed?: number
    provider_prints?: number
    observed_symbols?: number
    /** 'iso' live window, or 'vault' when the adapter fell back off a blocked /iso. */
    provider_route?: string
  }
  warnings: string[]
  notes?: string[]
  min_premium: number
  decision_authorized: false
  score_kind: 'ordinal_unusual_flow' | string
  source_snapshot?: 'market_flow' | string
  cache?: {
    hit?: boolean
    source?: string
    age_seconds?: number
    ttl_seconds?: number
    refresh_hint?: string
  }
  caveats: string[]
}

export interface UnusualFlowSummary {
  total_premium: number
  call_premium: number
  put_premium: number
  unclassified_premium: number
  put_flow_pct: number | null
  call_flow_pct: number | null
  total_contracts: number
  unusual_contracts: number | null
  sweep_contracts: number
  sweep_premium: number
  tape_print_count: number
  visible_tape_print_count?: number
  signed_print_count: number
  signed_print_pct: number | null
  tape_detail_available: boolean
  premium_basis: 'provider_contract_tape' | 'provider_symbol_aggregate' | string
  scope?: string
  qualified_symbol_count?: number
  visible_symbol_count?: number
}

export interface MarketFlowPrint extends OptionsTapeRow {
  symbol: string | null
  dte?: number | null
  otm_pct?: number | null
  open_interest?: number | null
  implied_volatility?: number | null
}

/** Genetic algorithm evolution lab (`/api/ga`). Research-only. */
export interface GaRunSummary {
  run_id: string
  created_at?: string | null
  n_generations?: number | null
  population_size?: number | null
  best_fitness?: number | null
  alive_final?: number | null
  n_elites?: number | null
  confirmation_passes?: number | null
  confirmation_total?: number | null
  n_symbols?: number | null
  decision_authorized?: boolean
  path?: string
}

export interface GaGenes {
  signal_family: string
  lookback: number
  entry_z: number
  exit_z: number
  horizon_days: number
  top_k: number
  long_short: string
  vol_window: number
  dollar_volume_min_rank: number
}

export interface GaGenome {
  id: string
  generation: number
  genes: GaGenes
  parent_ids?: string[]
  fitness?: number | null
  metrics?: Record<string, number | string | null>
  alive?: boolean
  death_reason?: string | null
}

export interface GaHistoryPoint {
  generation: number
  best_fitness: number
  mean_fitness: number
  median_fitness: number
  alive_count: number
  best_genome_id: string
  best_genes: GaGenes
}

export interface GaConfirmationRow {
  id: string
  fitness_in_sample?: number | null
  fitness_confirmation?: number | null
  alive_confirmation?: boolean
  death_reason?: string | null
  genes?: GaGenes
  metrics_in_sample?: Record<string, number | string | null>
  metrics_confirmation?: Record<string, number | string | null>
  passes_confirmation?: boolean
}

export interface GaRunDetail {
  schema_version?: string
  run_id: string
  created_at?: string
  decision_authorized?: boolean
  protocol?: Record<string, unknown>
  config?: Record<string, unknown>
  fitness_config?: Record<string, unknown>
  symbols?: string[]
  history?: GaHistoryPoint[]
  elites?: GaGenome[]
  confirmation?: GaConfirmationRow[]
  notes?: string[]
}

export interface GaPayload {
  schema_version: string
  runs_dir: string
  latest_run_id: string | null
  selected_run_id: string | null
  runs: GaRunSummary[]
  detail: GaRunDetail | null
  error: string | null
  decision_authorized: false
  notes: string[]
}

export interface StatusPayload {
  asof: string
  broad_universe_count: number
  market_universe_count: number
  searchable_symbol_count: number
  scan_summary: ScanSummary
  pead_candidates: PeadCandidate[]
  directional_signals: DirectionalSignal[]
  signal_reconciliation?: {
    schema_version: string
    counts: {
      pead_flags: number
      directional_forecasts: number
      overlap: number
      agreements: number
      conflicts: number
      pead_only: number
      directional_only: number
    }
    rows: Array<{
      symbol: string
      relation: 'agree' | 'conflict' | string
      pead_side: string
      pead_strength: number | null
      directional_side: string
      directional_probability: number | null
      directional_state: string | null
      directional_horizon: string | null
    }>
    decision_rule: string
    semantics: { pead: string; directional: string }
  }
  activity_scan: ActivityScan
  sector_flow: SectorFlowPayload
  latest_vol: VolReadout
  pead_metrics: Record<string, number | string | Record<string, boolean>>
  gcp_resources: Record<string, unknown>
  leaderboard: LeaderboardRow[]
}

export interface SearchHit {
  symbol: string
  kind?: 'symbol' | 'track'
  name?: string
  category?: string
  description?: string
  tier: 'wide' | 'core' | 'live'
  n_bars: number
  first_date: string
  last_date: string
}

export interface TrajectoryBar {
  d: string
  o: number
  h: number
  l: number
  c: number
  v: number
  ret: number
  cum: number
  dd: number
}

export interface TrajectoryStats {
  last_price: number
  chg_1d_pct: number
  chg_5d_pct: number
  chg_1m_pct: number
  chg_3m_pct: number
  chg_ytd_pct: number
  chg_window_pct: number
  ann_return_pct: number
  ann_vol_pct: number
  sharpe: number | null
  max_drawdown_pct: number
  calmar: number | null
  atr_20: number
  atr_pct: number
  adv_20_usd: number
  best_day_pct: number
  worst_day_pct: number
  pct_days_up: number
}

export interface QlibContext {
  symbol?: string
  qlib_score: number | null
  qlib_rank: number | null
  score_kind?: string
  source?: string
  asof?: string | null
  quality?: 'ok' | 'missing' | 'skipped' | string
  decision_authorized?: boolean
  features?: Record<string, number | null> | null
  warnings?: string[]
}

export interface Trajectory {
  symbol: string
  window: string
  n_bars: number
  first_date: string
  last_date: string
  source: string
  last_source?: string
  last_asof?: string | null
  quality?: 'live' | 'local' | string
  series: TrajectoryBar[]
  stats: TrajectoryStats
  factors: Record<string, number | null>
  /** Cross-sectional qlib research score shared with deep scan (ordinal only). */
  qlib?: QlibContext
  qlib_score?: number | null
  qlib_rank?: number | null
  qlib_score_kind?: string
  qlib_source?: string
  qlib_asof?: string | null
  qlib_quality?: string
}

export interface CompareStat extends Partial<TrajectoryStats> {
  /** Last observed market bar; never the request timestamp. */
  asof?: string | null
  age_days?: number | null
  quality?: 'current' | 'stale' | 'missing' | string
  source?: string | null
  change_basis?: 'last_two_observed_closes' | string
}

export interface ComparePayload {
  window: string
  asof?: string | null
  oldest_asof?: string | null
  generated_at?: string | null
  series: Record<string, { d: string; cum: number }[]>
  stats: Record<string, CompareStat>
  correlation: Record<string, Record<string, number>>
}

export interface Gate {
  id: string
  name: string
  verdict: Verdict
  source_file: string
  metrics: Record<string, number | string | null>
  checks: Record<string, boolean>
  updated: string | null
}

export interface Readiness {
  asof: string
  cleared_for_live: boolean
  blocking_reasons: string[]
  shadow: {
    n_sessions: number
    required: number
    latest_decision: unknown
    reliability: Record<string, unknown> | null
  }
  gates_summary: { go: number; no_go: number; unknown: number }
}

export interface Health {
  ok: boolean
  ts: string
  symbols_indexed: number
  uptime_s: number
}

export interface MarketClock {
  asof_utc: string
  exchange: 'XNYS' | string
  market_session: 'premarket' | 'regular' | 'after_hours' | 'closed' | 'replay'
  is_trading_day: boolean
  is_early_close: boolean
  regular_open_utc: string | null
  regular_close_utc: string | null
  next_regular_open_utc: string | null
  next_transition_utc: string | null
  next_transition:
    'premarket_opens' | 'regular_opens' | 'regular_closes' | 'after_hours_closes' | null
  calendar_source: string
  warning: string | null
}

export type OptionsMode = 'live' | 'history'
export type OptionsRange = '1d' | '5d' | '1m' | '3m'

export interface OptionsQuery {
  symbol: string
  mode?: OptionsMode
  range?: OptionsRange
  minPremium?: number
  minVolume?: number
  minOpenInterest?: number
  maxSpreadPct?: number
  minDte?: number
  maxDte?: number
  expiry?: 'nearest' | 'all' | string
  tapeLimit?: number
  dateFrom?: string
  dateTo?: string
}

export interface OptionsPricePoint {
  t: string
  close: number
  volume?: number | null
}

export interface OptionsFlowPoint {
  t: string
  call_premium: number
  put_premium: number
  signed_net_premium: number | null
  signed_gross_premium?: number
  signed_premium_observations: number
  print_count: number
  unresolved_premium: number
  activity_imbalance: number | null
  anomaly_count: number
  anomaly_premium: number
}

export interface OptionsTapeRow {
  timestamp: string
  right: 'call' | 'put'
  premium: number
  volume: number
  /** Contract count (= volume on options tape). */
  contracts?: number
  /** OCC contract multiplier when the provider supplies it; never assumed. */
  contract_multiplier?: number | null
  /** Per-contract fill price when known or back-solved from premium. */
  price?: number | null
  price_estimated?: boolean
  strike: number | null
  /** Underlying stock price when trade occurred or session spot. */
  underlying_price?: number | null
  occ_symbol?: string | null
  expiry: string | null
  dte?: number | null
  otm_pct?: number | null
  open_interest?: number | null
  implied_volatility?: number | null
  aggressor: 'buy' | 'sell' | null
  /** BUY / SELL / NO SIDE — always set for display. */
  aggressor_label?: string
  signed_premium: number | null
  /**
   * Which side of the market the print hit, from the vendor aggressor or the
   * quote rule against the matched chain contract. Separate from `aggressor`
   * / `signed_premium`, which stay vendor-only.
   */
  inferred_side?: 'buy' | 'sell' | null
  side_source?: 'vendor' | 'quote_rule_live' | 'quote_rule_delayed' | 'tick_rule' | null
  side_weight?: number
  /** +1 buying the underlying (buy call / sell put), −1 selling, null unresolved. */
  flow_direction?: 1 | -1 | null
  flow_signed_premium?: number | null
  /** Directional lean when aggressor or vendor sentiment is known. */
  bias?: 'bullish' | 'bearish' | null
  bias_source?: 'aggressor' | 'vendor_sentiment' | 'none' | string
  /** Contract identity: call | put (always present). */
  activity_side?: 'call' | 'put' | string
  /** sweep | block | single (vendor tag or size/cluster heuristic). */
  trade_class?: 'sweep' | 'block' | 'single' | string
  trade_class_source?: 'vendor' | 'size_heuristic' | 'burst_heuristic' | 'unclassified' | string
  /** BULL / BEAR when signed; CALL / PUT activity when not. */
  edge_label?: string
  /** Why this print was flagged. Empty when nothing unusual. */
  why?: string[]
  premium_estimated: boolean
  anomaly_flags: (
    'premium_outlier' | 'volume_outlier' | 'repeat_cluster' | 'sweep_burst' | string
  )[]
  anomaly_score: number
  premium_percentile: number
  is_unusual?: boolean
  is_sweep?: boolean
  is_block?: boolean
  is_top_position?: boolean
  is_momentum?: boolean
  is_moonshot?: boolean
  heat?: number | null
  presets?: Array<'unusual' | 'sweeps' | 'momentum' | 'moonshot' | string>
  relative_volume?: number | null
  /**
   * When > 1, this row is a burst-aggregate row: multiple exchange fills of
   * the same contract collapsed into one sweep order display row.
   * Absent or 1 when the row is a single un-aggregated fill.
   */
  sweep_fill_count?: number
  /** Individual fill details for the fills collapsed into this aggregate row. */
  sweep_fills?: Array<{
    timestamp: string
    contracts: number
    price: number | null
    premium: number
    anomaly_flags: string[]
  }>
}

export interface OptionsExpiryContext {
  selection: string
  selected_expiry: string | null
  selected_dte: number | null
  snapshot_dte: number | null
  selection_asof: string
  available_expiries: { expiry: string; dte: number; snapshot_dte: number; contracts: number }[]
}

export interface GexHistoryPoint {
  t: string
  observed_at: string
  spot: number
  expiry: string | null
  contracts: number
  total_gex_m: number
  regime: 'positive' | 'negative' | 'neutral'
  gamma_flip: number | null
  call_wall: number | null
  put_wall: number | null
  pin_strike: number | null
}

export interface GexStrikeRow {
  strike: number
  call_gex_m: number
  put_gex_m: number
  net_gex_m: number
  call_oi: number
  put_oi: number
}

/** Charm flow per strike: shares/day of dealer hedge adjustment from time decay. */
export interface CharmStrikeRow {
  strike: number
  call_charm_flow: number
  put_charm_flow: number
  net_charm_flow: number
  call_oi: number
  put_oi: number
}

/** Per-contract Black-Scholes diagnostics for the strike table. */
export interface ChainStrikeRow {
  strike: number
  right: 'call' | 'put'
  dte: number | null
  iv: number | null
  open_interest: number
  volume: number
  delta: number | null
  gamma: number | null
  charm_per_day: number | null
  charm_flow: number
}

/** Why a contract could not be charmed. Keys are omitted when the count is 0. */
export interface CharmSkippedReasons {
  malformed_row?: number
  missing_dte?: number
  expiring_within_one_day?: number
  missing_or_implausible_iv?: number
}

export interface CharmSummary {
  net_charm_flow: number
  call_charm_flow: number
  put_charm_flow: number
  /** Gross magnitude: sum of per-strike |flow|, NOT |sum of flows|. */
  abs_charm_flow: number
  /** Contracts that produced a charm value. measured + skipped === chain size. */
  contracts_measured: number
  contracts_skipped: number
  /** Breakdown of `contracts_skipped` so the UI can explain an empty chart. */
  skipped_reasons: CharmSkippedReasons
  pressure: 'selling' | 'buying' | 'balanced'
  source: string
}

export type PressureDirection = 'buying' | 'selling' | 'balanced'
export type PressureBand = 'high' | 'medium' | 'low' | 'unmeasurable'

/** Buyer/seller imbalance measured on side-resolved option prints. */
export interface PressureTapeChannel {
  /** Side-weight adjusted Σ direction·premium (buy call / sell put = +). */
  signed_premium: number
  gross_premium: number
  /** Unweighted premium that had a side, and the whole tape's premium. */
  resolved_premium: number
  total_premium: number
  n_signed: number
  n_total: number
  source_mix: {
    vendor: number
    quote_rule_live: number
    quote_rule_delayed: number
    /** Tick test vs the previous print on the same contract (0.4 weight). */
    tick_rule: number
    unresolved: number
  }
  buy_premium: number
  sell_premium: number
  /** resolved_premium / total_premium. */
  coverage: number
  /** Mean side weight of the resolved prints (1 = all vendor-signed). */
  quality: number
  ratio: number | null
  min_prints: number
  min_coverage: number
}

/** Close-location × volume proxy on the underlying's own bars. */
export interface PressureUnderlyingChannel {
  ratio: number
  rvol: number | null
  bars_used: number
  timeframe: '1h' | '1d' | null
  close_change_pct: number | null
  last_bar: string | null
  stale: boolean
  method: 'clv_volume_proxy'
  note: string
}

export interface PressureGauge {
  imbalance: number
  /** Sign-only readout, kept for compatibility; identical to `direction`. */
  label: PressureDirection
  direction: PressureDirection
  /**
   * The one flag a live trader keys off: direction beyond the threshold,
   * medium-or-better confidence, live data, and no full-weight channel
   * reading the opposite way.
   */
  actionable: boolean
  /** e.g. "SELLING PRESSURE · HIGH CONFIDENCE", "LEAN BUYING · UNCONFIRMED (LOW)". */
  verdict: string
  confidence: {
    score: number
    band: PressureBand
    agreement: number
    evidence: number
    magnitude: number
    freshness: number
    channels_active: number
  }
  /** Channels that read against the headline (or against a balanced blend). */
  conflicts: { channel: 'charm' | 'tape' | 'underlying'; ratio: number; note: string }[]
  /** Plain-language reasons the read is (or is not) trustworthy. */
  reasons: string[]
  components: {
    net_charm_flow: number
    delta_weighted_call_vol: number
    delta_weighted_put_vol: number
    net_gex_m: number
  }
  /**
   * Per-channel net/gross ratio in [-1, 1]. Only charm, tape and underlying
   * vote; `null` = that channel abstained (no data or below its evidence
   * floor) — it did NOT vote "balanced", so render null as "no data", never 0.
   * `volume` and `gex` are always null now: call/put mix and the GEX sign are
   * context (see `context`), not direction.
   */
  channels: {
    charm: number | null
    tape: number | null
    underlying: number | null
    volume: null
    gex: null
  }
  weights: { charm: number; tape: number; underlying: number; alpha: number; beta: number }
  context: {
    /** (ΔW call vol − ΔW put vol) / total: contract mix, not aggressor side. */
    call_put_mix: number | null
    gex_ratio: number | null
    gex_regime: 'amplifying' | 'dampening' | 'neutral'
    follow_through: string
  }
  tape: PressureTapeChannel | null
  underlying: PressureUnderlyingChannel | null
  thresholds: { direction: number; neutral: number }
  convention_note: string
}
/**
 * Stacked-signals lenses (`stacked_signals`): theta/vanna exposure, the IV
 * surface, a daily-bar volume profile, and a descriptive confluence map.
 * Each lens is one independent read on the same chain; none alone is the
 * whole picture, and confluence clusters are geometry, never probabilities.
 */
export interface ThetaVannaStrikeRow {
  strike: number
  call_theta_flow: number
  put_theta_flow: number
  /** Always negative for long premium — decay bleeds out of every side. */
  net_theta_flow: number
  call_vanna_flow: number
  put_vanna_flow: number
  net_vanna_flow: number
  call_oi: number
  put_oi: number
}
export interface ThetaSummary {
  net_theta_flow: number
  call_theta_flow: number
  put_theta_flow: number
  abs_theta_flow: number
  decay_side: 'calls' | 'puts' | 'balanced' | null
  source: string
}
export interface VannaSummary {
  net_vanna_flow: number
  call_vanna_flow: number
  put_vanna_flow: number
  /** iv_up_supportive → rising IV lifts dealer delta; negative → vol-spiral fuel. */
  regime: 'iv_up_supportive' | 'iv_up_pressuring' | 'neutral' | null
  source: string
}
/**
 * Dedicated vanna board (`/api/vanna`): delta–vol coupling by strike and by
 * expiry with the FOMC event clock. Distinct from the stacked-signals
 * `VannaSummary` above — that lens carries `regime`, this payload carries
 * `direction` plus the skipped-contract audit count and event context.
 */
export interface VannaFlowSummary {
  net_vanna_flow: number
  call_vanna_flow: number
  put_vanna_flow: number
  /** iv_up_supportive → rising IV forces dealer buy/supportive hedging. */
  direction: 'iv_up_supportive' | 'iv_up_pressuring' | 'neutral'
  source: string
  contracts_skipped: number
}
export interface VannaStrikeFlowRow {
  strike: number
  call_vanna_flow: number
  put_vanna_flow: number
  net_vanna_flow: number
}
export interface VannaExpiryFlowRow {
  expiry: string
  dte: number
  call_vanna_flow: number
  put_vanna_flow: number
  net_vanna_flow: number
}
export type VannaFomcPhase = 'fomc_today' | 'pre_fomc' | 'post_fomc' | 'baseline'
export interface VannaEventContext {
  next_fomc: string | null
  days_to_fomc: number | null
  is_fomc_day: boolean
  is_fomc_week: boolean
  last_fomc: string | null
  days_since_fomc: number | null
  phase: VannaFomcPhase
  note: string
}
export interface VannaPayload {
  symbol: string
  asof: string
  spot: number
  vanna_summary: VannaFlowSummary
  by_strike: VannaStrikeFlowRow[]
  by_expiry: VannaExpiryFlowRow[]
  /** Strike where net vanna flow flips sign — the vol-coupling magnet. */
  vanna_pivot: number | null
  event_context: VannaEventContext | null
}

/** Badge text for the FOMC event strip: "PRE-FOMC 2D", "FOMC TODAY", ... */
export function vannaPhaseLabel(ctx: VannaEventContext | null | undefined): string {
  if (!ctx) return '—'
  if (ctx.is_fomc_day || ctx.phase === 'fomc_today') return 'FOMC TODAY'
  if (ctx.phase === 'pre_fomc') {
    const d = ctx.days_to_fomc
    return d != null && Number.isFinite(d) ? `PRE-FOMC ${d}D` : 'PRE-FOMC'
  }
  if (ctx.phase === 'post_fomc') return 'POST-FOMC'
  return 'BASELINE'
}

/** Visual emphasis for the phase badge — hot phases get the accent border. */
export function vannaPhaseTone(ctx: VannaEventContext | null | undefined): 'hot' | 'cool' {
  return ctx && (ctx.phase === 'fomc_today' || ctx.phase === 'pre_fomc') ? 'hot' : 'cool'
}

export function vannaDirectionLabel(
  direction: VannaFlowSummary['direction'] | null | undefined,
): string {
  if (direction === 'iv_up_supportive') return 'IV-UP SUPPORTIVE'
  if (direction === 'iv_up_pressuring') return 'IV-UP PRESSURING'
  if (direction === 'neutral') return 'NEUTRAL'
  return '—'
}

/** One-line mechanical read of the direction chip — the teaching caption. */
export function vannaDirectionCopy(
  direction: VannaFlowSummary['direction'] | null | undefined,
): string {
  if (direction === 'iv_up_supportive') {
    return 'Positive net vanna: a post-event vol crush lifts dealer call deltas, so hedges sell into strength and buy dips asymmetrically.'
  }
  if (direction === 'iv_up_pressuring') {
    return 'Negative net vanna: if implied vol rises, dealer hedging sells weakness — vol-spiral fuel around the event.'
  }
  if (direction === 'neutral') {
    return 'Call and put vanna cancel: no mechanical hedge impulse from a vol move in either direction.'
  }
  return ''
}

/** Expiry carrying the largest |net vanna| — the load the event reprices first. */
export function vannaDominantExpiry(rows: VannaExpiryFlowRow[]): VannaExpiryFlowRow | null {
  let best: VannaExpiryFlowRow | null = null
  for (const row of rows) {
    const net = Number(row.net_vanna_flow)
    if (!Number.isFinite(net)) continue
    if (!best || Math.abs(net) > Math.abs(best.net_vanna_flow)) best = row
  }
  return best
}
export interface IvStrikeRow {
  strike: number
  call_iv: number | null
  put_iv: number | null
  /** call IV − put IV at matched strikes; negative = put skew. */
  skew: number | null
  distance_pct: number | null
}
export interface IvSurfaceSummary {
  available: boolean
  atm_iv: number | null
  peak_call_iv_strike: number | null
  peak_put_iv_strike: number | null
  call_iv_wall: number | null
  put_iv_wall: number | null
  method: string
}
export interface VolumeProfileBin {
  price: number
  low: number
  high: number
  volume: number
  pct_of_peak: number | null
  in_value_area: boolean
}
export interface VolumeProfileLvn {
  low: number
  high: number
  mid: number
  volume_pct_of_peak: number | null
}
export interface VolumeProfileSummary {
  available: boolean
  bars?: number
  bin_count?: number
  poc?: number
  value_area_low?: number
  value_area_high?: number
  lvn_count?: number
  extremes?: { high: number; low: number }
  lvns?: VolumeProfileLvn[]
  method?: string
}
/** A level named by ≥2 independent lenses — where the stack gets its edge. */
export interface ConfluenceCluster {
  level: number
  distance_pct: number | null
  supporting_lenses: string[]
  lens_count: number
  labels: string[]
  above_spot: boolean
}
/** One expiry's own smile. */
export interface IvExpirySmile {
  expiry: string
  dte: number | null
  /** Year fraction to expiry, floored so a 0DTE horizon does not collapse. */
  years: number
  atm_iv: number | null
  strikes_measured: number
  points: Array<{ strike: number; call_iv: number | null; put_iv: number | null }>
}

export interface StackedSignals {
  theta_by_strike: ThetaVannaStrikeRow[]
  theta_summary: ThetaSummary
  vanna_summary: VannaSummary
  /** Blended across every expiry — a skew/wall lens, NOT a density input. */
  iv_surface: IvStrikeRow[]
  iv_summary: IvSurfaceSummary
  /** Per-expiry smiles. Anything building a risk-neutral density uses these:
   *  the blended surface above is not the smile of any traded expiry, and
   *  repricing off it drives the density negative. */
  iv_surface_by_expiry?: IvExpirySmile[]
  volume_profile: VolumeProfileBin[]
  volume_profile_summary: VolumeProfileSummary
  confluence: ConfluenceCluster[]
  quality: {
    theta_vanna_contracts_measured: number
    theta_vanna_contracts_skipped: number
    iv_strikes_measured: number
    iv_expiries_measured?: number
    volume_profile_available: boolean
  }
}

export interface OptionsProbability {
  available: boolean
  method: string
  expiry?: string
  horizon_days?: number
  atm_iv?: number
  expected_move?: number
  expected_low?: number
  expected_high?: number
  prob_above_call_wall?: number | null
  prob_below_put_wall?: number | null
  prob_between_walls?: number | null
}

export interface OptionsHistoryMeta {
  available_dates: string[]
  selected_asof: string | null
  last_good_asof: string | null
  auto_selected: boolean
}

export interface SqueezeFactor {
  id: string
  label: string
  score: number
  max: number
  detail: string
}

export interface SqueezeSetup {
  side: 'bullish' | 'bearish' | string
  score: number
  score_01: number
  likelihood: 'unlikely' | 'possible' | 'likely' | 'imminent' | string
  factors: SqueezeFactor[]
  setup_analysis: string[]
  for_stronger: string[]
  trading_implication: string
  spot: number
  wall: number | null
  wall_pct: number | null
}

export interface OptionsSignal {
  kind: 'volatility' | 'support' | 'resistance' | 'regime_flip' | string
  strength: 'STRONG' | 'MODERATE' | 'WEAK' | string
  title: string
  detail: string
  level: number | null
  level_pct: number | null
}

export interface OptionsSqueeze {
  bullish: number
  bearish: number
  /** Signed gex_core score in [-100, 100]. Positive = bullish squeeze. */
  score?: number
  label: string
  primary?: 'quiet' | 'two_way' | 'bullish' | 'bearish' | string
  drivers: string[]
  method?: string
  components?: Record<string, number | boolean | null | undefined>
  scored_components?: Record<string, number | boolean | null | undefined>
  theory?: {
    squeeze_risk?: number | null
    fuel_ui?: number | null
    bullish_score_raw?: number | null
    bearish_score_raw?: number | null
    bullish_ui?: number | null
    bearish_ui?: number | null
    adv_m?: number | null
    adv_available?: boolean
    measurable?: boolean
    /** Null when the tape carried no aggressor side — unmeasured, not neutral. */
    directional_flow_imbalance?: number | null
    /** False when signed flow was dropped from conviction (weight 0). */
    flow_measured?: boolean
    flow_weight?: number | null
    imbalance_confidence?: number | null
    momentum?: number | null
    momentum_fresh?: boolean
    momentum_price_age_days?: number | null
    /** |return| at which the momentum gate saturates (0.03 = 3%). */
    mom_ref?: number | null
    mom_up_gate?: number | null
    mom_dn_gate?: number | null
    conviction_bull?: number | null
    conviction_bear?: number | null
    /** |short-premium GEX| / ADV. */
    liquidity_ratio?: number | null
    /** e^{−c·T_urgency}. T is front-book DTE under the current calibration. */
    urgency?: number | null
    /** DTE actually used in fuel (front 40% of the book, or full-book fallback). */
    urgency_dte?: number | null
    /** `"front40"` (current) or `"full"` (legacy replay). */
    urgency_dte_basis?: string | null
    /** |GEX|-weighted DTE of the cheapest 40% of the book by expiry. */
    front40_weighted_dte?: number | null
    fuel_scale?: number | null
    /** |signed score| at which the readout labels a lean. */
    lean_threshold?: number | null
    /** |signed score| at which the readout labels a squeeze. */
    squeeze_threshold?: number | null
    label?: string
    short_premium_gex_m?: {
      total_gex_m?: number | null
      atm_share?: number | null
      weighted_dte?: number | null
      front40_weighted_dte?: number | null
    } | null
  }
  long_gamma_dampened?: boolean
  negative_fuel?: number
  key_levels?: {
    spot: number
    call_wall: number | null
    call_wall_pct: number | null
    put_wall: number | null
    put_wall_pct: number | null
    gamma_flip: number | null
    gamma_flip_pct: number | null
    pin_strike: number | null
    near_spot_net_gex_m?: number
  }
  signals?: OptionsSignal[]
  bullish_setup?: SqueezeSetup
  bearish_setup?: SqueezeSetup
}

/** Why a symbol earned an expensive chain request. Ordinal unless noted. */
export type BoardSelectionBasis =
  'pead_ordinal' | 'live_options_flow' | 'activity_ordinal' | 'directional_model'

export interface OptionsBoardRow {
  symbol: string
  rank: number
  selection_basis: BoardSelectionBasis | string
  selection_basis_note: string
  selection_score: number | null
  /** `calibrated_probability` only for the frozen-domain model tier. */
  score_kind: 'ordinal_score' | 'ordinal_activity' | 'calibrated_probability' | string
  context_side: string | null
  sources: string[]
  decision_authorized: false
  available: boolean
  error?: string
  spot?: number | null
  squeeze_score?: number | null
  squeeze_label?: string | null
  squeeze_primary?: string | null
  structure_score?: number | null
  long_gamma_dampened?: boolean
  net_gex_m?: number | null
  gex_regime?: string | null
  call_wall?: number | null
  call_wall_pct?: number | null
  put_wall?: number | null
  put_wall_pct?: number | null
  gamma_flip?: number | null
  pin_strike?: number | null
  call_premium?: number | null
  put_premium?: number | null
  activity_imbalance?: number | null
  expected_move?: number | null
  atm_iv?: number | null
  selected_expiry?: string | null
  selected_dte?: number | null
  contracts_included?: number | null
  chain_source?: string | null
  activity_basis?: string | null
  mode_resolved?: string | null
  observed_at?: string | null
  age_seconds?: number | null
  open_interest_source?: string | null
  /**
   * False when open interest was never observed. All structural fields
   * (squeeze, GEX, walls) are null in that case — unmeasured, NOT zero.
   */
  gex_measurable?: boolean
  /** Last local price bar. Compared against the chain clock. */
  price_asof?: string | null
  clock_skew_days?: number | null
  /** True when a live chain is being scored against stale price bars. */
  clock_mismatch?: boolean
  warnings: string[]
}

export interface OptionsBoard {
  schema_version: string
  asof_utc: string
  scan_asof: string | null
  depth: string
  limit: number
  require_live_flow: boolean
  rows: OptionsBoardRow[]
  coverage: {
    /** Symbols the scan offered before the top-N slice — the search width. */
    candidates_considered: number
    requested: number
    chain_fetched: number
    chain_failed: number
    squeeze_scored: number
    /** scored names x 2 sides. This board is a search, not a discovery. */
    tests_run: number
    clock_mismatched: number
  }
  selection_basis_notes: Record<string, string>
  decision_authorized: false
  score_kind: string
  warnings: string[]
  caveats: string[]
  cache?: {
    hit: boolean
    age_seconds: number
    ttl_seconds: number
    refresh_hint: string
  }
}

/** Why a row's signal came from — which upstream board(s) had this symbol. */
export type LiveOpportunitySignalBasis = 'structure_only' | 'flow_only' | 'both' | string

export interface LiveOpportunityConfidence {
  kind: 'calibrated_probability' | 'unavailable' | string
  probability: number | null
  band: 'HIGH' | 'MODERATE' | 'LOW' | 'UNCALIBRATED' | string
  source: string | null
  is_high: boolean
  setup_ok: boolean | null
  state: string | null
  calibration_version: string | null
  model: string | null
  reason: string | null
}

export interface LiveOpportunityFreshness {
  pass: boolean
  status: 'FRESH' | 'STALE_OR_PROXY' | string
  max_age_seconds: number
  chain_live: boolean
  chain_age_seconds: number | null
  flow_required: boolean
  flow_live: boolean | null
  flow_age_seconds: number | null
  reasons: string[]
}

export interface LiveOpportunityCosts {
  method: 'quoted_spread_only' | string
  observed_spread_pct: number | null
  one_way_half_spread_pct: number | null
  one_way_half_spread_bps: number | null
  round_trip_spread_pct: number | null
  spread_gate_max_pct: number
  spread_gate_pass: boolean
  market_impact: number | null
  commission: number | null
  complete: boolean
  note: string
}

export interface LiveOpportunityPlaybook {
  status: 'candidate' | 'research_only' | 'blocked' | string
  direction: 'long' | 'short' | 'watch' | string
  direction_source: string
  structure: string
  structure_label: string
  expiry: string | null
  trigger: number | null
  target: number | null
  invalidation: number | null
  levels: {
    spot: number | null
    call_wall: number | null
    put_wall: number | null
    gamma_flip: number | null
    expected_move: number | null
  }
  legs: Array<{ action: string; instruction: string }>
  risk: {
    max_account_risk_pct: number
    max_portfolio_heat_pct: number
    max_loss: string
    sizing_formula: string
    entry_order: string
    exit_rule: string
    quote_cost: LiveOpportunityCosts
  }
  blockers: string[]
  warnings: string[]
}

export type SetupLevelSource =
  'resistance/support' | 'options GEX' | 'positions' | 'technical analysis' | string

export interface SetupLevelMark {
  price: number
  source: SetupLevelSource
}

export type SuggestedRight = 'call' | 'put' | 'watch' | 'blocked'

export interface FlowSuggestionQlib {
  score: number | null
  rank: number | null
  n_symbols: number | null
  source: string | null
  score_kind?: string | null
  asof?: string | null
  alignment: 'confirms' | 'conflicts' | 'neutral' | 'unmeasured' | string
  measured: boolean
}

export interface FlowSuggestion {
  right: SuggestedRight | string
  reason: string | null
  status: string
  entry_eligible?: boolean
  setup_tier?: 'ready' | 'paper' | 'watch' | 'blocked' | string
  evidence_kind?: 'directional_context' | 'signed_activity' | 'activity_lean' | 'none' | string
  direction_source?: string
  bias_right?: 'call' | 'put' | null
  bias_confirmed?: boolean
  direction_observations?: number
  direction_required?: number
  direction_stable?: boolean
  direction_churned?: boolean
  review_score?: number
  review_rank?: number
  review_label?: 'READY' | 'STRONG PAPER' | 'PAPER' | 'NEW / CHURNING' | 'WATCH' | string
  review_reasons?: string[]
  paper_actionable?: boolean
  paper_action?: 'PAPER_BUY_CALL' | 'PAPER_BUY_PUT' | string | null
  paper_action_blockers?: string[]
  plan_target?: number | null
  plan_target_source?: 'call_wall' | 'put_wall' | 'expected_move' | string | null
  plan_invalidation?: number | null
  plan_invalidation_source?: 'call_wall' | 'put_wall' | 'expected_move' | string | null
  strike?: number | null
  strike_source?: SetupLevelSource | null
  supports?: SetupLevelMark[]
  take_profit_zones?: SetupLevelMark[]
  source_status?: Record<string, 'measured' | 'unmeasured' | 'wrong-side' | string>
  missing_sources?: string[]
  risk_levels_complete?: boolean
  risk_missing_fields?: string[]
  contract_plan?: {
    kind: 'chain_selected_contract' | 'observed_long_option' | string
    right: string
    action: string
    contract_stage: string
    occ_symbol: string | null
    strike: number | null
    expiry: string | null
    dte: number | null
    moneyness_pct: number | null
    reference_debit: number | null
    sizing_debit: number | null
    reference_debit_estimated: boolean
    bid: number | null
    ask: number | null
    midpoint: number | null
    spread_pct: number | null
    volume: number | null
    open_interest: number | null
    implied_volatility: number | null
    delta: number | null
    contract_multiplier: number
    reference_max_loss: number | null
    take_profit_debit: number | null
    review_exit_debit: number | null
    observed_contracts: number | null
    observed_premium: number | null
    observed_at: string | null
    source: string
    quote_status: string
    quote_complete: boolean
    quote_live?: boolean
    quote_reference_only?: boolean
    quote_source?: string | null
    contract_complete: boolean
    sizing_eligible: boolean
    paper_actionable?: boolean
    stability_observations: number
    stability_required: number
    stable: boolean
    rejection_reasons: string[]
    selection_method: string
    missing_fields: string[]
    note: string
    play?: {
      strategy: string
      right: string
      spot: number
      strike: number
      premium: number
      debit: number
      breakeven: number
      max_loss: number
      vol: number | null
      vol_source: string
      greeks: { delta: number; gamma: number; theta: number; vega: number; theo: number } | null
      theo: number | null
      pnl_at_spot: number | null
      pnl_at_sell: number | null
      pnl_at_invalidation: number | null
      method: string
      decision_authorized: false
    } | null
  } | null
  spot: number | null
  sell: number | null
  sell_source: 'call_wall' | 'put_wall' | string | null
  sell_rel_pct: number | null
  invalidation: number | null
  invalidation_source: 'call_wall' | 'put_wall' | string | null
  qlib: FlowSuggestionQlib
  warnings: string[]
  blockers: string[]
}

export interface LiveOpportunityRow {
  symbol: string
  signal_basis: LiveOpportunitySignalBasis
  /** Ordinal z-blend of board squeeze + flow unusual scores. Can be negative. */
  composite_score: number | null
  board_squeeze_score: number | null
  board_squeeze_z: number | null
  flow_unusual_score: number | null
  flow_unusual_z: number | null
  qlib_score?: number | null
  qlib_rank?: number | null
  qlib_z?: number | null
  suggestion?: FlowSuggestion
  gate_pass: boolean
  /** Populated when gate_pass is false, e.g. ["spread 42% > max 25%"]. */
  gate_reasons: string[]
  spread_pct: number | null
  open_interest: number | null
  selected_dte: number | null
  call_put_imbalance: number | null
  ret_1d: number | null
  premium: number | null
  confidence: LiveOpportunityConfidence
  highlighted: boolean
  live_ready: boolean
  freshness: LiveOpportunityFreshness
  costs: LiveOpportunityCosts
  barriers: {
    spot: number | null
    call_wall: number | null
    put_wall: number | null
    gamma_flip: number | null
    expected_move: number | null
  }
  playbook: LiveOpportunityPlaybook
}

export interface LiveOpportunitiesCoverage {
  board_symbols: number
  flow_symbols: number
  union_symbols: number
  gate_pass: number
  gate_fail: number
  high_confidence: number
  live_ready: number
  uncalibrated: number
  stale_or_proxy: number
  qlib_symbols?: number
  qlib_measured?: number
  suggested_call?: number
  suggested_put?: number
  suggested_watch?: number
  suggested_blocked?: number
  direction_stable?: number
  contract_stable?: number
  paper_actionable?: number
}

/**
 * Live opportunities (`/api/options/opportunities`): the conviction board's
 * structural squeeze score and market-wide unusual flow, z-blended per symbol
 * into one ordinal composite ranking. Rows are pre-sorted gate_pass first
 * (desc composite_score), then gate_fail — both groups render, never filter
 * gate_fail client-side, that's a deliberate honesty choice upstream.
 * `available: false` is the normal pre-data state — render `reason` as an
 * empty state, not an error.
 */
export interface LiveOpportunities {
  schema_version?: string
  asof_utc?: string
  requested_symbol?: string
  available: boolean
  reason?: string
  suggestion?: FlowSuggestion
  decision_authorized?: false
  /** Always 'ordinal_composite' when available — never a probability. */
  score_kind?: 'ordinal_composite' | string
  method?: string
  filters?: Record<string, unknown>
  rows?: LiveOpportunityRow[]
  coverage?: LiveOpportunitiesCoverage
  warnings?: string[]
  caveats?: string[]
  sources?: {
    board?: {
      cache?: { hit?: boolean; age_seconds?: number; ttl_seconds?: number }
      asof_utc?: string | null
      scan_asof?: string | null
    }
    flow?: {
      cache?: { hit?: boolean; age_seconds?: number; ttl_seconds?: number }
      asof?: string | null
    }
    qlib?: { published?: boolean; asof?: string | null; source?: string | null; n_symbols?: number }
    scan_depth?: string
    symbol_specific?: boolean
  }
}

export interface OptionsIntelligence {
  schema_version: string
  symbol: string
  mode_requested: OptionsMode
  mode_resolved: 'live' | 'history' | 'history_fallback' | 'unavailable'
  asof_utc: string
  observed_at: string | null
  freshness: {
    /** Feed liveness for trade_tape (not filtered-whale lag). */
    age_seconds: number | null
    feed_asof?: string | null
    feed_age_seconds?: number | null
    tape_asof?: string | null
    tape_age_seconds?: number | null
  }
  filters: Record<string, number | string | null>
  chain_context: OptionsExpiryContext
  history?: OptionsHistoryMeta
  provider: {
    chain: string
    flow: string
    open_interest: string
    activity_basis: 'trade_tape' | 'chain_activity_proxy' | 'unavailable'
    signed_flow_available: boolean
  }
  summary: {
    spot: number
    call_premium: number
    put_premium: number
    call_put_ratio: number | null
    /** Annualised close-to-close realised vol from the local daily history. */
    hv_20d?: number | null
    hv_30d?: number | null
    activity_imbalance: number | null
    activity_lean?: 'bullish' | 'bearish' | 'mixed' | 'neutral' | string
    activity_lean_source?: string
    activity_lean_label?: string
    decision_authorized?: false
    signed_net_premium: number | null
    signed_gross_premium?: number | null
    signed_flow_imbalance?: number | null
    signed_flow_confidence?: number
    signed_flow_confidence_band?: string | null
    flow_shift?: Record<string, unknown> | null
    activity_shift?: {
      signed_imbalance?: number | null
      shifted?: boolean | null
      last_shift_kind?: string | null
      n?: number | null
      confidence_band?: string | null
      kind?: string | null
      note?: string | null
    } | null
    unresolved_premium: number
    total_gex_m: number
    call_gex_m?: number
    put_gex_m?: number
    abs_gex_m?: number
    call_oi?: number
    put_oi?: number
    regime: 'positive' | 'negative' | 'neutral'
    gamma_flip: number | null
    gamma_flip_pct?: number | null
    call_wall: number | null
    call_wall_pct?: number | null
    put_wall: number | null
    put_wall_pct?: number | null
    zero_gamma?: number | null
    pin_strike: number | null
    squeeze?: OptionsSqueeze
  }
  quality: {
    /** False when OI is absent — GEX figures would be fake zeros. */
    gex_measurable?: boolean
    chain_contracts_raw: number
    chain_contracts_included: number
    chain_rejected: Record<string, number>
    flow_prints_raw: number
    flow_prints_included: number
    flow_rejected: Record<string, number | string | boolean | null>
    gamma_source: Record<string, number>
    anomaly_sample_size: number
  }
  price_series: OptionsPricePoint[]
  flow_series: OptionsFlowPoint[]
  flow_tape: OptionsTapeRow[]
  gex_by_strike: GexStrikeRow[]
  charm_by_strike?: CharmStrikeRow[]
  chain_by_strike?: ChainStrikeRow[]
  charm_summary?: CharmSummary
  pressure?: PressureGauge
  /** Stacked-signals lenses — each an independent read on the same tape. */
  stacked_signals?: StackedSignals
  delta_weighted_volume?: { call: number; put: number }
  oi_by_strike?: Array<{
    strike: number
    call_oi: number
    put_oi: number
    total_oi: number
  }>
  gex_by_expiry?: Array<{
    expiry: string
    dte: number | null
    call_gex_m: number
    put_gex_m: number
    net_gex_m: number
    abs_gex_m: number
    call_oi: number
    put_oi: number
    contracts: number
  }>
  gex_price_profile?: Array<{ spot: number; net_gex_m: number }>
  gex_history: GexHistoryPoint[]
  anomalies: { count: number; method: string }
  probability: OptionsProbability
  spot_source?: string | null
  warnings: string[]
  caveats: string[]
}

export type SourceQuality = 'ok' | 'stale' | 'degraded' | 'missing' | string

export interface CotMarket {
  id: string
  label: string
  cftc_market?: string
  proxy?: string
  asof?: string
  quality?: SourceQuality
  noncomm_net?: number | null
  comm_net?: number | null
  open_interest?: number | null
  noncomm_net_pct_oi?: number | null
  noncomm_net_z_1y?: number | null
  noncomm_net_pctile_1y?: number | null
  bias?: string
  lean?: 'LONG' | 'SHORT' | 'BALANCED' | 'UNKNOWN' | string
  history_weeks?: number
  source?: string
  lag_note?: string
}

export interface SecFilingsPayload {
  symbol: string
  name?: string
  cik?: number | null
  quality: SourceQuality
  asof?: string | null
  source?: string
  lag_note?: string
  counts_90d?: Record<string, number>
  filings?: {
    form: string
    filed: string
    description?: string
    accession?: string
    url?: string | null
  }[]
  edgar_company_url?: string
  error?: string
}

export interface SentimentPayload {
  generated_at: string
  disclaimer: string
  composite: {
    score: number | null
    label: string
    inputs: { name: string; value: number | null }[]
    quality: SourceQuality
  }
  vol: Record<string, unknown>
  cot: {
    quality: SourceQuality
    asof?: string | null
    source?: string
    lag_note?: string
    markets?: CotMarket[]
    errors?: string[]
  }
  finra_short: Record<string, unknown>
  options: Record<string, unknown>
  sector_flow_pointer?: Record<string, unknown>
  accuracy?: Record<string, unknown>
  symbol_filings?: SecFilingsPayload
}

export interface AnomaliesPayload {
  generated_at: string
  disclaimer: string
  price_volume: {
    quality: SourceQuality
    asof?: string | null
    source?: string
    lag_note?: string
    rows?: Record<string, unknown>[]
    n_scanned?: number
    n_flagged?: number
  }
  finra_short_extremes: Record<string, unknown>
  options_extremes: Record<string, unknown>
  sec_activity: Record<string, unknown>
  unified: Record<string, unknown>[]
  accuracy?: Record<string, unknown>
  symbol_focus?: Record<string, unknown>
}

/* ---------------------------------------------------------------- graph ----
   Repo knowledge graph (`/api/graph`), built by edge/tools/graphify_index.py.
   `available: false` is the normal state before anything has been indexed —
   it carries a `reason` and is rendered as an empty state, never as an error.
   Topology only: no coordinates. The client owns layout, so the same graph
   draws identically on every load. */

export interface GraphStats {
  n_nodes: number
  n_edges: number
  n_communities: number
  truncated: boolean
}

export interface GraphCommunity {
  id: string
  label: string
  size: number
  color_index: number
}

export interface GraphNode {
  id: string
  label: string
  community: string
  degree: number
  kind: string
  path: string | null
}

export interface GraphEdge {
  source: string
  target: string
  weight: number
  kind: string
}

export interface GraphPayload {
  available: boolean
  reason: string | null
  generated_at: string | null
  stats: GraphStats | null
  communities: GraphCommunity[]
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/* --------------------------------------------------------- factor research -
   Factor diagnostics (`/api/factors`) from edge/research/factor_diagnostics.py.
   These answer the question the repo's own README raises: the cross-sectional
   Rank IC is real but small, so WHERE does it live — in the extreme quantiles
   (cheap to hold) or spread evenly (eaten by turnover)? */

export interface IcDecayRow {
  horizon: number
  mean_ic: number | null
  ic_std: number | null
  ic_t_stat: number | null
  ic_ir: number | null
  n_periods: number
  pct_positive: number | null
}

export interface QuantileRow {
  quantile: number
  mean_return: number | null
  std_return: number | null
  sharpe: number | null
  n_obs: number
  mean_count: number | null
}

export interface QuantileTurnoverRow {
  quantile: number
  mean_turnover: number | null
  median_turnover: number | null
  n_periods: number
}

export interface FactorTearsheet {
  available: boolean
  reason: string | null
  generated_at: string | null
  source: string | null
  n_dates: number
  n_symbols: number
  execution_lag: number
  monotonicity: number | null
  ic_decay: IcDecayRow[]
  quantiles: QuantileRow[]
  quantile_turnover: QuantileTurnoverRow[]
}

export type TrajWindow = '1m' | '3m' | '6m' | '1y' | '3y' | '5y' | 'max'

export const WINDOWS: TrajWindow[] = ['1m', '3m', '6m', '1y', '3y', '5y', 'max']

/** Regime-aware multi-stream live blend — ordinal only, never trade-authorized. */
export interface AdaptiveStreamBlock {
  score: number | null
  quality: string
  components?: Record<string, number | string | null>
  reasons?: string[]
  [k: string]: unknown
}

export interface AdaptiveSignalRow {
  schema_version: string
  score_kind: 'ordinal_adaptive_blend' | string
  decision_authorized: boolean
  live_capital_authorized: boolean
  promotion_authorized?: boolean
  symbol: string
  asof: string | null
  state: string
  side: 'long' | 'short' | 'neutral' | string
  composite_score: number | null
  agreement_band: 'thin' | 'moderate' | 'strong' | 'conflicted' | string
  regime: {
    volatility_regime?: string | null
    trend_regime?: string | null
    bear_market?: boolean | null
    quality?: string
    [k: string]: unknown
  }
  streams: Record<string, AdaptiveStreamBlock>
  stream_scores: Record<string, number | null>
  weights: {
    base: Record<string, number>
    adapted: Record<string, number>
    adaptation_mode: string
    contributions?: Record<string, number>
  }
  present_streams: string[]
  reasons: string[]
  attention_rank?: number
  bar_freq?: string
  bars_per_session?: number
  n_bars?: number
  stream_performance_used?: Record<string, number | null>
  caveat?: string
}

export interface StreamHitRates {
  schema_version?: string
  score_kind?: string
  decision_authorized?: boolean
  lookback_events?: number
  min_events?: number
  events_considered?: number
  events_scored?: number
  events_skipped?: number
  stream_counts?: Record<string, number>
  stream_performance?: Record<string, number>
  asof?: string | null
  sources?: string[]
  caveat?: string
  error?: string
  quality?: string
}

export interface AdaptiveSignalPayload {
  mode: 'symbol' | 'board' | string
  symbol: string | null
  asof: string | null
  board: {
    schema_version?: string
    score_kind?: string
    decision_authorized?: boolean
    quality?: string
    asof?: string | null
    rows: AdaptiveSignalRow[]
    coverage?: Record<string, number>
    regime_histogram?: Record<string, number>
    caveat?: string
  } | null
  signal: AdaptiveSignalRow | null
  stream_hit_rates?: StreamHitRates | null
  decision_authorized: boolean
  live_capital_authorized: boolean
}

/* ----------------------------------------------------------- changepoints -
   Bayesian Online Changepoint Detection (`/api/changepoints`), implementing
   Adams & MacKay 2007 (arXiv:0710.3742) §2-3 over daily returns:
   zero-mean Gaussian observation model, Gamma(a, b) prior on the precision,
   constant hazard H = 1/lambda_gap. The endpoint serves two shapes — a
   cross-section (payload A, all symbols, offline artifact) and a per-symbol
   detail (payload B, computed on demand) carrying the run-length posterior
   matrix behind the paper's Figure 3. This is a diagnostic surface:
   break_prob says the return-generating variance just changed, not that
   anything is tradable — only the repo's own gate modules authorise that.

   AMENDMENT 1 (BOCPD_CONTRACT.md): P(r_t = 0 | x_1:t) is constant under a
   constant hazard (identically H = 1/lambda_gap, ~0.004 for lambda_gap=250)
   and carries zero information — it is not exposed. The detection statistic
   is `break_prob = P(r_t <= 5 | x_1:t)`, the posterior probability that a
   changepoint occurred within the last 5 bars (plus `break_prob_20` at a
   20-bar lookback). The paper's Fig. 3 signal is the collapse of the
   run-length ridge, which these fields summarise without the caller having
   to read the matrix. */

export interface ChangepointModel {
  observation: string
  hazard: string
  lambda_gap: number
  prior: { a: number; b: number }
  truncation_mass: number
  reference: string
}

export interface ChangepointThresholds {
  break: number
  settling: number
}

export type ChangepointRegime = 'BREAK' | 'SETTLING' | 'STABLE' | string

export interface ChangepointRow {
  symbol: string
  n_bars: number
  last_date: string
  /** P(r_t <= 5 | x_1:t) — probability a break occurred in the last 5 bars. */
  break_prob: number
  /** P(r_t <= 20 | x_1:t) — same statistic at a 20-bar lookback. */
  break_prob_20: number
  /** argmax_r P(r_t | x_1:t). */
  map_run_length: number
  /** Sum_r r * P(r_t | x_1:t). */
  expected_run_length: number
  last_break_date: string | null
  days_since_break: number | null
  /** sd of the marginal predictive (eq. 1) with the undefined-variance r=0
   *  run masked out, daily fraction. */
  predictive_vol: number
  /** Posterior mass retained after masking r=0 out of predictive_vol's
   *  mixture (~0.996 typical); null if not reported. */
  predictive_vol_defined_mass: number | null
  /** realized 20-bar sd of returns, daily fraction. */
  trailing_vol_20d: number
  vol_ratio: number | null
  last_return: number
  regime: ChangepointRegime
}

export interface ChangepointsPayload {
  available: boolean
  reason: string | null
  generated_at: string
  source: string
  asof: string
  model: ChangepointModel
  thresholds: ChangepointThresholds
  n_symbols: number
  lookback_days: number
  symbols: ChangepointRow[]
  /** Symbols the artifact attempted but could not score (optional — older
   *  artifacts may omit these). */
  n_skipped?: number
  skipped?: { symbol: string; reason: string }[]
}

export interface ChangepointSeriesPoint {
  d: string
  ret: number
  /** P(r_t <= 5 | x_1:t) — see ChangepointRow.break_prob. */
  break_prob: number
  map_run: number
  pred_vol: number
  pred_mean: number
}

/** The paper's Figure-3-bottom run-length posterior heatmap. */
export interface ChangepointRunlength {
  /** Downsampled dates, length n_cols (<= 260). */
  dates: string[]
  /** Downsampled run-length row labels, length n_rows (<= 130). */
  run_values: number[]
  n_rows: number
  n_cols: number
  /** Colour-scale floor for the clipped log10 probabilities. */
  log_floor: number
  /**
   * Row-major, rows = run lengths: matrix[i][j] is log10 P(run_values[i] |
   * x_1:dates[j]), clipped to [log_floor, 0]. null where the run length
   * exceeds bars elapsed (structurally impossible) or falls below the floor.
   */
  matrix: (number | null)[][]
}

export interface ChangepointBreak {
  date: string
  break_prob: number
  ret: number
  pred_vol_before: number
  pred_vol_after: number
}

export interface ChangepointDetail {
  available: boolean
  reason: string | null
  symbol: string
  window: string
  n_bars: number
  first_date: string
  last_date: string
  generated_at: string
  model: ChangepointModel
  thresholds: ChangepointThresholds
  series: ChangepointSeriesPoint[]
  runlength: ChangepointRunlength
  breaks: ChangepointBreak[]
  /** The exact per-symbol row from payload A, for this symbol. */
  stats: ChangepointRow | null
}

/* --------------------------------------------------- kalman constant-velocity */

export interface KalmanParams {
  q: number
  entry_z: number
  exit_z: number
  noise_days: number
  allow_short: boolean
  /** `noise_days` resolved against this series' own bar spacing. */
  noise_bars: number | null
  bars_per_day: number | null
  /** Fixed at 1 — only the ratio q/R sets the filter gain. */
  observation_variance: number
}

export interface KalmanSeriesPoint {
  d: string
  close: number | null
  /** Filtered velocity: log-price drift per bar. */
  slope: number | null
  /** slope / rolling sd(slope) — the traded statistic. */
  score: number | null
  noise: number | null
  /** Position held into this bar: 1 long, -1 short, 0 flat. */
  pos: number
}

export interface KalmanTrade {
  entry_d: string
  exit_d: string
  dir: 'long' | 'short'
  entry_px: number | null
  exit_px: number | null
  ret_pct: number | null
  bars: number
  entry_score: number | null
  exit_score: number | null
}

export interface KalmanStats {
  n_trades: number
  n_long: number
  n_short: number
  win_rate_pct: number | null
  avg_ret_pct: number | null
  median_ret_pct: number | null
  best_ret_pct: number | null
  worst_ret_pct: number | null
  compounded_pct: number | null
  avg_bars: number | null
  exposure_pct: number | null
}

export interface KalmanNow {
  date: string
  position: 'long' | 'short' | 'flat'
  score: number | null
  slope: number | null
  slope_pct_per_day: number | null
  /** The last trade was closed at the final bar by the harness, not by an
   *  exit signal — the position was still on when the data ran out. */
  forced_exit: boolean
  last_trade: KalmanTrade | null
}

export interface KalmanTrendPayload {
  available: boolean
  reason: string | null
  symbol: string
  window: string
  bars: 'daily' | '1h'
  /** Bars in the displayed window. */
  n_bars: number
  /** Bars the filter actually ran over — always the full history. */
  n_bars_full: number
  first_date: string | null
  last_date: string | null
  generated_at: string
  params: KalmanParams
  series: KalmanSeriesPoint[]
  /** Newest first, capped server-side; `n_trades` is the true total. */
  trades: KalmanTrade[]
  n_trades: number
  stats: KalmanStats | null
  now: KalmanNow | null
  decision_authorized: boolean
  caveat: string
}

export interface KalmanQuery {
  window?: TrajWindow
  q?: number
  entry_z?: number
  exit_z?: number
  noise_days?: number
  allow_short?: boolean
  bars?: 'daily' | '1h'
}

/* --------------------------------------------------- volatility-targeted trend */

export interface VolTargetParams {
  target_vol: number
  lev_cap: number
  fast_days: number
  slow_days: number
  vol_days: number
  capital: number
  fast_bars: number | null
  slow_bars: number | null
  vol_bars: number | null
  bars_per_day: number | null
}

export interface VolTargetSeriesPoint {
  d: string
  close: number | null
  ema_f: number | null
  ema_s: number | null
  ann_vol: number | null
  leverage: number | null
  pos: number
  up: boolean
}

export interface VolTargetTrade {
  entry_d: string
  exit_d: string
  dir: 'long' | 'short'
  qty: number
  entry_px: number | null
  exit_px: number | null
  ret_pct: number | null
  pnl: number | null
  notional: number | null
  leverage: number | null
  ann_vol: number | null
  bars: number
  forced_exit: boolean
}

export interface VolTargetStats {
  n_trades: number
  win_rate_pct: number | null
  avg_ret_pct: number | null
  median_ret_pct: number | null
  best_ret_pct: number | null
  worst_ret_pct: number | null
  compounded_pct: number | null
  total_pnl: number | null
  profit_factor: number | null
  avg_bars: number | null
  max_drawdown_pct: number | null
  sharpe_ratio: number | null
  exposure_pct: number | null
}

export interface VolTargetNow {
  date: string
  signal?: 'BUY' | 'SELL'
  position: 'long' | 'flat'
  up_trend: boolean
  signal_date?: string | null
  signal_px?: number | null
  signal_bars?: number
  signal_pnl_pct?: number
  ema_fast?: number | null
  ema_slow?: number | null
  ann_vol: number | null
  target_vol: number
  leverage: number | null
  lev_cap: number
  close: number | null
  target_qty: number | null
  target_notional: number | null
  forced_exit: boolean
  last_trade: VolTargetTrade | null
}

export interface VolTargetSignalItem {
  symbol: string
  available: boolean
  reason?: string | null
  signal: 'BUY' | 'SELL'
  position: 'long' | 'flat'
  up_trend: boolean
  close: number | null
  ema_fast: number | null
  ema_slow: number | null
  signal_date: string | null
  signal_px: number | null
  signal_bars: number
  signal_pnl_pct: number
  ann_vol: number | null
  target_vol: number
  leverage: number | null
  target_qty: number | null
  target_notional: number | null
  win_rate_pct?: number | null
  total_pnl?: number | null
}

export interface VolTargetSignalsPayload {
  asof: string
  target_vol: number
  lev_cap: number
  capital: number
  count: number
  signals: VolTargetSignalItem[]
}

export interface VolTargetTrendPayload {
  available: boolean
  reason: string | null
  symbol: string
  window: string
  bars: 'daily' | '1h'
  n_bars: number
  n_bars_full: number
  first_date: string | null
  last_date: string | null
  generated_at: string
  params: VolTargetParams
  series: VolTargetSeriesPoint[]
  trades: VolTargetTrade[]
  n_trades: number
  stats: VolTargetStats | null
  now: VolTargetNow | null
  plots: {
    'annualised vol'?: (number | null)[]
    leverage?: (number | null)[]
  }
  decision_authorized: boolean
  caveat: string
}

export interface VolTargetQuery {
  window?: TrajWindow
  target_vol?: number
  lev_cap?: number
  fast_days?: number
  slow_days?: number
  vol_days?: number
  capital?: number
  bars?: 'daily' | '1h'
}

/* ---------------------------------------------------------------- endpoints */

export interface MomentumCandidate {
  symbol: string
  price: number
  gap_pct: number | null
  day_change_pct: number | null
  rvol: number | null
  float_shares: number | null
  float_badge: 'optimal' | 'qualifies' | 'no' | 'unknown'
  gap_sweet_spot: boolean
  price_qualifies: boolean
  gap_qualifies: boolean
  rvol_qualifies: boolean
  pillars_met: number
}

export interface MomentumScanPayload {
  asof: string
  universe_size: number
  expected_universe_size: number
  float_coverage_pct: number
  candidates: MomentumCandidate[]
  all_candidates?: MomentumCandidate[]
}

/* ------------------------------------------------------------- flow-state -
   Latent market-state estimator for forced-flow events (`/api/flow-state`),
   built offline by tools/build_flow_state.py from daily-bar proxies only —
   there is no order-book depth/trades/quotes anywhere in this repo, so every
   "flow", "impact", or "liquidity" figure here is a descriptive proxy, not a
   causal identification. tier 0 = states/events only; tier 1 = a Phase-2
   matched-control study has been run and its own T1 criterion passed
   (bootstrap CI excludes 0 AND deflated permutation p < 0.01). `models` is
   always null and decision_authorized always false until a Phase-3
   development gate (not built yet) records a pass and raises tier to >= 2 —
   the Model/EV panel renders permanently locked below that. */

export type FlowStateName =
  'NORMAL' | 'PRESSURE' | 'SHOCK' | 'TEST' | 'CASCADE' | 'ABSORB' | 'EXHAUSTION' | 'FADE'

export interface FlowStateRow {
  symbol: string
  current_state: FlowStateName | string
  days_in_state: number
  flow_z: number | null
  persistence_5d: number | null
  amihud_z: number | null
  cs_spread: number | null
  /** Rolling OLS slope of returns on flow_z (descriptive impact proxy). */
  impact_beta?: number | null
  /** Trailing robust z of impact_beta; only positive values feed the sleeve. */
  impact_beta_z?: number | null
  /**
   * Barrier-conditioned continuation sleeve:
   * |flow_z| × max(impact_beta_z,0) × persistence × exp(−d/τ).
   * Ranking feature for continuation research — not a bottom/fade call.
   */
  continuation_score?: number | null
  /** sign(flow_z): +1 buy pressure, −1 sell pressure. */
  continuation_direction?: number | null
  /** Smooth barrier kernel exp(−d/τ) in [0,1]. */
  barrier_proximity?: number | null
  /** Distance to nearest structural barrier in ATR units. */
  dist_to_barrier_atr?: number | null
  air_pocket_up: number | null
  air_pocket_down: number | null
  next_support: number | null
  next_resistance: number | null
  /** ORDINAL rank across this run's symbols (1 = most stressed) — never a probability. */
  stress_rank: number
}

export interface FlowStateTimelinePoint {
  date: string
  state: FlowStateName | string
}

export interface FlowStateEvent {
  symbol: string
  t0: string
  direction: number
  state_path: string[]
  outcome: 'DOWN_FIRST' | 'UP_FIRST' | 'NEITHER' | 'AMBIGUOUS' | null
  time_to_hit: number | null
  mfe: number | null
  mae: number | null
}

export interface BarrierFieldNode {
  price: number | null
  mass: number | null
}

export interface AbsorptionScanRow {
  symbol: string
  price: number
  absorption_score: number
  absorption_magnitude: number
  vol_ratio: number
  imbalance: number
  signal: boolean
  signal_kind?: 'buy_absorption' | 'sell_absorption' | string | null
  flow_direction?: number | null
  reversal_direction?: number | null
  price_move?: number | null
  atr_frac?: number | null
  stall_atr?: number
  asof?: string
  [k: string]: unknown
}

export interface AbsorptionScanPayload {
  schema_version: string
  asof: string
  universe_size: number
  evaluated: number
  rows: AbsorptionScanRow[]
  gate_summary?: Record<string, unknown>
  decision_authorized: boolean
  score_kind: string
  caveats?: string[]
}

export interface AbsorptionSeriesPoint {
  t?: string
  ts?: string
  price: number
  volume: number
  signed_flow: number
  absorption_score: number
  absorption_magnitude: number
  vol_ratio: number
  imbalance: number
  signal: boolean
  signal_kind?: 'buy_absorption' | 'sell_absorption' | string | null
  flow_direction?: number | null
  reversal_direction?: number | null
  stall_atr?: number
  baseline_warming?: boolean | null
  [k: string]: unknown
}

export interface AbsorptionBacktest {
  n_trades?: number
  precision?: number | null
  roc_auc?: number | null
  pr_auc?: number | null
  win_rate?: number | null
  expectancy?: number | null
  sharpe?: number | null
  max_drawdown?: number | null
  profit_factor?: number | null
  [k: string]: unknown
}

export interface AbsorptionMatrixBin {
  index: number
  low: number
  high: number
  mid: number
  total: number
  buy: number
  sell: number
  strong_buy: number
  strong_sell: number
  delta: number
  delta_frac: number
  absorption: number
  touches: number
  rejections: number
  in_value_area: boolean
  strength: number
}

export interface AbsorptionMatrixZone {
  low: number
  high: number
  mid: number
  strength: number
  tier: string
  side: 'support' | 'resistance' | string
  volume: number
  absorption: number
  touches: number
  rejections: number
}

export interface AbsorptionMatrix {
  available: boolean
  lookback: number
  bins_used: number
  window_bars: number
  window_low: number | null
  window_high: number | null
  asof?: string
  atr?: number
  bins: AbsorptionMatrixBin[]
  poc: number | null
  vah: number | null
  val: number | null
  zones: AbsorptionMatrixZone[]
  last_print: {
    tier: 'WHALE' | 'MEDIUM' | 'SMALL' | null
    tier_rank: number
    side: 'BUY' | 'SELL' | 'MIXED' | null
    bar_delta: number
    bar_volume: number
    vol_ratio: number
  } | null
  pressure: {
    score: number
    regime: 'ACCUM' | 'DISTRIB' | 'BALANCED' | string
    imbalance: number
    cvd_bias: number
    absorption_bias: number
    absorption_side: 'SUPPORT' | 'RESISTANCE' | 'BALANCED' | string
    last_cluster_dir: number
    buy_share: number
    sell_share: number
  } | null
}

export interface AbsorptionSymbolPayload {
  available: boolean
  symbol: string
  reason?: string | null
  source?: string
  asof?: string
  decision_authorized: boolean
  series: AbsorptionSeriesPoint[]
  series_total?: number
  series_limit?: number
  series_start_index?: number | null
  series_end_index?: number | null
  series_first_ts?: string | null
  series_last_ts?: string | null
  signal_total_count: number
  signal_window_count: number
  baseline_warming_total_count: number
  baseline_warming_window_count: number
  latest?: AbsorptionSeriesPoint | null
  backtest?: AbsorptionBacktest | null
  /** Fixed-range order-flow profile over the trailing bars window — present
      when the symbol has OHLCV coverage, otherwise explicit null. */
  matrix?: AbsorptionMatrix | null
  config?: Record<string, unknown>
  caveats?: string[]
}

export interface BarrierField {
  grid: number[]
  density: number[]
  price: number | null
  nodes: BarrierFieldNode[]
  /** Today's live options-chain snapshot only, when populated — null otherwise. */
  strikes_overlay: number[] | null
}

export interface ImpactCurve {
  lags: number[]
  mean_cum_ret: (number | null)[]
  ci_lo: (number | null)[]
  ci_hi: (number | null)[]
}

export interface PhenomenonResult {
  tested: boolean
  effect: number | null
  nw_t: number | null
  boot_ci: [number | null, number | null] | null
  perm_p: number | null
  n_events: number
  n_controls: number
  grid: Record<string, unknown>[]
  prereg_id: string | null
  passed: boolean
}

export interface GateResult {
  evaluated: boolean
  passed: boolean
  checks: Record<string, unknown>
  ledger_id: string | null
}

export interface FlowStatePayload {
  available: boolean
  reason: string | null
  as_of: string | null
  tier: 0 | 1 | 2
  decision_authorized: boolean
  caveats: string[]
  states: FlowStateRow[]
  timelines: Record<string, FlowStateTimelinePoint[]>
  events: FlowStateEvent[]
  barrier_fields: Record<string, BarrierField>
  impact_curve: ImpactCurve
  phenomenon: PhenomenonResult
  gate: GateResult
  models: null
  producing_script: string
}

export interface QuoteMark {
  symbol: string
  last: number | null
  prev_close: number | null
  chg_1d_pct: number | null
  asof: string | null
  source: string
  quality: 'live' | 'local' | string
}

export interface QuotesPayload {
  asof: string
  rows: QuoteMark[]
  count: number
}

export interface SectorFlowRow {
  etf: string
  name: string
  bucket?: string
  ret_1d?: number
  ret_5d?: number
  ret_21d?: number
  rs_5d?: number
  rs_21d?: number
  flow_score?: number
}

export interface SectorWatchRow {
  symbol: string
  sector_hint: string
  etf: string
  score: number
  rs_5d: number
}

export interface SectorFlowPayload {
  asof?: string | null
  asof_bar?: string | null
  source?: string | null
  money_in?: string[]
  money_out?: string[]
  sectors_ranked?: SectorFlowRow[]
  watch_names?: SectorWatchRow[]
  market_context?: Record<string, number | boolean | string> | string
}

/* ----------------------------------------------------------------- macro ----
   Macro trader surface. Everything here is already served by existing
   endpoints; the view composes them into one cross-asset board:

   · /api/quotes — index/ETF/commodity/fx-proxy marks (SPY, QQQ, IWM, DIA,
     TLT, GLD, USO, UUP, EEM, HYG). Any ticker outside the local parquet
     universe falls back to a short-TTL yfinance pull server-side.
   · /api/cot — weekly CFTC spec positioning across ES/NQ/RTY/VX/ZN/GC/BTC.
   · /api/sentiment — vol complex (VIX, term slope, skew) + composite.
   · /api/sector-flow — rotation sleeve the equity tape sits in. */

/** Cross-asset marks grouped by sleeve for the macro board. */
export const MACRO_TAPE_SLEEVES: { sleeve: string; symbols: { sym: string; name: string }[] }[] = [
  {
    sleeve: 'Equity index',
    symbols: [
      { sym: 'SPY', name: 'S&P 500' },
      { sym: 'QQQ', name: 'Nasdaq-100' },
      { sym: 'IWM', name: 'Russell 2000' },
      { sym: 'DIA', name: 'Dow 30' },
    ],
  },
  {
    sleeve: 'Rates & credit',
    symbols: [
      { sym: 'TLT', name: '20+ Yr Treasuries' },
      { sym: 'HYG', name: 'High-yield credit' },
      { sym: 'LQD', name: 'Investment-grade credit' },
    ],
  },
  {
    sleeve: 'Real assets & FX',
    symbols: [
      { sym: 'GLD', name: 'Gold' },
      { sym: 'SLV', name: 'Silver' },
      { sym: 'USO', name: 'WTI crude' },
      { sym: 'UUP', name: 'US dollar index' },
      { sym: 'EEM', name: 'Emerging markets' },
    ],
  },
]

/** All macro tape tickers, flattened — feeds api.quotes(). */
export const MACRO_TAPE_SYMBOLS = MACRO_TAPE_SLEEVES.flatMap((s) => s.symbols.map((row) => row.sym))

/* ----------------------------------------------------------------- crypto ---
   Crypto workspace. Same existing endpoints as Macro / Kalman — no new vendor:

   · /api/quotes — Yahoo hyphenated coin marks (BTC-USD and peers). Tickers
     outside the local parquet universe fall through to a short-TTL yfinance
     pull. A missing last is missing, never a fabricated 0.
   · /api/kalman-trend — constant-velocity slope / noise on the focus coin.
     Scale-tested on ~$50k BTC; the statistic is unitless z, not dollars.
   · /api/cot — CFTC Bitcoin futures spec lean, market id `BTC`. */

export type CryptoVehicle = 'spot' | 'equity'

export const CRYPTO_COT_ID = 'BTC'
export const CRYPTO_FOCUS_DEFAULT = 'BTC-USD'

/** Coin tape grouped by vehicle so equity proxies are never labeled as spot. */
export const CRYPTO_TAPE_SLEEVES: {
  sleeve: string
  symbols: { sym: string; name: string; vehicle: CryptoVehicle }[]
}[] = [
  {
    sleeve: 'Spot Coins',
    symbols: [
      { sym: 'BTC-USD', name: 'Bitcoin', vehicle: 'spot' },
      { sym: 'ETH-USD', name: 'Ethereum', vehicle: 'spot' },
      { sym: 'SOL-USD', name: 'Solana', vehicle: 'spot' },
      { sym: 'XRP-USD', name: 'XRP', vehicle: 'spot' },
      { sym: 'DOGE-USD', name: 'Dogecoin', vehicle: 'spot' },
      { sym: 'ADA-USD', name: 'Cardano', vehicle: 'spot' },
      { sym: 'AVAX-USD', name: 'Avalanche', vehicle: 'spot' },
      { sym: 'LINK-USD', name: 'Chainlink', vehicle: 'spot' },
    ],
  },
  {
    sleeve: 'Equity Vehicles',
    symbols: [
      { sym: 'IBIT', name: 'iShares Bitcoin Trust', vehicle: 'equity' },
      { sym: 'MSTR', name: 'MicroStrategy', vehicle: 'equity' },
    ],
  },
]

/** All crypto tape tickers, flattened — feeds api.quotes(). */
export const CRYPTO_TAPE_SYMBOLS = CRYPTO_TAPE_SLEEVES.flatMap((s) =>
  s.symbols.map((row) => row.sym),
)

/** COT market rows relevant to the macro read (subset of CotMarket). */
export interface MacroCotRow {
  id: string
  label: string
  proxy?: string
  asof?: string
  noncomm_net?: number | null
  comm_net?: number | null
  open_interest?: number | null
  noncomm_net_z_1y?: number | null
  noncomm_net_pctile_1y?: number | null
  bias?: string
  lean?: 'LONG' | 'SHORT' | 'BALANCED' | 'UNKNOWN' | string
}

/** One vol-complex readout row from the sentiment payload. */
export interface MacroVolReadout {
  key: string
  value: number | null
  z_1y?: number | null
  pctile_1y?: number | null
  note?: string
}

/* ------------------------------------------------------------------ *
 * Reversal timing — GET /api/reversal, GET /api/reversal/scan
 *
 * Mirrors research/reversal_engine.py leaf-for-leaf. Every measured number
 * comes from the out-of-sample study artifact; `probability` is null unless
 * that side's model passed its gate, and `probability_reason` says why.
 * ------------------------------------------------------------------ */

export type ReversalTf = '1d' | '1h'
export type MeasuredEdge = 'helps' | 'hurts' | 'no_edge' | 'unmeasured'

export interface ReversalBar {
  t: string
  o: number | null
  h: number | null
  l: number | null
  c: number | null
  v: number | null
  rvol: number | null
  svwap: number | null
  dir: number
  flip: boolean
  poc: number | null
  val: number | null
  vah: number | null
  m_o: number | null
  m_h: number | null
  m_l: number | null
  m_c: number | null
  m_sig: number | null
  os: boolean
  ob: boolean
  reclaim: boolean
  reject: boolean
  bull_div: boolean
  bear_div: boolean
}

export interface ReversalSignal {
  key: string
  label: string
  on: boolean
  test_rate: number | null
  test_n: number | null
  test_lift: number | null
  test_lift_lo: number | null
  test_lift_hi: number | null
  measured_edge: MeasuredEdge
}

export interface ReversalTrigger {
  trigger: string
  label: string
  fired: boolean
  bars_ago: number | null
  n: number | null
  avg_r: number | null
  win_rate: number | null
  risk_atr_median: number | null
  edge_r: number | null
  edge_r_lo: number | null
  edge_r_hi: number | null
  edge_r_late: number | null
  measured_edge: MeasuredEdge
}

export interface ReversalLag {
  flips: number
  flip_lag_bars_median: number
  flip_move_atr_median: number
  cue_share: number
  cue_lag_bars_median: number | null
  cue_move_atr_median: number | null
  macd_share: number
  macd_lag_bars_median: number | null
  macd_move_atr_median: number | null
  div_share: number
  div_lag_bars_median: number | null
  div_move_atr_median: number | null
}

export interface ReversalAuc {
  auc: number
  lo: number
  hi: number
}

export interface ReversalRankTier {
  rate: number | null
  lift: number | null
  lift_lo: number | null
  lift_hi: number | null
  n: number | null
  edge: MeasuredEdge
}

export interface ReversalRank {
  score: number | null
  base_rate_test: number | null
  test_auc: ReversalAuc | null
  tiers: Record<string, ReversalRankTier>
  tier: string | null
  tier_rate: number | null
  tier_lift?: number | null
  tier_lift_lo: number | null
  tier_lift_hi?: number | null
  tier_edge: MeasuredEdge | 'below_top_tiers'
}

export interface ReversalSideRead {
  candidate: boolean
  rank: ReversalRank | null
  signals: ReversalSignal[]
  signals_on: number
  signals_on_with_edge: number
  triggers: ReversalTrigger[]
  probability: number | null
  probability_reason: string | null
  base_rate_test: number | null
  model_auc: ReversalAuc | null
  model_chosen: string | null
  drivers: { feature: string; weight: number }[] | null
  lag: ReversalLag | null
}

export interface ReversalStudyMeta {
  available: boolean
  reason?: string
  version?: number
  generated_at?: string
  symbols?: number
  fit_period?: [string, string]
  validation_period?: [string, string]
  test_period?: [string, string]
  trades_rule?: string
  model_passes?: Record<string, boolean>
}

export interface ReversalPayload {
  symbol: string
  tf: ReversalTf
  measurable: boolean
  reason?: string
  source?: string
  asof?: string
  setup?: 'bottom' | 'top' | 'none'
  missing_context?: string[]
  last?: {
    close: number | null
    atr: number | null
    svwap: number | null
    swing_dir: number
    svwap_dist_atr: number | null
    poc: number | null
    val: number | null
    vah: number | null
    poc_dist_atr: number | null
    rvol: number | null
    macd: number | null
    off_high_atr: number | null
    off_low_atr: number | null
    htf_macd: number | null
    htf_range_pos: number | null
    mkt_macd: number | null
    breadth_below: number | null
    breadth_above: number | null
    vol_regime: number | null
  }
  reads?: { bottom: ReversalSideRead; top: ReversalSideRead }
  chart?: ReversalBar[]
  study?: ReversalStudyMeta
  barrier?: { horizon_bars: number; win_atr: number; loss_atr: number; leg_atr: number }
  generated_at?: string
  error?: string
}

export interface ReversalScanRow {
  symbol: string
  setup: 'bottom' | 'top'
  asof: string
  close: number | null
  leg_atr: number | null
  svwap_dist_atr: number | null
  poc_dist_atr: number | null
  macd: number | null
  rvol: number | null
  signals_on: string[]
  triggers_fired: { trigger: string; bars_ago: number | null; measured_edge: MeasuredEdge }[]
  probability: number | null
  rank_tier: string | null
  rank_tier_rate: number | null
  rank_tier_edge: MeasuredEdge | 'below_top_tiers' | null
  rank_score: number | null
}

export interface ReversalScanPayload {
  tf: ReversalTf
  status: 'running' | 'ready' | 'error'
  done: number | null
  total: number | null
  rows: ReversalScanRow[]
  errors: number | null
  error: string | null
  universe: string | null
  market_source: string | null
  age_seconds: number | null
  study: ReversalStudyMeta
}

/* ------------------------------------------------------------------ *
 * 0DTE intraday tape — GET /api/zero-dte
 *
 * Field names here mirror the engine's payload leaf-for-leaf. They are not a
 * convenience reshape: a type that quietly renames or drops a key is how real
 * numbers end up discarded and the panel ends up captioned "not derivable".
 * ------------------------------------------------------------------ */

export interface ZeroDteBar {
  ts: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface ZeroDteInteraction {
  touches: number
  rejections: number
  closes_through: number
  bars_inside_band: number
  minutes_inside_band: number
  accept_ratio: number
  bars_since_touch: number | null
  approach_rate_per_min: number | null
  eta_minutes: number | null
  band: number
  verdict: 'accepted' | 'rejected' | 'converging' | 'diverging' | 'idle'
}

export interface ZeroDteLevel {
  kind: string
  label: string
  price: number
  distance_pts: number
  distance_pct: number | null
  direction: 'above' | 'below' | 'at_spot'
  pull: number
  components: Record<string, number>
  gex_at_strike_m: number | null
  rank: number
  note: string
  confluence: string[]
  lens_count: number
  interaction: ZeroDteInteraction | null
}

export interface ZeroDteStrikeRow {
  strike: number
  call_gex_m: number
  put_gex_m: number
  net_gex_m: number
  call_contracts: number
  put_contracts: number
}

export interface ZeroDteIntent {
  state: string
  headline: string
  gamma_state: string
  gamma_note: string
  target: { price: number; label: string; gap: number } | null
  evidence: string[]
}

export interface ZeroDteTapePayload {
  symbol: string
  measurable: boolean
  endpoint?: string
  reason?: string
  timeframe?: '1m' | '5m' | '15m'
  /** Which feed served the chain. Yahoo is the index fallback and is coarser. */
  chain_source?: 'lse' | 'yahoo'
  is_true_0dte?: boolean
  days_to_expiry?: number
  asof_utc?: string
  expiry?: string | null
  spot?: number
  session?: {
    bar_minutes: number
    bars_shown: number
    minutes_remaining: number
    /** False when these bars are not the expiry session's — no live countdown. */
    clock_is_live: boolean
    years_remaining: number
    open: number
    high: number
    low: number
    vwap: number | null
    volume: number
  }
  gamma?: {
    weight_basis: 'volume' | 'open_interest'
    flip: number | null
    state: string
    state_note: string
    tilt: number
    tilt_note: string
    above_spot_share: number
    atm_iv: number | null
    expected_move: number | null
    expected_move_note: string
    convention: string
  }
  levels: ZeroDteLevel[]
  strike_profile?: ZeroDteStrikeRow[]
  intent?: ZeroDteIntent
  quality?: {
    strikes: number
    open_interest_available: boolean
    volume_available: boolean
    total_open_interest: number
    total_volume: number
    atm_iv: number | null
    gamma_derived_rows: number
    gamma_provider_rows: number
    /** Rows whose own IV was unusable and borrowed the expiry's ATM vol. */
    iv_fallback_rows: number
  }
  warnings?: string[]
  bars?: ZeroDteBar[]
  cache?: { hit: boolean; age_seconds: number }
}

export type LiveDecisionAction = 'buy' | 'sell'

export interface DecisionTreeMetrics {
  observations: number
  trades: number
  coverage: number
  accuracy: number | null
  balanced_accuracy: number | null
  mean_net_return_bps: number | null
  cumulative_net_return_pct: number | null
  brier_score: number
}

export interface DecisionTreeFocusRow {
  symbol: string
  signal_asof: string
  session_date: string
  action: 'buy' | 'sell'
  confidence: number
  active: boolean
  entry_open: number
  exit_close: number
  actual_return_pct: number
  correct: boolean
  net_return_bps: number | null
  tree_path: string[]
  rebound_pressure: number
  rsi_14: number
}

export interface DecisionTreeBacktestPayload {
  schema_version: 'decision-tree-oos-v1'
  generated_at: string
  status: 'research_only' | 'error'
  verdict: string
  window: {
    holdout_start: string
    holdout_end: string
    training_end: string
    sessions: number
  }
  protocol: {
    signal: string
    execution: string
    target: string
    round_trip_cost_bps: number
    selection: string
    holdout_used_for_training: false
    confidence_semantics: string
    warning: string
  }
  universe: { symbols: number; training_rows: number; holdout_rows: number }
  model: {
    kind: 'causal_cart'
    parameters: { max_depth: number; min_leaf: number }
    confidence_threshold: number
    feature_count: number
    features: string[]
    top_importance: Array<{ feature: string; importance: number }>
  }
  comparison: { baseline: DecisionTreeMetrics; improved: DecisionTreeMetrics }
  daily: Array<{
    date: string
    observations: number
    trades: number
    accuracy: number | null
    mean_net_return_bps: number | null
  }>
  focus: { symbol: 'SPCX'; rows: DecisionTreeFocusRow[] }
  decision_authorized: false
  cache?: { hit: boolean; age_seconds: number }
  error?: string
}

export type KronosEvidenceStatus = 'ready' | 'missing' | 'stale' | 'error'

export interface KronosEvidenceRecord {
  source: string
  symbol: string | null
  asof_utc: string | null
  direction: 'long' | 'short' | 'neutral' | string
  forecast: {
    horizon: string | null
    point: number | null
    point_pct: number | null
    interval_80: number[] | null
    point_tag: string | null
  }
  regime: string | null
  gex: {
    regime: string | null
    call_wall: number | null
    put_wall: number | null
  }
  research_confidence: {
    kind: 'ordinal_score'
    score: number | null
    label: string | null
    selective_actionable: boolean
  }
  provenance: Record<string, unknown>
}

export interface KronosEvidencePayload {
  schema_version: 'kronos-evidence-v1'
  symbol: string
  asof_utc: string | null
  status: KronosEvidenceStatus
  evidence: KronosEvidenceRecord | null
  reason: string | null
  decision_authorized: false
}

/** Flat advisory fields accepted by POST /api/typesafe/live-decision. */
export interface LiveDecisionForecastInput {
  source: string | null
  asof_utc: string | null
  direction: string | null
  horizon: string | null
  point_pct: number | null
  interval_80: number[] | null
  confidence_kind: string | null
  confidence_score: number | null
  confidence_label: string | null
  selective_actionable: boolean
  provenance: Record<string, unknown>
}

/** Normalized advisory envelope returned with the live decision. */
export interface LiveDecisionForecastEvidence {
  status: string
  available: boolean
  reason: string | null
  source: string | null
  asof_utc: string | null
  direction: 'long' | 'short' | 'neutral' | string | null
  horizon: string | null
  point_pct: number | null
  interval_80: number[] | null
  confidence_kind: string | null
  confidence_score: number | null
  confidence_label: string | null
  selective_actionable: boolean
  provenance: Record<string, unknown>
  conflict_with_action: boolean
}

export interface LiveDecisionState {
  symbol: string
  observed_at: string
  source_status: Record<string, 'ready' | 'missing' | 'error' | string>
  options: Record<string, unknown>
  regime: Record<string, unknown>
  microstructure: Record<string, unknown>
  vpa: Record<string, unknown>
  execution_gate: Record<string, unknown>
  forecast: LiveDecisionForecastInput
  previous_decision?: {
    action: LiveDecisionAction
    consensus_score: number
    decided_at: string
  } | null
}

export interface LiveDecisionRiskAssessment {
  score: number
  label: string
  reasons: string[]
  keep_out: boolean
}

export interface LiveDecisionVpaJudgment {
  direction: 'buy' | 'sell'
  confidence: number
  probabilities?: Partial<Record<'buy' | 'sell', number>>
  claim_support: { score: number; confidence: number }
}

export interface LiveDecisionBrainModelVote {
  signal: 'bullish' | 'bearish' | 'neutral'
  score: number
  weight: number
  summary: string
}

export interface LiveDecisionBrain {
  consensus_score: number
  confluence: 'HIGH' | 'MODERATE' | 'CONTESTED' | 'BALANCED'
  stabilized: boolean
  agreeing_models: number
  total_models: number
  models: {
    options_flow: LiveDecisionBrainModelVote
    regime: LiveDecisionBrainModelVote
    microstructure: LiveDecisionBrainModelVote
    vpa: LiveDecisionBrainModelVote
  }
  rationale: string
}

export interface LiveDecisionPayload {
  schema_version: 'typesafe-live-decision-v2' | string
  symbol: string
  asof_utc: string
  observed_at: string
  engine: {
    provider: 'typesafe'
    mode: 'typesafe' | 'deterministic_fallback'
    model: string | null
    configured: boolean
    latency_ms: number
    error: string | null
  }
  action: LiveDecisionAction
  lean: 'bullish' | 'bearish' | 'neutral' | 'unknown'
  lean_confidence: number
  lean_probabilities: Partial<Record<string, number>>
  raw_action: LiveDecisionAction
  confidence: number
  probabilities: Partial<Record<'buy' | 'sell', number>>
  setup: string
  setup_confidence: number
  alignment: { score: number; confidence: number }
  timing: { score: number; confidence: number }
  risk: { score: number; confidence: number }
  blockers: string[]
  reasons: string[]
  risk_assessment?: LiveDecisionRiskAssessment
  vpa_judgment?: LiveDecisionVpaJudgment
  forecast_evidence?: LiveDecisionForecastEvidence
  stability?: {
    previous_action: LiveDecisionAction | null
    proposed_action: LiveDecisionAction
    action_changed: boolean
    flip_suppressed: boolean
    session_locked: boolean
    consensus_score: number
    reversal_threshold: number
    reason: string
  }
  brain?: LiveDecisionBrain
  source_status: Record<string, string>
  decision_authorized: false
  order?: null
  decision_model?: {
    symbol: string | null
    action: 'buy' | 'sell' | null
    confidence: number | null
    trade: boolean
    abstain: boolean
    reason: string | null
    decision_authorized: false
    order: null
  }
  notice: string
  cache: { hit: boolean; ttl_seconds: number }
}

export const api = {
  health: () => req<Health>('/api/health'),
  status: (depth?: ScanDepth) =>
    req<StatusPayload>(depth ? `/api/status?depth=${depth}` : '/api/status'),
  sectorFlow: (opts?: { force?: boolean }) =>
    req<SectorFlowPayload>(opts?.force ? '/api/sector-flow?force=1' : '/api/sector-flow'),
  quotes: (symbols: string[]) =>
    req<QuotesPayload>(
      `/api/quotes?symbols=${encodeURIComponent(
        symbols
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
          .slice(0, 40)
          .join(','),
      )}`,
    ),
  leaderboard: () => req<{ asof: string; leaderboard: LeaderboardRow[] }>('/api/leaderboard'),
  gcp: () => req<Record<string, unknown>>('/api/gcp'),
  gates: () => cachedReq<{ gates: Gate[] }>('/api/gates', 5_000),
  momentumScan: () => req<MomentumScanPayload>('/api/momentum-scan'),
  absorptionScan: (opts?: { force?: boolean }) =>
    req<AbsorptionScanPayload>(opts?.force ? '/api/absorption?force=1' : '/api/absorption'),
  absorptionSymbol: (symbol: string, opts?: { limit?: number }) => {
    const q = new URLSearchParams()
    if (opts?.limit) q.set('limit', String(opts.limit))
    const qs = q.toString()
    return req<AbsorptionSymbolPayload>(
      `/api/absorption/${encodeURIComponent(symbol.trim().toUpperCase())}${qs ? `?${qs}` : ''}`,
    )
  },
  readiness: () => cachedReq<Readiness>('/api/readiness', 5_000),
  marketClock: () => req<MarketClock>('/api/market-clock'),

  sentiment: (symbol?: string, opts?: { force?: boolean }) => {
    const q = new URLSearchParams()
    if (symbol) q.set('symbol', symbol)
    if (opts?.force) q.set('force', '1')
    const qs = q.toString()
    return req<SentimentPayload>(`/api/sentiment${qs ? `?${qs}` : ''}`)
  },

  /**
   * CFTC Commitment of Traders block (`/api/cot`). Weekly spec positioning
   * across index / vol / rates / metals / BTC futures. Cached server-side;
   * pass force to refetch from the CFTC SODA API now.
   */
  cot: (opts?: { force?: boolean }) =>
    req<{
      quality: string
      asof?: string | null
      source?: string
      lag_note?: string
      markets?: CotMarket[]
      errors?: string[]
      fetched_at?: string
    }>(opts?.force ? '/api/cot?force=1' : '/api/cot'),

  anomalies: (opts?: { limit?: number; symbol?: string }) => {
    const q = new URLSearchParams()
    if (opts?.limit) q.set('limit', String(opts.limit))
    if (opts?.symbol) q.set('symbol', opts.symbol)
    const qs = q.toString()
    return req<AnomaliesPayload>(`/api/anomalies${qs ? `?${qs}` : ''}`)
  },

  search: (q: string, limit = 25) =>
    req<{ results: SearchHit[] } | SearchHit[]>(
      `/api/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    ).then(normalizeSearch),

  trajectory: (symbol: string, window: TrajWindow = '1y', opts?: { includeQlib?: boolean }) =>
    req<Trajectory>(
      `/api/trajectory?symbol=${encodeURIComponent(symbol)}&window=${window}${opts?.includeQlib === false ? '&include_qlib=0' : ''}`,
    ),

  compare: (symbols: string[], window: TrajWindow = '1y') =>
    req<ComparePayload>(
      `/api/compare?symbols=${encodeURIComponent(symbols.join(','))}&window=${window}`,
    ),

  options: (query: OptionsQuery) => {
    const params = new URLSearchParams({
      symbol: query.symbol,
      mode: query.mode ?? 'live',
      range: query.range ?? '5d',
    })
    const optional: [string, number | string | undefined][] = [
      ['min_premium', query.minPremium],
      ['min_volume', query.minVolume],
      ['min_oi', query.minOpenInterest],
      ['max_spread', query.maxSpreadPct],
      ['min_dte', query.minDte],
      ['max_dte', query.maxDte],
      ['expiry', query.expiry],
      ['tape_limit', query.tapeLimit],
      ['from', query.dateFrom],
      ['to', query.dateTo],
    ]
    for (const [key, value] of optional) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    return req<OptionsIntelligence>(`/api/options?${params.toString()}`)
  },

  typeSafeLiveDecision: (state: LiveDecisionState) =>
    req<LiveDecisionPayload>(
      '/api/typesafe/live-decision',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
      },
      { timeoutMs: 25_000 },
    ),

  decisionTreeBacktest: (opts?: { force?: boolean }) =>
    req<DecisionTreeBacktestPayload>(
      `/api/decision-tree/backtest${opts?.force ? '?force=1' : ''}`,
      undefined,
      { timeoutMs: 30_000 },
    ),

  kronosEvidence: (symbol: string) =>
    req<KronosEvidencePayload>(`/api/kronos/evidence?symbol=${encodeURIComponent(symbol)}`),

  executionGate: (
    symbol: string,
    opts?: { direction?: 'long' | 'short'; sessionOnly?: boolean },
  ) => {
    const q = new URLSearchParams({ symbol })
    if (opts?.direction) q.set('direction', opts.direction)
    if (opts?.sessionOnly) q.set('session_only', '1')
    return req<ExecutionGatePayload>(`/api/execution-gate?${q.toString()}`)
  },

  microstructureRegime: (symbol: string, opts?: { rate?: number }) => {
    const q = new URLSearchParams({ symbol })
    if (opts?.rate != null) q.set('rate', String(opts.rate))
    return req<MicrostructureRegimeSnapshot>(`/api/microstructure-regime?${q.toString()}`)
  },

  stateEstimation: (
    symbol: string,
    opts?: {
      window?: string
      h?: number
      alpha?: number
      q?: number
      sigma_r?: number
      bars?: 'daily' | '1h'
    },
  ) => {
    const q = new URLSearchParams({ symbol })
    if (opts?.window) q.set('window', opts.window)
    if (opts?.h != null) q.set('h', String(opts.h))
    if (opts?.alpha != null) q.set('alpha', String(opts.alpha))
    if (opts?.q != null) q.set('q', String(opts.q))
    if (opts?.sigma_r != null) q.set('sigma_r', String(opts.sigma_r))
    if (opts?.bars) q.set('bars', opts.bars)
    return req<StateEstimationPayload>(`/api/state-estimation?${q.toString()}`)
  },

  anchoredVwap: (symbol: string, opts?: { window?: string; bars?: 'daily' | '1h' }) => {
    const q = new URLSearchParams({ symbol })
    if (opts?.window) q.set('window', opts.window)
    if (opts?.bars) q.set('bars', opts.bars)
    return req<AnchoredVwapPayload>(`/api/anchored-vwap?${q.toString()}`)
  },

  systematicSignals: (
    symbol: string,
    opts?: {
      window?: string
      h?: number
      alpha?: number
      breakout_z?: number
      exhaustion_z?: number
      bars?: 'daily' | '1h'
    },
  ) => {
    const q = new URLSearchParams({ symbol })
    if (opts?.window) q.set('window', opts.window)
    if (opts?.h != null) q.set('h', String(opts.h))
    if (opts?.alpha != null) q.set('alpha', String(opts.alpha))
    if (opts?.breakout_z != null) q.set('breakout_z', String(opts.breakout_z))
    if (opts?.exhaustion_z != null) q.set('exhaustion_z', String(opts.exhaustion_z))
    if (opts?.bars) q.set('bars', opts.bars)
    return req<SystematicSignalsPayload>(`/api/systematic-execution/signals?${q.toString()}`)
  },

  systematicBacktest: (
    symbol: string,
    opts?: {
      window?: string
      capital?: number
      risk_pct?: number
      slippage_bps?: number
      bars?: 'daily' | '1h'
    },
  ) => {
    const q = new URLSearchParams({ symbol })
    if (opts?.window) q.set('window', opts.window)
    if (opts?.capital != null) q.set('capital', String(opts.capital))
    if (opts?.risk_pct != null) q.set('risk_pct', String(opts.risk_pct))
    if (opts?.slippage_bps != null) q.set('slippage_bps', String(opts.slippage_bps))
    if (opts?.bars) q.set('bars', opts.bars)
    return req<BacktestTearsheet>(`/api/systematic-execution/backtest?${q.toString()}`)
  },

  /**
   * Triggers a live OI capture for one symbol (`/api/options/backfill_oi`) so
   * a symbol with no cached open-interest snapshot can resolve out of the
   * "unmeasured" state without a manual `tools/backfill_option_oi.py` run.
   * Takes several seconds (live yfinance fetch) — callers should show a
   * loading state and refresh `options()`/`optionsBoard()` on success.
   */
  backfillOptionOi: (symbol: string, opts?: { maxDte?: number }) => {
    const q = new URLSearchParams({ symbol })
    if (opts?.maxDte != null) q.set('max_dte', String(opts.maxDte))
    return req<{
      status: 'ok'
      symbol: string
      asof: string
      contracts: number
      with_oi: number
    }>(`/api/options/backfill_oi?${q.toString()}`, { method: 'POST' })
  },

  /**
   * Conviction board (`/api/options/board`): pulls live option chains for the
   * top-ranked names the active scan produced, so structure is visible for the
   * candidates the desk actually surfaced instead of only for a hand-typed
   * ticker. Selection is ordinal — see `selection_basis` on every row.
   *
   * Pass `force` to bypass the 5-minute server cache and refetch chains live.
   */
  optionsBoard: (opts?: {
    limit?: number
    depth?: 'quick' | 'deep'
    requireLiveFlow?: boolean
    force?: boolean
  }) => {
    const q = new URLSearchParams()
    if (opts?.limit != null) q.set('limit', String(opts.limit))
    if (opts?.depth) q.set('depth', opts.depth)
    if (opts?.requireLiveFlow) q.set('require_live_flow', '1')
    if (opts?.force) q.set('force', '1')
    const qs = q.toString()
    return req<OptionsBoard>(`/api/options/board${qs ? `?${qs}` : ''}`)
  },

  /**
   * Dealer-gamma regime breadth across a fixed index + sector universe.
   * Backed by GET /api/gamma/regime.
   */
  gammaRegime: (opts?: { force?: boolean; trend?: boolean }) => {
    const q = new URLSearchParams({ universe: 'core' })
    if (opts?.force) q.set('force', '1')
    if (opts?.trend) q.set('trend', '1')
    return req<RegimeBreadthPayload>(`/api/gamma/regime?${q.toString()}`)
  },

  /**
   * Vanna mechanics board (`/api/vanna`): Black-Scholes vanna flow by strike
   * and expiry plus the FOMC event clock. A 404 from this route means the
   * underlier has no chain snapshot — the view renders the explicit
   * "chain unavailable" state, so do not swallow ApiError here.
   */
  vanna: (symbol: string) =>
    req<VannaPayload>(`/api/vanna?symbol=${encodeURIComponent(symbol.trim().toUpperCase())}`),

  /**
   * Pre-trade gamma reads (`/api/gamma/resistance`): call resistance, absolute
   * gamma, zero gamma, and nearby support. A 404 means no chain. A 200 with
   * measurable false means the chain is there and the reads are withheld.
   */
  gammaResistance: (symbol: string, maxDte: number) =>
    req<GammaResistancePayload>(gammaResistancePath(symbol, maxDte)),

  /**
   * Net gamma drift (`/api/gamma/drift`): intraday call vs put gamma traded at
   * the walls, sampled from the live chain. Each poll may append one sample.
   */
  gammaDrift: (symbol: string, maxDte: number) =>
    req<GammaDriftPayload>(gammaDriftPath(symbol, maxDte)),

  /**
   * Live options panel (`/api/live-options`): the gamma reads, the levels to
   * watch, and whether the chart agrees. A 404 means no chain. The payload
   * never authorizes an order.
   */
  liveOptions: (symbol: string, maxDte: number) =>
    req<LiveOptionsPayload>(liveOptionsPath(symbol, maxDte)),

  /**
   * Unified Layer 3 Market Regime, Calibrated Confidence, and Dynamic Explainability.
   * Backed by GET /api/market-regime.
   */
  marketRegime: (
    symbol: string,
    force = false,
    opts?: { rate?: number; maxDte?: number; bars?: 'daily' | '1h' },
  ): Promise<MarketRegimePayload> => {
    const sym = symbol.trim().toUpperCase()
    const q = new URLSearchParams({ symbol: sym })
    if (force) q.set('force', '1')
    if (opts?.rate != null) q.set('rate', String(opts.rate))
    if (opts?.maxDte != null) q.set('max_dte', String(opts.maxDte))
    if (opts?.bars != null) q.set('bars', opts.bars)
    const path = `/api/market-regime?${q.toString()}`
    // The first compute after server start prices chains and builds the full
    // model stack and can take 60-75s; the default 30s timeout would abort
    // that first request and leave the regime panels showing "unmeasured"
    // until the next poll.
    const slowReqOpts = { timeoutMs: 90_000 }
    if (force) {
      return req<MarketRegimePayload>(path, undefined, slowReqOpts)
    }
    return cachedReq<MarketRegimePayload>(path, 15_000, undefined, slowReqOpts)
  },

  /** Standalone market-wide options-flow window (one live LSE request). */
  optionsCalculator: (opts: {
    strategy?: 'long_call' | 'long_put' | 'long_straddle' | 'custom' | string
    spot: number
    strike?: number
    dte?: number
    expiry?: string
    vol?: number
    rate?: number
    premium?: number
    debit?: number
    quantity?: number
    legs?: Array<{ right: 'call' | 'put'; strike: number; quantity: number; premium: number }>
  }) => {
    const q = new URLSearchParams()
    q.set('strategy', String(opts.strategy || 'long_call'))
    q.set('spot', String(opts.spot))
    if (opts.strike != null) q.set('strike', String(opts.strike))
    if (opts.dte != null) q.set('dte', String(opts.dte))
    if (opts.expiry) q.set('expiry', opts.expiry)
    if (opts.vol != null) q.set('vol', String(opts.vol))
    if (opts.rate != null) q.set('rate', String(opts.rate))
    if (opts.premium != null) q.set('premium', String(opts.premium))
    if (opts.debit != null) q.set('debit', String(opts.debit))
    if (opts.quantity != null) q.set('quantity', String(opts.quantity))
    if (opts.legs?.length) q.set('legs', JSON.stringify(opts.legs))
    return req<{
      strategy: string
      spot: number
      greeks: { delta: number; gamma: number; theta: number; vega: number; theo: number }
      pnl_at_expiry: Array<{ spot: number; pnl: number }>
      legs: Array<Record<string, unknown>>
      decision_authorized: false
    }>(`/api/options-calculator?${q.toString()}`)
  },

  flowTape: (opts: {
    symbol: string
    from?: string
    to?: string
    minPremium?: number
    limit?: number
  }) => {
    const q = new URLSearchParams()
    q.set('symbol', opts.symbol)
    if (opts.from) q.set('from', opts.from)
    if (opts.to) q.set('to', opts.to)
    if (opts.minPremium != null) q.set('min_premium', String(opts.minPremium))
    if (opts.limit != null) q.set('limit', String(opts.limit))
    return req<{
      symbol: string
      from: string | null
      to: string | null
      tape: MarketFlowPrint[]
      print_count: number
      feed_status: string
      source: string
      warnings: string[]
      decision_authorized: false
    }>(`/api/flow-tape?${q.toString()}`)
  },

  unusualFlow: (opts?: {
    limit?: number
    minPremium?: number
    force?: boolean
    symbol?: string
  }) => {
    const q = new URLSearchParams()
    if (opts?.limit != null) q.set('limit', String(opts.limit))
    if (opts?.minPremium != null) q.set('min_premium', String(opts.minPremium))
    if (opts?.force) q.set('force', '1')
    if (opts?.symbol) q.set('symbol', opts.symbol)
    const qs = q.toString()
    return req<UnusualFlowPayload>(`/api/unusual-flow${qs ? `?${qs}` : ''}`)
  },

  /**
   * Live opportunities (`/api/options/opportunities`): composite board+flow
   * ranking, z-blended per symbol. Ordinal only — see `caveats`.
   *
   * Pass `force` to bypass the server cache and recompute now.
   */
  liveOpportunities: (opts?: { limit?: number; force?: boolean }) => {
    const q = new URLSearchParams()
    if (opts?.limit != null) q.set('limit', String(opts.limit))
    if (opts?.force) {
      q.set('force', '1')
      clearApiCache('/api/options/opportunities')
    }
    const qs = q.toString()
    // Cold recombination of board + vault flow can exceed the default 30s
    // abort; a timeout leaves the Setups tab on 0 names until the next poll.
    return req<LiveOpportunities>(`/api/options/opportunities${qs ? `?${qs}` : ''}`, undefined, {
      timeoutMs: 90_000,
    })
  },

  /**
   * Dedicated Setups path. With a symbol it performs one exact, short-cached
   * chain read for the Flow drawer; without one it returns the cached union.
   */
  flowSuggestions: (opts?: { limit?: number; force?: boolean; symbol?: string }) => {
    const q = new URLSearchParams()
    if (opts?.limit != null) q.set('limit', String(opts.limit))
    if (opts?.force) {
      q.set('force', '1')
      clearApiCache('/api/options/suggest')
    }
    if (opts?.symbol) q.set('symbol', opts.symbol.trim().toUpperCase())
    const qs = q.toString()
    return req<LiveOpportunities>(`/api/options/suggest${qs ? `?${qs}` : ''}`, undefined, {
      timeoutMs: 90_000,
    })
  },

  /** Genetic evolution lab (research-only artifacts under runs/ga/). */
  ga: (runId?: string) =>
    req<GaPayload>(runId ? `/api/ga?run_id=${encodeURIComponent(runId)}` : '/api/ga'),

  /** Repo knowledge graph. `maxNodes` caps what the browser has to lay out. */
  graph: (maxNodes = 400) => req<GraphPayload>(`/api/graph?max_nodes=${maxNodes}`),

  /** Factor diagnostics — IC decay, quantile spread, turnover by quantile. */
  factors: () => req<FactorTearsheet>('/api/factors'),

  /** BOCPD cross-section — every symbol's run-length posterior summary. */
  changepoints: () => req<ChangepointsPayload>('/api/changepoints'),

  /** BOCPD single-symbol detail — series, run-length matrix, breaks. */
  changepointDetail: (symbol: string, window: TrajWindow = '1y') =>
    req<ChangepointDetail>(
      `/api/changepoints?symbol=${encodeURIComponent(symbol)}&window=${window}`,
    ),

  /** Kalman constant-velocity trend for one symbol. The filter always runs
   *  over full history; `window` slices the returned series only. */
  kalmanTrend: (symbol: string, opts: KalmanQuery = {}) => {
    const q = new URLSearchParams({ symbol })
    if (opts.window) q.set('window', opts.window)
    if (opts.q != null) q.set('q', String(opts.q))
    if (opts.entry_z != null) q.set('entry_z', String(opts.entry_z))
    if (opts.exit_z != null) q.set('exit_z', String(opts.exit_z))
    if (opts.noise_days != null) q.set('noise_days', String(opts.noise_days))
    if (opts.allow_short != null) q.set('allow_short', opts.allow_short ? '1' : '0')
    if (opts.bars) q.set('bars', opts.bars)
    return req<KalmanTrendPayload>(`/api/kalman-trend?${q.toString()}`)
  },

  /** Volatility-targeted trend following for one symbol. */
  volTargetTrend: (symbol: string, opts: VolTargetQuery = {}) => {
    const q = new URLSearchParams({ symbol })
    if (opts.window) q.set('window', opts.window)
    if (opts.target_vol != null) q.set('target_vol', String(opts.target_vol))
    if (opts.lev_cap != null) q.set('lev_cap', String(opts.lev_cap))
    if (opts.fast_days != null) q.set('fast_days', String(opts.fast_days))
    if (opts.slow_days != null) q.set('slow_days', String(opts.slow_days))
    if (opts.vol_days != null) q.set('vol_days', String(opts.vol_days))
    if (opts.capital != null) q.set('capital', String(opts.capital))
    if (opts.bars) q.set('bars', opts.bars)
    return req<VolTargetTrendPayload>(`/api/vol-target-trend?${q.toString()}`)
  },

  /** Volatility-targeted trend signals for a watchlist / multi-symbol list. */
  volTargetSignals: (symbols: string[], opts: VolTargetQuery = {}) => {
    const q = new URLSearchParams()
    if (symbols.length > 0) q.set('symbols', symbols.join(','))
    if (opts.target_vol != null) q.set('target_vol', String(opts.target_vol))
    if (opts.lev_cap != null) q.set('lev_cap', String(opts.lev_cap))
    if (opts.fast_days != null) q.set('fast_days', String(opts.fast_days))
    if (opts.slow_days != null) q.set('slow_days', String(opts.slow_days))
    if (opts.vol_days != null) q.set('vol_days', String(opts.vol_days))
    if (opts.capital != null) q.set('capital', String(opts.capital))
    if (opts.bars) q.set('bars', opts.bars)
    return req<VolTargetSignalsPayload>(`/api/vol-target-trend/signals?${q.toString()}`)
  },

  /** Latent flow-state cross-section — offline artifact, tier-gated panels. */
  flowState: () => req<FlowStatePayload>('/api/flow-state'),

  /** Live multi-stream adaptive blend (regime weights + optional online soft reweight). */
  adaptiveSignal: (opts?: { symbol?: string; limit?: number }) => {
    const q = new URLSearchParams()
    if (opts?.symbol) q.set('symbol', opts.symbol)
    if (opts?.limit != null) q.set('limit', String(opts.limit))
    const qs = q.toString()
    return req<AdaptiveSignalPayload>(`/api/adaptive-signal${qs ? `?${qs}` : ''}`)
  },

  /** Fintel key presence probe — never returns the secret. */
  fintelStatus: () => req<FintelStatusPayload>('/api/fintel/status'),

  /** Polled Fintel market boards (squeeze / SI / calendars). */
  fintelStream: (opts?: {
    squeezeLimit?: number
    shortInterestLimit?: number
    force?: boolean
  }) => {
    const q = new URLSearchParams()
    if (opts?.squeezeLimit != null) q.set('squeeze_limit', String(opts.squeezeLimit))
    if (opts?.shortInterestLimit != null)
      q.set('short_interest_limit', String(opts.shortInterestLimit))
    if (opts?.force) q.set('force', '1')
    const qs = q.toString()
    return req<FintelStreamPayload>(`/api/fintel/stream${qs ? `?${qs}` : ''}`)
  },

  /** Per-symbol Fintel intel bundle for analysis. Default depth=core (quota-light). */
  fintelIntel: (
    symbol: string,
    opts?: { country?: string; force?: boolean; depth?: 'core' | 'full' },
  ) => {
    const q = new URLSearchParams({ symbol, depth: opts?.depth ?? 'core' })
    if (opts?.country) q.set('country', opts.country)
    if (opts?.force) q.set('force', '1')
    return req<FintelIntelPayload>(`/api/fintel/intel?${q.toString()}`)
  },

  fintelSearch: (q: string, opts?: { limit?: number; country?: string }) => {
    const params = new URLSearchParams({ q })
    if (opts?.limit != null) params.set('limit', String(opts.limit))
    if (opts?.country) params.set('country', opts.country)
    return req<FintelSearchPayload>(`/api/fintel/search?${params.toString()}`)
  },

  analyze: (symbol: string) =>
    req<Record<string, unknown>>(`/api/analyze?symbol=${encodeURIComponent(symbol)}`),

  triggerScan: (depth: ScanDepth = 'quick') =>
    req<ScanJobPayload>(`/api/trigger_scan?depth=${depth}`, { method: 'POST' }),

  scanStatus: (jobId?: string) =>
    req<ScanJobPayload>(`/api/scan_status${jobId ? `?job_id=${encodeURIComponent(jobId)}` : ''}`),

  plays: () => req<PlaysPayload>('/api/plays'),

  playsRun: (account?: number) =>
    req<PlaysJobPayload>(
      `/api/plays/run${account != null ? `?account=${encodeURIComponent(String(account))}` : ''}`,
      { method: 'POST' },
    ),

  playsStatus: (jobId?: string) =>
    req<PlaysJobPayload>(`/api/plays/status${jobId ? `?job_id=${encodeURIComponent(jobId)}` : ''}`),

  /** QuiverQuant-style stock financials & intelligence endpoints */
  financials: (symbol: string, period: 'quarterly' | 'annual' = 'quarterly') =>
    cachedReq<FinancialsPayload>(
      `/api/financials?symbol=${encodeURIComponent(symbol)}&period=${period}`,
      30_000,
    ),

  companyProfile: (symbol: string) =>
    cachedReq<CompanyProfilePayload>(
      `/api/company-profile?symbol=${encodeURIComponent(symbol)}`,
      30_000,
    ),

  insiders: (symbol: string) =>
    cachedReq<InsidersIntelligencePayload>(
      `/api/insiders?symbol=${encodeURIComponent(symbol)}`,
      30_000,
    ),

  government: (symbol: string) =>
    cachedReq<GovernmentPayload>(`/api/government?symbol=${encodeURIComponent(symbol)}`, 30_000),

  ownership: (symbol: string) =>
    cachedReq<OwnershipPayload>(`/api/ownership?symbol=${encodeURIComponent(symbol)}`, 30_000),

  /** Supply chain & thematic beneficiary propagation engine */
  supplyChain: (opts?: {
    symbol?: string
    theme?: string
    depth?: number
    mode?: 'dedicated' | 'intertwined'
    force?: boolean
  }) => {
    const q = new URLSearchParams()
    if (opts?.symbol) q.set('symbol', opts.symbol.trim().toUpperCase())
    if (opts?.theme) q.set('theme', opts.theme)
    if (opts?.depth != null) q.set('depth', String(opts.depth))
    if (opts?.mode) q.set('mode', opts.mode)
    if (opts?.force) q.set('force', '1')
    const qs = q.toString()
    return req<SupplyChainPayload>(`/api/supply-chain${qs ? `?${qs}` : ''}`)
  },

  supplyChainThemes: () =>
    cachedReq<{ themes: SupplyChainThemeSummary[] }>('/api/supply-chain/themes', 60_000),

  /**
   * Price attractors and market regime telemetry endpoint (`/api/price-attractors`).
   * Computes multi-factor price magnet levels, gravitational pull scores,
   * and active volatility/flow market regime telemetry with in-flight request
   * coalescing and LRU memory caching.
   */
  /**
   * Same-day (or nearest) expiry magnets read against the real intraday bars.
   * `tf` is the bar size; the engine reports which expiry it actually found
   * and whether that expiry is genuinely today.
   */
  /** Reversal timing read: chart stack + measured signals for one symbol. */
  reversal: (symbol: string, opts?: { tf?: ReversalTf; force?: boolean }) => {
    const q = new URLSearchParams({ symbol: symbol.trim().toUpperCase(), tf: opts?.tf ?? '1d' })
    if (opts?.force) q.set('force', '1')
    return req<ReversalPayload>(`/api/reversal?${q.toString()}`, undefined, { timeoutMs: 60_000 })
  },

  /** Universe scan for symbols in a qualifying leg; runs as a background job. */
  reversalScan: (opts?: { tf?: ReversalTf; force?: boolean }) => {
    const q = new URLSearchParams({ tf: opts?.tf ?? '1d' })
    if (opts?.force) q.set('force', '1')
    return req<ReversalScanPayload>(`/api/reversal/scan?${q.toString()}`)
  },

  zeroDte: (symbol: string, opts?: { tf?: '1m' | '5m' | '15m'; force?: boolean }) => {
    const q = new URLSearchParams({ symbol: symbol.trim().toUpperCase() })
    if (opts?.tf) q.set('tf', opts.tf)
    if (opts?.force) q.set('force', '1')
    return req<ZeroDteTapePayload>(`/api/zero-dte?${q.toString()}`)
  },

  priceAttractors: (symbol: string, force?: boolean) => {
    const sym = symbol.trim().toUpperCase()
    const path = `/api/price-attractors?symbol=${encodeURIComponent(sym)}${force ? '&force=1' : ''}`
    if (force) {
      return req<PriceDrawTelemetryPayload>(path)
    }
    return cachedReq<PriceDrawTelemetryPayload>(path, 15_000)
  },

  /**
   * Volume-price analysis endpoints
   */
  vpaAnalyze: (payload: VpaAnalyzeRequest) =>
    req<VpaAnalysisResult>('/api/vpa/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  vpaCodex: () => cachedReq<VpaCodexPayload>('/api/vpa/codex', 300_000),
  vpaSamples: () => cachedReq<{ samples: VpaSampleMeta[] }>('/api/vpa/samples', 300_000),
  /**
   * Capability report (contract §4): which timeframes are actually backed by
   * bars on disk, and whether chart vision has credentials. The VPA view builds
   * its timeframe dropdown from this instead of a hardcoded array, so an
   * unbacked timeframe renders disabled with its reason rather than silently
   * serving daily bars under a 15m label.
   */
  vpaHealth: (symbol?: string) =>
    cachedReq<VpaHealthPayload>(
      symbol
        ? `/api/vpa/health?symbol=${encodeURIComponent(symbol.trim().toUpperCase())}`
        : '/api/vpa/health',
      120_000,
    ),

  /**
   * Auction Market Theory (AMT) Endpoints
   */
  amtAnalyze: (symbol: string, timeframe?: string, lookback?: number) => {
    const sym = symbol.trim().toUpperCase()
    const q = new URLSearchParams({ symbol: sym })
    if (timeframe) q.set('timeframe', timeframe)
    if (lookback != null) q.set('lookback', String(lookback))
    return cachedReq<AmtAnalysisResult>(`/api/amt/analyze?${q.toString()}`, 60_000)
  },
  /**
   * Capability report: which timeframes are actually backed by bars on disk.
   * The AMT view builds its timeframe dropdown from this instead of a
   * hardcoded array, so an unbacked timeframe renders disabled with its
   * reason rather than silently serving a different one.
   */
  amtHealth: (symbol?: string) =>
    cachedReq<AmtHealthPayload>(
      symbol
        ? `/api/amt/health?symbol=${encodeURIComponent(symbol.trim().toUpperCase())}`
        : '/api/amt/health',
      120_000,
    ),
  amtPlaybook: () => cachedReq<AmtPlaybookPayload>('/api/amt/playbook', 300_000),

  /**
   * Liquidity map: inferred stop pools, sweeps, bias and stops beyond the pool
   * (docs/LIQUIDITY_TAB_CONTRACT.md). 25s TTL sits under the tab's 30s GO LIVE
   * poll so every live tick reaches the backend's own 30s cache.
   * Anchors, when both are present, override `range` server-side.
   */
  liquidityAnalyze: (
    symbol: string,
    timeframe?: string,
    range?: string,
    anchors?: LiquidityAnchors | null,
  ) => {
    const q = new URLSearchParams({ symbol: symbol.trim().toUpperCase() })
    if (timeframe) q.set('timeframe', timeframe)
    if (range) q.set('range', range)
    if (anchors?.anchor_start && anchors?.anchor_end) {
      q.set('anchor_start', anchors.anchor_start)
      q.set('anchor_end', anchors.anchor_end)
    }
    return cachedReq<LiquidityAnalysisResult>(`/api/liquidity/analyze?${q.toString()}`, 25_000)
  },
  liquidityThresholds: () =>
    cachedReq<LiquidityThresholdsPayload>('/api/liquidity/thresholds', 300_000),
}

/* ---------------------------------------------------------------- fintel ----
   Proxied Fintel Public Data API. Key lives only in edge/.env as FINTEL_API_KEY
   and is sent server-side as X-API-KEY. Never trade-authorized. */

export interface FintelStatusPayload {
  provider: string
  base_url: string
  configured: boolean
  auth_header: string
  env_var: string
  key_setup_url: string
  docs_url: string
  decision_authorized: boolean
  live_capital_authorized: boolean
  hint: string
}

export interface FintelStreamPayload {
  available: boolean
  configured?: boolean
  provider?: string
  generated_at?: string
  boards?: Record<string, unknown>
  errors?: Record<string, string>
  error?: string
  error_kind?: 'auth' | 'quota' | string
  quota_exceeded?: boolean
  poll_hint_seconds?: number
  caveat?: string
  decision_authorized?: boolean
  live_capital_authorized?: boolean
}

export interface FintelAnalysis {
  headline: string
  notes: string[]
  metrics: Record<string, number | string | null | undefined>
  attention_score: number
}

export interface FintelIntelPayload {
  available: boolean
  configured?: boolean
  provider?: string
  symbol?: string
  country?: string
  depth?: string
  generated_at?: string
  blocks?: Record<string, unknown>
  errors?: Record<string, string>
  analysis?: FintelAnalysis
  error?: string
  error_kind?: 'auth' | 'quota' | string
  quota_exceeded?: boolean
  hint?: string
  caveat?: string
  decision_authorized?: boolean
  live_capital_authorized?: boolean
}

export interface FintelSearchPayload {
  available: boolean
  configured?: boolean
  query?: string
  results: Record<string, unknown>[]
  error?: string
  generated_at?: string
}

/* -------------------------------------------------------- financials & stock intel ---- */

export interface StatementRow {
  key: string
  label: string
  values: Array<number | null>
  indent?: number
  is_bold?: boolean
  is_header?: boolean
  is_total?: boolean
  format?: 'currency' | 'pct' | 'ratio' | 'compact' | string
}

export interface StatementTable {
  rows: StatementRow[]
}

export interface RevenueSegment {
  segment: string
  revenue: number
  pct: number
  growth_yoy?: number
  /** Period end of the reported fact, e.g. "2025-09-27". */
  period_end?: string | null
}

export interface RevenueGeography {
  region: string
  revenue: number
  pct: number
}

export interface RevenueBreakdown {
  by_segment: RevenueSegment[]
  by_geography: RevenueGeography[]
  /** Product/service split when the filer reports one (same row shape as segments). */
  by_product?: RevenueSegment[]
  /** Filing the facts came from, e.g. "10-K" or "10-Q". */
  filing_form?: string | null
  /** Filing date of the source document, e.g. "2025-10-31". */
  filing_date?: string | null
}

export interface ModelForecast {
  predicted_price?: number | null
  forecast_score?: number | null
  gearing_up_towards?: string | null
  status?: 'ok' | 'missing' | 'stale' | string
  label?: string | null
  horizon?: string | null
  decision_authorized?: boolean
  live_capital_authorized?: boolean
  features_used?: string[]
  observed_feature_count?: number
  feature_count_total?: number
  spot_used?: number | null
  spot_source?: string | null
  lookthrough_growth?: number | null
  sustainable_growth?: number | null
  /** Total simple return implied by the mark over the look-through horizon. */
  expected_return?: number | null
  annualized_return?: number | null
  /** Required return the annualised figure has to clear. Rises with leverage. */
  cost_of_equity?: number | null
  excess_annualized_return?: number | null
  /** Horizon log-return dispersion behind the 10th/90th scenario band. */
  scenario_sigma?: number | null
  timeframe?: string | null
  timeframe_months?: number | null
  factors?: Array<{
    key?: string
    label?: string
    value?: number | null
    display?: string | null
    tone?: string | null
  }>
  cases?: {
    bear?: { price?: number | null; label?: string | null; thesis?: string | null }
    base?: { price?: number | null; label?: string | null; thesis?: string | null }
    bull?: { price?: number | null; label?: string | null; thesis?: string | null }
  }
}

export interface FinancialRatios {
  market_cap?: number | null
  current_price?: number | null
  enterprise_value?: number | null
  pe_trailing?: number | null
  pe_forward?: number | null
  ps_trailing?: number | null
  pb_trailing?: number | null
  ev_ebitda?: number | null
  ev_revenue?: number | null
  debt_to_equity?: number | null
  current_ratio?: number | null
  quick_ratio?: number | null
  roe?: number | null
  roa?: number | null
  gross_margin?: number | null
  operating_margin?: number | null
  net_margin?: number | null
  revenue_growth_yoy?: number | null
  earnings_growth_yoy?: number | null
  free_cash_flow?: number | null
  operating_cash_flow?: number | null
}

export interface FinancialsPayload {
  symbol: string
  period_type: 'quarterly' | 'annual'
  periods: string[]
  income_statement: StatementTable
  balance_sheet: StatementTable
  cash_flow: StatementTable
  revenue_breakdown: RevenueBreakdown
  ratios: FinancialRatios
  model_forecast?: ModelForecast
  source?: string
  asof?: string
}

export interface CompanyAbout {
  name: string
  description: string
  address?: string
  city?: string
  state?: string
  country?: string
  website?: string
  sector?: string
  industry?: string
  employees?: number
  market_cap?: number
  beta?: number | null
  fifty_two_week_high?: number | null
  fifty_two_week_low?: number | null
  currency?: string
}

export interface CompanyOfficer {
  name: string
  title: string
  age?: number | null
  total_pay?: number | null
  exercised_value?: number | null
  year_born?: number | null
}

export interface CompensationRow {
  name: string
  role: string
  salary?: number | null
  bonus?: number | null
  stock_awards?: number | null
  total_compensation?: number | null
  year?: string | null
}

export interface ExecutiveCompensation {
  highest_paid_name?: string | null
  highest_paid_total?: number | null
  median_employee_pay?: number | null
  ceo_pay_ratio?: number | null
  year?: string | null
  rows: CompensationRow[]
}

export interface AnalystUpgradeDowngrade {
  date: string
  firm: string
  analyst?: string
  action: string
  from_grade?: string
  to_grade?: string
  current: string
  previous: string
  target?: number | null
  prior_target?: number | null
  target_action?: string | null
}

export interface AnalystEstimate {
  date?: string
  firm: string
  action?: string
  current?: string
  previous?: string
  target?: number | null
  prior_target?: number | null
  target_action?: string | null
  vs_mark_pct?: number | null
  hit?: boolean | null
}

export interface StockForecast {
  consensus_rating?: string | null
  recommendation_mean?: number | null
  recommendation_key?: string | null
  analyst_count?: number | null
  target_price_high?: number | null
  target_price_median?: number | null
  target_price_mean?: number | null
  target_price_low?: number | null
  current_price?: number | null
  upside_pct?: number | null
  recommendations?: {
    strong_buy?: number
    buy?: number
    hold?: number
    sell?: number
    strong_sell?: number
    underperform?: number
  } | null
  upgrades_downgrades: AnalystUpgradeDowngrade[]
  estimates?: AnalystEstimate[]
  estimates_hit?: number | null
  estimates_open?: number | null
}

export interface SmartScore {
  score: number
  rating: string
  components: {
    momentum: number
    insider_activity: number
    institutional_flow: number
    analyst_sentiment: number
    financial_health: number
  }
}

export interface BullBearCase {
  bulls_say: string[]
  bears_say: string[]
  last_updated: string
}

export interface CompanyProfilePayload {
  symbol: string
  about: CompanyAbout
  officers: CompanyOfficer[]
  compensation: ExecutiveCompensation
  forecast: StockForecast
  smart_score: SmartScore
  bull_bear: BullBearCase
  model_forecast?: ModelForecast
  source?: string
  asof?: string
}

export interface InsiderTransaction {
  date: string
  insider_name: string
  relationship: string
  transaction_type: 'Purchase' | 'Sale' | 'Option Exercise' | string
  shares: number
  price?: number | null
  value?: number | null
  shares_held_after?: number | null
  direct_indirect?: string
  filing_date?: string
  sec_form_url?: string
}

export interface QuarterlyNetInsider {
  quarter: string
  net_shares: number
  buy_volume: number
  sell_volume: number
  net_volume: number
  transaction_count: number
}

export interface InsiderStrategyMetrics {
  name: string
  description: string
  backtest_start_date: string
  cagr: number
  return_30d: number
  return_1y: number
  max_drawdown: number
  beta: number
  alpha: number
  sharpe: number
  win_rate: number
  avg_win: number
  avg_loss: number
  annual_volatility?: number
  annual_std_dev?: number
  info_ratio?: number
  treynor?: number
  total_trades: number
}

export interface InsidersIntelligencePayload {
  symbol: string
  summary: {
    net_shares_90d: number
    buy_volume_usd: number
    sell_volume_usd: number
    net_volume_usd: number
    total_transactions: number
    buy_count: number
    sell_count: number
  }
  transactions: InsiderTransaction[]
  quarterly_net: QuarterlyNetInsider[]
  /**
   * Absent unless a real backtest produced it. The backend used to return a
   * fixed set of invented performance figures here (identical for every
   * symbol), so consumers must treat this as optional and render nothing
   * rather than fall back to a placeholder.
   */
  strategy?: InsiderStrategyMetrics
  /** False when the upstream provider returned no insider rows for the symbol. */
  available?: boolean
  /** Why the payload is empty, when `available` is false. */
  reason?: string | null
  source?: string
  asof?: string
}

export interface CongressTrade {
  politician_name: string
  party: 'Democrat' | 'Republican' | string
  chamber: 'House' | 'Senate' | string
  state: string
  transaction_date: string
  filing_date: string
  type: 'Purchase' | 'Sale' | string
  amount_range: string
  asset_description: string
  source_url?: string
}

export interface LobbyingFiling {
  amount: number
  date: string
  issue: string
  description: string
  registrant: string
}

export interface LobbyingSpendQuarter {
  quarter: string
  amount: number
  date: string
}

export interface LobbyingIntelligence {
  estimated_quarterly_spend: number
  total_spend_annual: number
  history: LobbyingSpendQuarter[]
  filings: LobbyingFiling[]
}

export interface GovernmentContract {
  agency: string
  date: string
  amount: number
  contract_type: string
  description: string
}

export interface PatentRecord {
  patent_number: string
  title: string
  grant_date: string
  abstract: string
  inventor?: string
}

export interface GovernmentPayload {
  symbol: string
  congress: CongressTrade[]
  lobbying: LobbyingIntelligence
  contracts: GovernmentContract[]
  patents: PatentRecord[]
  /**
   * False when no congressional-disclosure, lobbying, federal-contract or
   * patent feed is configured. These lists used to be filled with invented
   * records -- including trades attributed to real, named members of Congress
   * -- so an empty list is now the correct, expected result and the UI must
   * say the source is not connected rather than claim none were found.
   */
  available?: boolean
  /** Operator-facing explanation rendered in the empty states. */
  reason?: string | null
  source?: string
  asof?: string
}

export interface OwnershipBreakdown {
  institutional_pct: number | null
  insider_pct: number | null
  retail_float_pct: number | null
  shares_outstanding: number | null
  float_shares: number | null
}

export interface TopInstitutionalHolder {
  holder: string
  shares: number | null
  date_reported: string | null
  pct_out: number | null
  value: number | null
  /** Last-quarter position % change (1.2 = +1.2%). Never % of outstanding. */
  change_pct?: number | null
  change_shares?: number | null
  change_label?: string | null
}

export interface TopFundHolder {
  holder: string
  shares: number | null
  date_reported: string | null
  pct_out: number | null
  value: number | null
  change_pct?: number | null
  change_shares?: number | null
  change_label?: string | null
}

export interface ShortInterestMetrics {
  shares_short: number | null
  short_pct_of_float?: number | null
  days_to_cover?: number | null
  shares_short_prior_month?: number | null
}

export interface OwnershipPayload {
  symbol: string
  breakdown: OwnershipBreakdown
  top_institutions: TopInstitutionalHolder[]
  top_funds: TopFundHolder[]
  /** Yahoo/13F reported institution count; may exceed named top_institutions. */
  institutions_count?: number | null
  short_interest: ShortInterestMetrics
  source?: string
  asof?: string
}

/* --------------------------------------------------------- supply chain ----
   Multi-tier supply chain knowledge graph, extracted 10-K / transcript evidence,
   and quant-fundamental beneficiary elasticity models. Inspired by OpenPlanter. */

export type SupplyTier =
  'mega_driver' | 'tier1_supplier' | 'tier2_supplier' | 'horizontal_enabler' | 'downstream_customer'

export type RelationshipType =
  | 'supplies_to'
  | 'purchases_from'
  | 'co_dependent'
  | 'technology_partner'
  | 'infrastructure_enabler'
  | 'peer'

export interface ChainEvidence {
  source_type: 'earnings_transcript' | 'sec_10k' | 'sec_10q' | 'guidance_press'
  filing_date: string
  period: string
  speaker?: string
  /** Quoted text — null when the citation references a real filing but no quote is asserted. */
  quote: string | null
  context: string
  confidence: number | null
}

export interface BeneficiaryMetrics {
  elasticity_score: number | null
  capex_sensitivity: number | null
  revenue_concentration_pct: number | null
  operating_leverage: number | null
  forward_pe: number | null
  peg_ratio: number | null
  gross_margin_trend: 'expanding' | 'stable' | 'contracting' | null
  yoy_revenue_growth: number | null
  next_earnings_date: string | null
  flow_sentiment_score: number | null
  options_skew: string | null
}

export interface SupplyChainNode {
  symbol: string
  name: string
  sector: string
  sub_industry: string
  tier: SupplyTier
  /** Null when no live or curated market cap exists for the symbol. */
  market_cap_billions: number | null
  metrics: BeneficiaryMetrics
  evidence: ChainEvidence[]
  is_focus?: boolean
}

export interface SupplyChainEdge {
  id: string
  source: string
  target: string
  relationship: RelationshipType
  strength: number
  supply_category: string
  annual_contract_value_est_m?: number
  evidence_count: number
}

export interface CatalystTimelineEvent {
  date: string
  event: string
  impacted_tickers: string[]
}

export interface RelatedTheme {
  id: string
  theme_name: string
  shared_tickers: string[]
}

export interface ThematicSummary {
  theme_name: string
  capex_catalyst_narrative: string
  total_ecosystem_market_cap_b: number
  top_beneficiaries: string[]
  catalyst_timeline: CatalystTimelineEvent[]
  related_themes?: RelatedTheme[]
}

export interface ThematicBridge {
  id: string
  theme_name: string
  role?: string
  shared_tickers?: string[]
}

export interface SupplyChainPayload {
  asof: string
  query: { symbol?: string; theme?: string; depth: number; mode?: 'dedicated' | 'intertwined' }
  focal_entity: SupplyChainNode
  nodes: SupplyChainNode[]
  edges: SupplyChainEdge[]
  thematic_summary: ThematicSummary
  thematic_bridges?: ThematicBridge[]
}

export interface SupplyChainThemeSummary {
  id: string
  theme_name: string
  description: string
  default_focus: string
  total_ecosystem_market_cap_b: number
  node_count: number
  top_beneficiaries: string[]
  catalyst_timeline: CatalystTimelineEvent[]
}

/** The server may return a bare array or a wrapped object; accept both. */
function normalizeSearch(r: { results: SearchHit[] } | SearchHit[]): SearchHit[] {
  return Array.isArray(r) ? r : (r.results ?? [])
}

/* ------------------------------------------------------------------ Daily plays */

export interface PlaysOptionLeg {
  side: string
  right: string
  occ_symbol: string
  underlying: string
  expiry: string
  dte: number
  strike: number
  multiplier: number
  /** Missing NBBO halves stay missing; the engine never substitutes prices. */
  bid: number | null
  ask: number | null
  mid: number | null
  spread_pct: number | null
  volume: number
  open_interest: number
  /** Snapshot capture time from the cached chain — never the run clock. */
  quote_asof_utc: string | null
  provider: string
  iv?: number | null
  delta?: number | null
  gamma?: number | null
  theta?: number | null
  charm?: number | null
}

export interface PlaysConfidence {
  state: 'ENTER' | 'WATCH' | 'ABSTAIN' | string
  confidence_kind: string
  evidence_grade: string
  model_probability: number | null
  calibrated_probability: number | null
  calibration_version: string | null
  probability_target: string | null
  horizon_days: number | null
  entry_threshold: number | null
  threshold_version: string | null
  model_artifact_sha256: string | null
  promotion_authorized: boolean
  reasons: string[]
  failed_checks: string[]
}

export interface PlaysDecision {
  play_id: string
  symbol: string
  side: string
  strategy: string
  state: 'ENTER' | 'WATCH' | 'ABSTAIN' | string
  rank: number
  thesis: string[]
  invalidation: string[]
  entry: {
    limit_reference: number
    underlying_reference: number
    quote_asof_utc: string
    max_quote_age_seconds: number
  }
  legs: PlaysOptionLeg[]
  risk: {
    account: number
    max_loss_dollars: number
    max_loss_pct: number
    contracts: number
    reward_risk_reference: number | null
  }
  confidence: PlaysConfidence
  evidence: Record<string, unknown>
  freshness: Record<string, unknown>
  provenance: Record<string, unknown>
}

export interface PlaysScanScope {
  sector_books_scored: number
  targeted_count: number
  model_covered_count: number
  model_domain_supported: number
  successfully_scanned_candidates: number
  directional_setups: number
  /** Technical-screen sleeve counts (pullback engine runs). */
  bounce_setups?: number
  breakdown_setups?: number
  chain_requests: number | null
  chain_snapshots: number | null
  flow_activity_requested: number
  flow_activity_observed: number
}

export interface PlaysMarketMap {
  asof?: string | null
  asof_bar?: string | null
  source?: string | null
  money_in?: Array<Record<string, unknown>>
  money_out?: Array<Record<string, unknown>>
  rotation?: Record<string, unknown>
  [k: string]: unknown
}

export interface PlaysPayload {
  available: boolean
  reason?: string
  run_id?: string
  requested_for?: string
  asof_utc?: string
  market_session?: string
  mode?: string
  account?: number
  config_hash?: string
  /** Set when the pullback technical-screen engine produced this run. */
  engine?: string | null
  engine_version?: string | null
  warnings?: string[]
  status?: 'COMPLETE' | 'NO_PLAY' | string
  market_map?: PlaysMarketMap
  scan_scope?: PlaysScanScope
  flow_activity?: Record<string, unknown>
  plays?: PlaysDecision[]
  watchlist?: PlaysDecision[]
  rejections?: PlaysDecision[]
  research_board?: Array<Record<string, unknown>>
  decision_blockers?: string[]
  advisory_evidence_warnings?: string[]
  execution_health_warnings?: string[]
}

export type PlaysJobState = 'queued' | 'running' | 'completed' | 'failed'
export interface PlaysJob {
  id: string
  state: PlaysJobState
  stage: string
  progress: number
  message: string
  started_at: string | null
  updated_at: string | null
  elapsed_seconds: number
  error: string | null
  result?: {
    status: 'ok'
    message: string
    asof?: string
    data: PlaysPayload
  }
}
export interface PlaysJobPayload {
  status: PlaysJobState | 'idle' | 'missing'
  message: string
  job: PlaysJob | null
}
