<script setup lang="ts">
/**
 * Gamma profile for the pre-trade gamma screen. Highest strike at the top so
 * it reads like a price chart. Put gamma sits left of the spine, call gamma
 * right, bar length on a square-root scale so small nodes stay visible. Net
 * gamma is a thin profile over the bars; today's traded gamma (when supplied)
 * is a brighter inner bar on the same scale. Missing inputs draw nothing.
 * This is not the options-page GEX chart.
 */
import { computed, ref } from 'vue'
import type { GammaStrikeRow } from '@/gammaResistance'
import { niceTicks } from '@/charts'
import { useChartSize } from '@/composables/useChartSize'
import { num, optGex, optSignedGex, usd } from '@/format'

interface FlowRow {
  strike: number
  call_m: number
  put_m: number
}

const props = withDefaults(
  defineProps<{
    rows: GammaStrikeRow[]
    spot: number | null
    callLevel: number | null
    supportLevel: number | null
    putWall?: number | null
    zeroGamma?: number | null
    flow?: FlowRow[] | null
  }>(),
  { putWall: null, zeroGamma: null, flow: null },
)

const hostRef = ref<HTMLDivElement | null>(null)
const { W } = useChartSize(hostRef, { minW: 340, minH: 120, fallbackW: 720, fallbackH: 120 })

const hoverIdx = ref<number | null>(null)

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

// Descending: highest strike first (top of the chart).
const sorted = computed(() =>
  props.rows.filter((r) => finite(r.strike)).sort((a, b) => b.strike - a.strike),
)

const flowByStrike = computed(() => {
  const map = new Map<number, FlowRow>()
  for (const f of props.flow ?? []) if (finite(f.strike)) map.set(f.strike, f)
  return map
})
const hasFlow = computed(() => sorted.value.some((r) => flowByStrike.value.has(r.strike)))

const rowH = computed(() =>
  Math.max(16, Math.min(22, Math.floor(900 / Math.max(1, sorted.value.length)))),
)
const padT = 10
const padB = 22
const H = computed(() => padT + sorted.value.length * rowH.value + padB)

const narrow = computed(() => W.value < 480)
const padL = computed(() => (narrow.value ? 46 : 56))
const gutterR = computed(() => (narrow.value ? 94 : 108))
const plotR = computed(() => W.value - gutterR.value)
const spineX = computed(() => padL.value + (plotR.value - padL.value) / 2)
const half = computed(() => (plotR.value - padL.value) / 2 - 4)

const peak = computed(() => {
  let max = 0
  for (const r of sorted.value) {
    if (finite(r.call_gex_m)) max = Math.max(max, Math.abs(r.call_gex_m))
    if (finite(r.put_gex_m)) max = Math.max(max, Math.abs(r.put_gex_m))
    const f = flowByStrike.value.get(r.strike)
    if (f) {
      if (finite(f.call_m)) max = Math.max(max, Math.abs(f.call_m))
      if (finite(f.put_m)) max = Math.max(max, Math.abs(f.put_m))
    }
  }
  return max
})

function len(v: number | null | undefined): number {
  if (!finite(v) || !(peak.value > 0)) return 0
  return Math.sqrt(Math.min(1, Math.abs(v) / peak.value)) * half.value
}

const rowY = (i: number): number => padT + i * rowH.value
const rowMid = (i: number): number => rowY(i) + rowH.value / 2

/** Bar growing from the spine with a rounded outer end and a flat inner end. */
function barPath(side: 1 | -1, length: number, y: number, h: number): string {
  if (length <= 0) return ''
  const r = Math.min(3, h / 2, length)
  const x0 = spineX.value
  const x1 = x0 + side * length
  const s = side
  return [
    `M ${x0} ${y}`,
    `H ${x1 - s * r}`,
    `A ${r} ${r} 0 0 ${s > 0 ? 1 : 0} ${x1} ${y + r}`,
    `V ${y + h - r}`,
    `A ${r} ${r} 0 0 ${s > 0 ? 1 : 0} ${x1 - s * r} ${y + h}`,
    `H ${x0}`,
    'Z',
  ].join(' ')
}

const barH = computed(() => Math.max(8, rowH.value - 8))
const flowH = computed(() => Math.max(3, Math.round(barH.value * 0.4)))

interface BarRow {
  row: GammaStrikeRow
  i: number
  callLen: number
  putLen: number
  callPath: string
  putPath: string
  flowCallPath: string
  flowPutPath: string
  hasFlow: boolean
}

const bars = computed<BarRow[]>(() =>
  sorted.value.map((row, i) => {
    const by = rowMid(i) - barH.value / 2
    const fy = rowMid(i) - flowH.value / 2
    const callLen = len(row.call_gex_m)
    const putLen = len(row.put_gex_m)
    const f = flowByStrike.value.get(row.strike)
    return {
      row,
      i,
      callLen,
      putLen,
      callPath: barPath(1, callLen, by, barH.value),
      putPath: barPath(-1, putLen, by, barH.value),
      flowCallPath: f ? barPath(1, len(f.call_m), fy, flowH.value) : '',
      flowPutPath: f ? barPath(-1, len(f.put_m), fy, flowH.value) : '',
      hasFlow: !!f,
    }
  }),
)

// Inline value labels on the few largest bars only.
const inlineLabels = computed(() => {
  const cand: { key: string; i: number; side: 1 | -1; value: number; length: number }[] = []
  sorted.value.forEach((r, i) => {
    if (finite(r.call_gex_m) && r.call_gex_m !== 0)
      cand.push({ key: `c${i}`, i, side: 1, value: r.call_gex_m, length: len(r.call_gex_m) })
    if (finite(r.put_gex_m) && r.put_gex_m !== 0)
      cand.push({ key: `p${i}`, i, side: -1, value: r.put_gex_m, length: len(r.put_gex_m) })
  })
  cand.sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
  return cand.slice(0, 4).map((c) => {
    const inside = c.length > half.value - 52
    const x = spineX.value + c.side * (inside ? c.length - 5 : c.length + 4)
    const anchor = inside ? (c.side > 0 ? 'end' : 'start') : c.side > 0 ? 'start' : 'end'
    return { key: c.key, x, y: rowMid(c.i) + 3.5, anchor, inside, text: optGex(c.value) }
  })
})

// Net gamma profile: same signed square-root scale as the bars, smoothed.
const netPoints = computed(() =>
  sorted.value
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => finite(r.net_gex_m))
    .map(({ r, i }) => ({
      x: spineX.value + Math.sign(r.net_gex_m) * len(r.net_gex_m),
      y: rowMid(i),
    })),
)

const netPath = computed(() => {
  const p = netPoints.value
  if (p.length < 2) return ''
  let d = `M ${p[0].x.toFixed(1)} ${p[0].y.toFixed(1)}`
  for (let k = 0; k < p.length - 1; k += 1) {
    const p0 = p[k - 1] ?? p[k]
    const p1 = p[k]
    const p2 = p[k + 1]
    const p3 = p[k + 2] ?? p2
    const c1x = p1.x + (p2.x - p0.x) / 6
    const c1y = p1.y + (p2.y - p0.y) / 6
    const c2x = p2.x - (p3.x - p1.x) / 6
    const c2y = p2.y - (p3.y - p1.y) / 6
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }
  return d
})

/** Y for a price level, interpolated between the two strikes that bracket it. */
function yForLevel(level: number | null | undefined): number | null {
  const s = sorted.value
  if (!finite(level) || !s.length) return null
  if (level > s[0].strike || level < s[s.length - 1].strike) return null
  for (let i = 0; i < s.length; i += 1) {
    if (s[i].strike === level) return rowMid(i)
    if (i < s.length - 1 && level < s[i].strike && level > s[i + 1].strike) {
      const t = (s[i].strike - level) / (s[i].strike - s[i + 1].strike)
      return rowMid(i) + t * (rowMid(i + 1) - rowMid(i))
    }
  }
  return null
}

interface Marker {
  key: string
  label: string
  level: number
  y: number
  labelY: number
  color: string
  dash: string | null
  width: number
  pill: boolean
}

const LABEL_GAP = 14

const markers = computed<Marker[]>(() => {
  const defs: Omit<Marker, 'y' | 'labelY'>[] = []
  const add = (
    key: string,
    label: string,
    level: number | null | undefined,
    color: string,
    dash: string | null,
    width: number,
    pill = false,
  ) => {
    if (finite(level)) defs.push({ key, label, level, color, dash, width, pill })
  }
  add('spot', 'Spot', props.spot, 'var(--ink)', null, 1.5, true)
  add('zero', 'Zero γ', props.zeroGamma, 'var(--warn)', '5 3', 1.25)
  add('call', 'Call wall', props.callLevel, 'var(--call)', null, 1.25)
  add('put', 'Put wall', props.putWall, 'var(--put)', null, 1.25)
  add('support', 'Support', props.supportLevel, 'var(--put)', '1.5 3', 1.25)

  const placed = defs
    .map((d) => ({ ...d, y: yForLevel(d.level) }))
    .filter((d): d is Omit<Marker, 'labelY'> => d.y != null)
    .sort((a, b) => a.y - b.y)
    .map((d) => ({ ...d, labelY: d.y }))

  // Push labels apart top-down, then pull back up if the last one overflows.
  const top = padT + 6
  const bottom = padT + sorted.value.length * rowH.value - 6
  for (let k = 0; k < placed.length; k += 1) {
    const min = k === 0 ? top : placed[k - 1].labelY + LABEL_GAP
    if (placed[k].labelY < min) placed[k].labelY = min
  }
  for (let k = placed.length - 1; k >= 0; k -= 1) {
    const max = k === placed.length - 1 ? bottom : placed[k + 1].labelY - LABEL_GAP
    if (placed[k].labelY > max) placed[k].labelY = max
  }
  return placed
})

const strikeDp = computed(() => (sorted.value.every((r) => Number.isInteger(r.strike)) ? 0 : 2))

const axisTicks = computed(() => {
  if (!(peak.value > 0)) return []
  return niceTicks(0, peak.value, 3)
    .filter((t) => t > 0 && t <= peak.value)
    .map((t) => ({ t, dx: Math.sqrt(t / peak.value) * half.value }))
})

const ariaLabel = computed(() => {
  const bits = [`Gamma by strike, ${sorted.value.length} strikes`]
  if (finite(props.spot)) bits.push(`spot ${usd(props.spot)}`)
  if (finite(props.callLevel)) bits.push(`call wall ${usd(props.callLevel)}`)
  if (finite(props.putWall)) bits.push(`put wall ${usd(props.putWall)}`)
  if (finite(props.supportLevel)) bits.push(`support ${usd(props.supportLevel)}`)
  if (finite(props.zeroGamma)) bits.push(`zero gamma ${usd(props.zeroGamma)}`)
  return bits.join(', ')
})

const TIP_W = 196
const tip = computed(() => {
  const i = hoverIdx.value
  if (i == null || !sorted.value[i]) return null
  const row = sorted.value[i]
  const f = flowByStrike.value.get(row.strike) ?? null
  const flip = i > sorted.value.length / 2
  const left = Math.max(4, Math.min(W.value - TIP_W - 4, spineX.value - TIP_W / 2))
  const style = flip
    ? { left: `${left}px`, top: `${rowY(i) - 6}px`, transform: 'translateY(-100%)' }
    : { left: `${left}px`, top: `${rowY(i) + rowH.value + 6}px` }
  return { row, f, style }
})

function show(i: number): void {
  hoverIdx.value = i
}
function clear(): void {
  hoverIdx.value = null
}
</script>

<template>
  <div v-if="sorted.length" class="ladder" data-testid="gamma-ladder">
    <div class="legend font-mono" aria-hidden="true">
      <span class="leg"><i class="sw put" /> Put γ</span>
      <span class="leg"><i class="sw call" /> Call γ</span>
      <span class="leg"><i class="sw net" /> Net</span>
      <span v-if="hasFlow" class="leg"
        ><i class="sw flow put" /><i class="sw flow call" /> Today's volume</span
      >
    </div>

    <div ref="hostRef" class="host" @pointerleave="clear">
      <svg
        class="profile"
        role="img"
        :aria-label="ariaLabel"
        :viewBox="`0 0 ${W} ${H}`"
        :width="W"
        :height="H"
      >
        <title>{{ ariaLabel }}</title>

        <!-- sqrt-scale guides -->
        <g class="guides">
          <g v-for="tk in axisTicks" :key="`tk-${tk.t}`">
            <line
              :x1="spineX - tk.dx"
              :x2="spineX - tk.dx"
              :y1="padT"
              :y2="H - padB"
              class="guide"
            />
            <line
              :x1="spineX + tk.dx"
              :x2="spineX + tk.dx"
              :y1="padT"
              :y2="H - padB"
              class="guide"
            />
            <text :x="spineX - tk.dx" :y="H - 8" text-anchor="middle" class="tick">
              {{ optGex(tk.t, 0) }}
            </text>
            <text :x="spineX + tk.dx" :y="H - 8" text-anchor="middle" class="tick">
              {{ optGex(tk.t, 0) }}
            </text>
          </g>
          <text :x="spineX" :y="H - 8" text-anchor="middle" class="tick">0</text>
        </g>

        <g
          v-for="b in bars"
          :key="b.row.strike"
          class="row"
          :class="{ hot: hoverIdx === b.i }"
          data-testid="gamma-ladder-row"
          :data-strike="b.row.strike"
        >
          <rect
            :x="0"
            :y="rowY(b.i)"
            :width="plotR"
            :height="rowH"
            class="band"
            :class="{ on: hoverIdx === b.i }"
          />
          <line
            :x1="padL"
            :x2="plotR"
            :y1="rowY(b.i) + rowH"
            :y2="rowY(b.i) + rowH"
            class="rowline"
          />
          <text :x="padL - 8" :y="rowMid(b.i) + 3.5" text-anchor="end" class="strike">
            {{ num(b.row.strike, strikeDp) }}
          </text>
          <path v-if="b.putPath" :d="b.putPath" class="bar put" data-testid="gamma-bar-put" />
          <path v-if="b.callPath" :d="b.callPath" class="bar call" data-testid="gamma-bar-call" />
          <path
            v-if="b.flowPutPath"
            :d="b.flowPutPath"
            class="flow put"
            data-testid="gamma-flow-put"
          />
          <path
            v-if="b.flowCallPath"
            :d="b.flowCallPath"
            class="flow call"
            data-testid="gamma-flow-call"
          />
          <rect
            :x="0"
            :y="rowY(b.i)"
            :width="plotR"
            :height="rowH"
            class="hit"
            @pointerenter="show(b.i)"
            @pointerdown="show(b.i)"
          />
        </g>

        <line :x1="spineX" :x2="spineX" :y1="padT" :y2="H - padB" class="spine" />

        <g class="inline" aria-hidden="true">
          <text
            v-for="l in inlineLabels"
            :key="l.key"
            :x="l.x"
            :y="l.y"
            :text-anchor="l.anchor"
            class="val"
            :class="{ inside: l.inside }"
          >
            {{ l.text }}
          </text>
        </g>

        <path v-if="netPath" :d="netPath" class="net" />
        <circle
          v-for="(p, k) in netPoints"
          :key="`nd-${k}`"
          :cx="p.x"
          :cy="p.y"
          r="2"
          class="netdot"
        />

        <g class="markers">
          <g v-for="m in markers" :key="m.key" :data-testid="`gamma-marker-${m.key}`">
            <line
              :x1="padL"
              :x2="plotR + 4"
              :y1="m.y"
              :y2="m.y"
              :stroke="m.color"
              :stroke-width="m.width"
              :stroke-dasharray="m.dash ?? undefined"
              stroke-linecap="round"
            />
            <line
              v-if="Math.abs(m.labelY - m.y) > 0.5"
              :x1="plotR + 4"
              :x2="plotR + 9"
              :y1="m.y"
              :y2="m.labelY"
              :stroke="m.color"
              stroke-width="1"
            />
            <template v-if="m.pill">
              <rect
                :x="plotR + 9"
                :y="m.labelY - 8"
                :width="gutterR - 12"
                height="16"
                rx="8"
                :fill="m.color"
              />
              <text :x="plotR + 9 + (gutterR - 12) / 2" :y="m.labelY + 3.5" class="pilltext">
                {{ m.label }} {{ usd(m.level) }}
              </text>
            </template>
            <text v-else :x="plotR + 11" :y="m.labelY + 3.5" class="mlabel" :fill="m.color">
              {{ m.label }} {{ usd(m.level) }}
            </text>
          </g>
        </g>
      </svg>

      <div v-if="tip" class="tip font-mono" :style="tip.style" role="status">
        <div class="tip-head">{{ usd(tip.row.strike) }}</div>
        <dl>
          <dt>Call γ</dt>
          <dd class="c">{{ optGex(tip.row.call_gex_m) }}</dd>
          <dt>Put γ</dt>
          <dd class="p">{{ optGex(tip.row.put_gex_m) }}</dd>
          <dt>Net</dt>
          <dd>{{ optSignedGex(tip.row.net_gex_m) }}</dd>
          <dt>Call OI</dt>
          <dd>{{ num(tip.row.call_oi, 0) }}</dd>
          <dt>Put OI</dt>
          <dd>{{ num(tip.row.put_oi, 0) }}</dd>
          <template v-if="tip.f">
            <dt>Today call</dt>
            <dd class="c">{{ optGex(tip.f.call_m) }}</dd>
            <dt>Today put</dt>
            <dd class="p">{{ optGex(tip.f.put_m) }}</dd>
          </template>
        </dl>
      </div>
    </div>

    <p class="caption font-mono">$ gamma per 1% move · bar length on a square-root scale</p>
  </div>
</template>

<style scoped>
.ladder {
  margin-top: var(--s4);
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2) var(--s4);
  margin-bottom: var(--s2);
  font-size: var(--t-nano);
  color: var(--ink-dim);
}
.leg {
  display: inline-flex;
  align-items: center;
  gap: var(--s1);
}
.sw {
  display: inline-block;
  width: 12px;
  height: 8px;
  border-radius: 3px;
}
.sw.put {
  background: var(--put);
}
.sw.call {
  background: var(--call);
}
.sw.net {
  height: 2px;
  background: var(--ink-soft);
}
.sw.flow {
  height: 4px;
  width: 6px;
}
.sw.flow.put {
  background: var(--put-hi);
}
.sw.flow.call {
  background: var(--call-hi);
}
.host {
  position: relative;
  width: 100%;
  min-width: 0;
}
.profile {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
  touch-action: pan-y;
}
.guide {
  stroke: var(--rule);
  stroke-width: 1;
  opacity: 0.35;
  stroke-dasharray: 2 4;
}
.tick,
.strike,
.val,
.mlabel,
.pilltext {
  font-family: var(--font-data);
  font-variant-numeric: tabular-nums;
}
.tick {
  font-size: var(--t-nano);
  fill: var(--ink-faint);
}
.strike {
  font-size: var(--t-nano);
  fill: var(--ink-dim);
}
.row.hot .strike {
  fill: var(--ink);
}
.band {
  fill: transparent;
}
.band.on {
  fill: var(--panel-hi);
}
.rowline {
  stroke: var(--grid);
  stroke-width: 1;
}
.spine {
  stroke: var(--rule-hi);
  stroke-width: 1;
}
.bar.put {
  fill: var(--put);
  opacity: 0.62;
}
.bar.call {
  fill: var(--call);
  opacity: 0.62;
}
.row.hot .bar {
  opacity: 0.9;
}
.flow.put {
  fill: var(--put-hi);
}
.flow.call {
  fill: var(--call-hi);
}
.hit {
  fill: transparent;
  cursor: crosshair;
}
.val {
  font-size: var(--t-nano);
  fill: var(--ink-soft);
  pointer-events: none;
}
.val.inside {
  fill: var(--ink);
}
.net {
  fill: none;
  stroke: var(--ink-soft);
  stroke-width: 1.25;
  stroke-linecap: round;
  stroke-linejoin: round;
  pointer-events: none;
}
.netdot {
  fill: var(--ink-soft);
  pointer-events: none;
}
.markers {
  pointer-events: none;
}
.mlabel {
  font-size: var(--t-nano);
}
.pilltext {
  font-size: var(--t-nano);
  font-weight: 600;
  fill: var(--panel);
  text-anchor: middle;
}
.tip {
  position: absolute;
  z-index: 2;
  width: 196px;
  padding: var(--s2) var(--s3);
  background: var(--panel-raise);
  border: var(--hair) solid var(--rule-hi);
  border-radius: var(--r-md);
  font-size: var(--t-micro);
  color: var(--ink-soft);
  pointer-events: none;
}
.tip-head {
  color: var(--ink);
  font-weight: 600;
  margin-bottom: var(--s1);
}
.tip dl {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 2px var(--s3);
  margin: 0;
}
.tip dt {
  color: var(--ink-dim);
}
.tip dd {
  margin: 0;
  text-align: right;
}
.tip dd.c {
  color: var(--call-hi);
}
.tip dd.p {
  color: var(--put-hi);
}
.caption {
  margin: var(--s1) 0 0;
  text-align: center;
  font-size: var(--t-nano);
  color: var(--ink-dim);
}
</style>
