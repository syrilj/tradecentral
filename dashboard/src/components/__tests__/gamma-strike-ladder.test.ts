import { describe, it, expect } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import GammaStrikeLadder from '../GammaStrikeLadder.vue'
import type { GammaStrikeRow } from '@/gammaResistance'

function row(strike: number, call: number, put: number): GammaStrikeRow {
  return {
    strike,
    call_gex_m: call,
    put_gex_m: put,
    net_gex_m: call + put,
    abs_gex_m: call - put,
    call_oi: 1000,
    put_oi: 800,
  }
}

// Ascending, as `ladderRows` returns them.
const rows = [row(595, 5, -40), row(600, 20, -15), row(605, 45, -6)]

async function render(props: Record<string, unknown>): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(GammaStrikeLadder as object, props) }))
}

const base = { rows, spot: 601.5, callLevel: 605, supportLevel: 595 }

describe('GammaStrikeLadder', () => {
  it('renders nothing for empty rows', async () => {
    const html = await render({ ...base, rows: [] })
    expect(html).not.toContain('gamma-ladder')
  })

  it('lists strikes highest first', async () => {
    const html = await render(base)
    expect(html).toContain('data-testid="gamma-ladder"')
    const strikes = [
      ...html.matchAll(/data-testid="gamma-ladder-row"[^>]*data-strike="([\d.]+)"/g),
    ].map((m) => Number(m[1]))
    expect(strikes).toEqual([605, 600, 595])
  })

  it('draws flow bars only when flow is supplied', async () => {
    expect(await render(base)).not.toContain('gamma-flow-')
    expect(await render(base)).not.toContain("Today's volume")
    const html = await render({
      ...base,
      flow: [{ strike: 600, call_m: 4, put_m: -2 }],
    })
    expect(html).toContain('gamma-flow-call')
    expect(html).toContain('gamma-flow-put')
    expect(html).toContain('Today&#39;s volume')
    // Only the strike with flow gets bars.
    expect(html.match(/gamma-flow-call/g)).toHaveLength(1)
  })

  it('renders markers for spot, zero gamma and walls, interpolated between strikes', async () => {
    const html = await render({ ...base, putWall: 595, zeroGamma: 598.25 })
    for (const key of ['spot', 'zero', 'call', 'put', 'support']) {
      expect(html).toContain(`gamma-marker-${key}`)
    }
    expect(html).toContain('Spot $601.50')
    expect(html).toContain('Zero γ $598.25')
  })

  it('omits markers that are missing or outside the strike range', async () => {
    const html = await render({ ...base, spot: null, supportLevel: null, zeroGamma: 700 })
    expect(html).not.toContain('gamma-marker-spot')
    expect(html).not.toContain('gamma-marker-zero')
    expect(html).not.toContain('gamma-marker-support')
    expect(html).toContain('gamma-marker-call')
  })

  it('summarizes the chart in an aria-label', async () => {
    const html = await render({ ...base, putWall: 595 })
    expect(html).toContain('role="img"')
    expect(html).toContain('Gamma by strike, 3 strikes')
    expect(html).toContain('call wall $605.00')
    expect(html).toContain('put wall $595.00')
  })
})
