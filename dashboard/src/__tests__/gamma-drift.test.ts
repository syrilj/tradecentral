/**
 * Net gamma drift: path, labels, headline, and the two components rendered
 * through SSR (the repo's pattern; no DOM environment is configured).
 */
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import GammaDriftChart from '@/components/GammaDriftChart.vue'
import GammaWallVerdict from '@/components/GammaWallVerdict.vue'
import {
  driftHeadline,
  driftReasonCopy,
  gammaDriftPath,
  leanLabel,
  wallStateLabel,
  wallStateTone,
  type DriftPoint,
  type GammaDriftPayload,
  type WallDrift,
  type WallState,
} from '@/gammaDrift'

function pt(i: number, o: Partial<DriftPoint> = {}): DriftPoint {
  return {
    t: new Date(Date.UTC(2026, 10, 25, 14, 30 + i)).toISOString(),
    spot: 500 + i * 0.2,
    book_net_m: 10,
    call_flow_m: 1.5,
    put_flow_m: -0.5,
    cum_net_m: i * 1.0 - 0.5,
    call_wall_cum_m: i * 0.3,
    put_wall_cum_m: -i * 0.2,
    opening: i === 0,
    ...o,
  }
}

function wall(o: Partial<WallDrift> = {}): WallDrift {
  return {
    side: 'put',
    level: 495,
    zone_lo: 494,
    zone_hi: 496,
    oi_gamma_m: 20,
    engaged: true,
    distance_pct: -0.01,
    window_call_m: 3,
    window_put_m: -1,
    window_net_m: 2,
    build_share: 0.1,
    activity_share: 0.2,
    state: 'hold',
    lean: null,
    lean_reason: null,
    net_gamma_at_wall_m: null,
    sentence: 'Calls are building at the put wall.',
    ...o,
  }
}

function payload(series: DriftPoint[], o: Partial<GammaDriftPayload> = {}): GammaDriftPayload {
  return {
    symbol: 'SPY',
    max_dte: 7,
    session_date: '2026-11-25',
    source: 'lse_live',
    delayed: false,
    asof: '2026-11-25T14:35:00Z',
    spot: 500,
    measurable: true,
    reason: null,
    zero_gamma: 499,
    walls: { call: wall({ side: 'call', level: 505 }), put: wall() },
    series,
    strike_flow: [],
    window_minutes: 15,
    thresholds: { engage_pct: 0.003, build_share: 0.02, activity_share: 0.05 },
    warnings: [],
    method: 'test',
    ...o,
  }
}

async function render(component: object, props: Record<string, unknown>): Promise<string> {
  const app = createSSRApp({ render: () => h(component, props) })
  return (await renderToString(app)).replace(/<!--[\s\S]*?-->/g, '')
}

describe('helpers', () => {
  it('builds the drift path with a clean symbol and normalized horizon', () => {
    expect(gammaDriftPath('spy', 7)).toBe('/api/gamma/drift?symbol=SPY&max_dte=7')
    expect(gammaDriftPath(' q$qq ', 12)).toBe('/api/gamma/drift?symbol=QQQ&max_dte=365')
  })

  it('labels and tones every wall state', () => {
    const expected: Record<WallState, [string, string]> = {
      hold: ['Holding', 'call'],
      fail: ['Failing', 'put'],
      undecided: ['Undecided', 'flip'],
      broken: ['Broken', 'dim'],
      unmeasured: ['Unmeasured', 'dim'],
    }
    for (const [state, [label, tone]] of Object.entries(expected)) {
      expect(wallStateLabel(state as WallState)).toBe(label)
      expect(wallStateTone(state as WallState)).toBe(tone)
    }
  })

  it('labels leans and reasons, with a fallback', () => {
    expect(leanLabel('hold')).toBe('Leans hold')
    expect(leanLabel('break')).toBe('Leans break')
    expect(leanLabel(null)).toBe('—')
    for (const code of ['spot_missing', 'chain_unavailable', 'no_walls', 'unmeasured', 'open_interest_unavailable']) {
      expect(driftReasonCopy(code)).not.toBe(driftReasonCopy('nope'))
    }
    expect(driftReasonCopy(null)).toBe('This read is withheld.')
  })

  it('headline: null for empty, signed value for one or many points', () => {
    expect(driftHeadline(payload([]))).toMatchObject({ value: null, tone: 'dim' })
    expect(driftHeadline(payload([], { reason: 'spot_missing' })).sub).toBe(driftReasonCopy('spot_missing'))
    const one = driftHeadline(payload([pt(0, { cum_net_m: 2.5 })]))
    expect(one).toMatchObject({ value: '+$2.5M', tone: 'call' })
    expect(one.sub).toContain('1 sample')
    const many = driftHeadline(payload([pt(0), pt(1), pt(2, { cum_net_m: -3 })]))
    expect(many).toMatchObject({ value: '-$3.0M', tone: 'put' })
    expect(many.sub).toContain('3 samples')
  })
})

describe('GammaDriftChart', () => {
  it('renders nothing for a null payload', async () => {
    expect((await render(GammaDriftChart, { payload: null })).trim()).toBe('')
  })

  it('shows the waiting state for zero points and never draws a path', async () => {
    const html = await render(GammaDriftChart, { payload: payload([]) })
    expect(html).toContain('Waiting for the first live sample')
    expect(html).not.toContain('drift-path')
  })

  it('shows the single point as text for one sample', async () => {
    const html = await render(GammaDriftChart, { payload: payload([pt(0)]) })
    expect(html).toContain('Drift needs two samples; next sample in ~15s')
    expect(html).toContain('$500.00')
    expect(html).not.toContain('drift-path')
  })

  it('draws the drift path, opening dot and pill for two or more points', async () => {
    const html = await render(GammaDriftChart, { payload: payload([pt(0), pt(1), pt(2)]) })
    expect(html).toMatch(/<path d="M[^"]+" class="drift-line"/)
    expect(html).toContain('volume since the open, one lump')
    expect(html).toContain('LIVE')
    const delayed = await render(GammaDriftChart, {
      payload: payload([pt(0), pt(1)], { delayed: true }),
    })
    expect(delayed).toContain('DELAYED')
  })

  it('pins a far wall to the edge with an arrow instead of stretching the axis', async () => {
    const far = payload([pt(0), pt(1)], {
      walls: { call: wall({ side: 'call', level: 560 }), put: null },
    })
    const html = await render(GammaDriftChart, { payload: far })
    expect(html).toContain('Call $560.00 ↑')
  })
})

describe('GammaWallVerdict', () => {
  const cases: [WallState, string][] = [
    ['hold', 'Holding'],
    ['fail', 'Failing'],
    ['undecided', 'Undecided'],
    ['broken', 'Broken'],
  ]

  it.each(cases)('renders the %s state', async (state, label) => {
    const html = await render(GammaWallVerdict, {
      wall: wall({ state }),
      side: 'put',
      windowMinutes: 15,
    })
    expect(html).toContain(label)
    expect(html).toContain('Heuristic')
    expect(html).toContain('last 15 min')
  })

  it('shows the tie-breaker row only when undecided', async () => {
    const undecided = await render(GammaWallVerdict, {
      wall: wall({
        state: 'undecided',
        lean: 'break',
        lean_reason: 'Standing book is short gamma at the wall.',
        net_gamma_at_wall_m: -4.2,
      }),
      side: 'put',
      windowMinutes: 15,
    })
    expect(undecided).toContain('Tie-breaker · standing book')
    expect(undecided).toContain('Leans break')
    expect(undecided).toContain('-$4.2M')
    for (const state of ['hold', 'fail', 'broken'] as const) {
      const html = await render(GammaWallVerdict, {
        wall: wall({ state }),
        side: 'put',
        windowMinutes: 15,
      })
      expect(html).not.toContain('Tie-breaker')
    }
  })

  it('renders an em dash card with a reason when the wall is missing', async () => {
    const html = await render(GammaWallVerdict, { wall: null, side: 'call', windowMinutes: 15 })
    expect(html).toContain('—')
    expect(html).toContain('No call wall was located')
    expect(html).not.toContain('Tie-breaker')
  })

  it('renders a dash, not zero, for a missing build share', async () => {
    const html = await render(GammaWallVerdict, {
      wall: wall({ build_share: null }),
      side: 'put',
      windowMinutes: 15,
    })
    expect(html).toMatch(/data-testid="verdict-build"[^>]*>—</)
  })
})
