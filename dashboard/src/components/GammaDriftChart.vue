<script lang="ts">
let uid = 0
const TIME_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
const TIME_FMT_SEC = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
</script>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { DASH, optGex, optSignedGex, usd } from '@/format'
import { linearScale, niceTicks } from '@/charts'
import { useChartSize } from '@/composables/useChartSize'
import { driftReasonCopy, type DriftPoint, type GammaDriftPayload } from '@/gammaDrift'

const props = defineProps<{ payload: GammaDriftPayload | null }>()

const id = `gd${++uid}`
const hostRef = ref<HTMLDivElement | null>(null)
const { W } = useChartSize(hostRef, { minW: 340, minH: 340, fallbackW: 800, fallbackH: 340 })
const H = 340

const pad = { l: 52, r: 92, t: 10, b: 22 }
const GAP = 18
const innerW = computed(() => Math.max(100, W.value - pad.l - pad.r))
const innerH = H - pad.t - pad.b
const topH = Math.round((innerH - GAP) * 0.58)
const botH = innerH - GAP - topH
const topY0 = pad.t
const topY1 = pad.t + topH
const botY0 = topY1 + GAP
const botY1 = botY0 + botH

function fmtTime(ms: number, seconds = false): string {
  if (!Number.isFinite(ms)) return DASH
  return (seconds ? TIME_FMT_SEC : TIME_FMT).format(new Date(ms))
}
function fmtIso(iso: string | null | undefined): string {
  if (!iso) return DASH
  return fmtTime(Date.parse(iso), true)
}
const f2 = (n: number) => n.toFixed(2)

const series = computed<DriftPoint[]>(() => props.payload?.series ?? [])
const times = computed(() => series.value.map((p) => Date.parse(p.t)))
const hasChart = computed(() => series.value.length >= 2)

const emptyText = computed(() => {
  const p = props.payload
  if (p && !p.measurable && series.value.length === 0 && p.reason) return driftReasonCopy(p.reason)
  return 'Waiting for the first live sample'
})

const pill = computed(() => {
  const p = props.payload
  if (!p) return null
  return { label: p.delayed ? 'DELAYED' : 'LIVE', delayed: p.delayed }
})

// ---- x ----------------------------------------------------------------------
const xScale = computed(() => {
  const t = times.value
  return linearScale([t[0], t[t.length - 1]], [pad.l, pad.l + innerW.value])
})

const timeTicks = computed(() => {
  const t = times.value
  if (t.length < 2) return []
  const span = t[t.length - 1] - t[0]
  const maxTicks = Math.max(2, Math.floor(innerW.value / 72))
  const steps = [1, 5, 10, 15, 30, 60, 120, 240].map((m) => m * 60000)
  const step = steps.find((s) => span / s <= maxTicks) ?? steps[steps.length - 1]
  const out: { x: number; label: string }[] = []
  for (let v = Math.ceil(t[0] / step) * step; v <= t[t.length - 1]; v += step) {
    out.push({ x: xScale.value(v), label: fmtTime(v) })
  }
  return out
})

// ---- top pane ---------------------------------------------------------------
interface Level {
  key: 'call' | 'put' | 'zero'
  name: string
  price: number
  lo?: number
  hi?: number
}

const levels = computed<Level[]>(() => {
  const p = props.payload
  if (!p) return []
  const out: Level[] = []
  const c = p.walls.call
  const u = p.walls.put
  if (c && Number.isFinite(c.level))
    out.push({ key: 'call', name: 'Call', price: c.level, lo: c.zone_lo, hi: c.zone_hi })
  if (u && Number.isFinite(u.level))
    out.push({ key: 'put', name: 'Put', price: u.level, lo: u.zone_lo, hi: u.zone_hi })
  if (p.zero_gamma != null && Number.isFinite(p.zero_gamma))
    out.push({ key: 'zero', name: 'Zero γ', price: p.zero_gamma })
  return out
})

const topDomain = computed<[number, number]>(() => {
  const spots = series.value.map((p) => p.spot)
  let lo = Math.min(...spots)
  let hi = Math.max(...spots)
  const ref = (lo + hi) / 2
  const near = ref * 0.03
  const base: [number, number] = [lo, hi]
  for (const l of levels.value) {
    if (l.price >= base[0] - near && l.price <= base[1] + near) {
      lo = Math.min(lo, l.price)
      hi = Math.max(hi, l.price)
    }
  }
  let span = hi - lo
  if (span < ref * 0.002) span = ref * 0.002
  const mid = (lo + hi) / 2
  const padV = span * 0.08
  return [mid - span / 2 - padV, mid + span / 2 + padV]
})

const yTop = computed(() => linearScale(topDomain.value, [topY1, topY0]))
const topTicks = computed(() => niceTicks(topDomain.value[0], topDomain.value[1], 4))

interface DrawnLevel extends Level {
  y: number
  labelY: number
  inside: boolean
  arrow: '↑' | '↓' | ''
  zoneY0: number
  zoneH: number
}

const drawnLevels = computed<DrawnLevel[]>(() => {
  const [d0, d1] = topDomain.value
  const rows = levels.value.map((l) => {
    const inside = l.price >= d0 && l.price <= d1
    const y = inside ? yTop.value(l.price) : l.price > d1 ? topY0 + 6 : topY1 - 6
    let zoneY0 = 0
    let zoneH = 0
    if (l.lo != null && l.hi != null && l.hi >= d0 && l.lo <= d1) {
      zoneY0 = yTop.value(Math.min(l.hi, d1))
      zoneH = Math.max(1, yTop.value(Math.max(l.lo, d0)) - zoneY0)
    }
    return {
      ...l,
      y,
      labelY: y,
      inside,
      arrow: inside ? ('' as const) : l.price > d1 ? ('↑' as const) : ('↓' as const),
      zoneY0,
      zoneH,
    }
  })
  // Keep right-edge labels from stacking on each other.
  const sorted = [...rows].sort((a, b) => a.labelY - b.labelY)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].labelY - sorted[i - 1].labelY < 12) sorted[i].labelY = sorted[i - 1].labelY + 12
  }
  return rows
})

// ---- bottom pane ------------------------------------------------------------
const botDomain = computed<[number, number]>(() => {
  let lo = 0
  let hi = 0
  for (const p of series.value) {
    for (const v of [p.cum_net_m, p.call_wall_cum_m, p.put_wall_cum_m]) {
      if (v != null && Number.isFinite(v)) {
        lo = Math.min(lo, v)
        hi = Math.max(hi, v)
      }
    }
    if (!p.opening) {
      hi = Math.max(hi, p.call_flow_m)
      lo = Math.min(lo, p.put_flow_m)
    }
  }
  if (hi === lo) return [-1, 1]
  const padV = (hi - lo) * 0.08
  return [lo === 0 ? 0 : lo - padV, hi === 0 ? 0 : hi + padV]
})
const yBot = computed(() => linearScale(botDomain.value, [botY1, botY0]))
const zeroY = computed(() => yBot.value(0))
const botTicks = computed(() => niceTicks(botDomain.value[0], botDomain.value[1], 3))

function pathOf(vals: (number | null)[], yFn: (v: number) => number): string {
  let d = ''
  let pen = false
  vals.forEach((v, i) => {
    if (v == null || !Number.isFinite(v)) {
      pen = false
      return
    }
    d += `${pen ? 'L' : 'M'}${f2(xScale.value(times.value[i]))},${f2(yFn(v))}`
    pen = true
  })
  return d
}

const spotPath = computed(() =>
  pathOf(
    series.value.map((p) => p.spot),
    yTop.value,
  ),
)
const cumPath = computed(() =>
  pathOf(
    series.value.map((p) => p.cum_net_m),
    yBot.value,
  ),
)
const areaPath = computed(() => {
  const n = series.value.length
  if (n < 2 || !cumPath.value) return ''
  const x0 = f2(xScale.value(times.value[0]))
  const x1 = f2(xScale.value(times.value[n - 1]))
  const z = f2(zeroY.value)
  return `${cumPath.value}L${x1},${z}L${x0},${z}Z`
})
const callWallPath = computed(() =>
  pathOf(
    series.value.map((p) => p.call_wall_cum_m),
    yBot.value,
  ),
)
const putWallPath = computed(() =>
  pathOf(
    series.value.map((p) => p.put_wall_cum_m),
    yBot.value,
  ),
)

const barW = computed(() => Math.max(1, Math.min(6, (innerW.value / series.value.length) * 0.6)))
const bars = computed(() =>
  series.value.flatMap((p, i) => {
    if (p.opening) return []
    const x = xScale.value(times.value[i]) - barW.value / 2
    const out: { x: number; y: number; h: number; side: 'call' | 'put' }[] = []
    if (p.call_flow_m > 0) {
      const y = yBot.value(p.call_flow_m)
      out.push({ x, y, h: zeroY.value - y, side: 'call' })
    }
    if (p.put_flow_m < 0) {
      out.push({ x, y: zeroY.value, h: yBot.value(p.put_flow_m) - zeroY.value, side: 'put' })
    }
    return out
  }),
)

const openingDot = computed(() => {
  const p = series.value[0]
  if (!p?.opening) return null
  return { x: xScale.value(times.value[0]), y: yBot.value(p.cum_net_m) }
})

// ---- hover ------------------------------------------------------------------
const hoverIdx = ref<number | null>(null)

function nearest(t: number): number {
  const arr = times.value
  let lo = 0
  let hi = arr.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (arr[mid] <= t) lo = mid
    else hi = mid
  }
  return Math.abs(arr[lo] - t) <= Math.abs(arr[hi] - t) ? lo : hi
}

function onMove(e: PointerEvent) {
  if (!hasChart.value) return
  const svg = (e.currentTarget as SVGElement).ownerSVGElement
  if (!svg) return
  const box = svg.getBoundingClientRect()
  if (box.width <= 0) return
  const x = ((e.clientX - box.left) / box.width) * W.value
  hoverIdx.value = nearest(xScale.value.invert(x))
}
function onLeave() {
  hoverIdx.value = null
}

const hover = computed(() => {
  const i = hoverIdx.value
  if (i == null) return null
  const p = series.value[i]
  if (!p) return null
  return { p, x: xScale.value(times.value[i]), i }
})

const tipStyle = computed(() => {
  const h = hover.value
  if (!h) return {}
  const left = h.x > W.value * 0.55
  return left
    ? { right: `${W.value - h.x + 12}px`, top: '28px' }
    : { left: `${h.x + 12}px`, top: '28px' }
})

function levelText(l: DrawnLevel): string {
  return `${l.name} ${usd(l.price)}${l.arrow ? ` ${l.arrow}` : ''}`
}

const single = computed(() => (series.value.length === 1 ? series.value[0] : null))
const asofText = computed(() => fmtIso(props.payload?.asof))
</script>

<template>
  <section v-if="payload" class="drift" data-testid="gamma-drift-chart">
    <header class="head">
      <div class="legend">
        <span class="leg"><i class="ln spot" />Spot</span>
        <span class="leg"><i class="ln call" />Call wall</span>
        <span class="leg"><i class="ln put" />Put wall</span>
        <span class="leg"><i class="ln zero" />Zero gamma</span>
        <span class="leg"><i class="ln drift" />Net drift</span>
        <span class="leg"><i class="ln callw" />Call-wall zone</span>
        <span class="leg"><i class="ln putw" />Put-wall zone</span>
        <span class="leg"><i class="bar call" />Call flow</span>
        <span class="leg"><i class="bar put" />Put flow</span>
      </div>
      <div class="meta fig">
        <span
          v-if="pill"
          class="pill"
          :class="{ delayed: pill.delayed }"
          data-testid="drift-pill"
          >{{ pill.label }}</span
        >
        <span class="src">{{ payload.source }}</span>
        <span class="asof">as of {{ asofText }} ET</span>
      </div>
    </header>

    <div ref="hostRef" class="frame">
      <div v-if="series.length === 0" class="empty" data-testid="drift-empty">
        <span class="dash">{{ DASH }}</span>
        <span>{{ emptyText }}</span>
      </div>

      <div v-else-if="single" class="empty" data-testid="drift-single">
        <span class="fig single-line">
          {{ fmtTime(times[0], true) }} ET · spot {{ usd(single.spot) }} · net drift
          {{ optSignedGex(single.cum_net_m) }}
          <template v-if="single.opening"> · volume since the open</template>
        </span>
        <span>Drift needs two samples; next sample in ~15s</span>
      </div>

      <template v-else>
        <svg
          class="svg"
          :viewBox="`0 0 ${W} ${H}`"
          role="img"
          :aria-label="`Spot price and net gamma drift for ${payload.symbol}`"
          preserveAspectRatio="none"
        >
          <defs>
            <clipPath :id="`${id}-above`">
              <rect :x="pad.l" :y="botY0" :width="innerW" :height="Math.max(0, zeroY - botY0)" />
            </clipPath>
            <clipPath :id="`${id}-below`">
              <rect :x="pad.l" :y="zeroY" :width="innerW" :height="Math.max(0, botY1 - zeroY)" />
            </clipPath>
            <clipPath :id="`${id}-top`">
              <rect :x="pad.l" :y="topY0" :width="innerW" :height="topH" />
            </clipPath>
          </defs>

          <!-- time grid -->
          <g class="grid">
            <line
              v-for="t in timeTicks"
              :key="`g${t.x}`"
              :x1="t.x"
              :x2="t.x"
              :y1="topY0"
              :y2="topY1"
            />
            <line
              v-for="t in timeTicks"
              :key="`h${t.x}`"
              :x1="t.x"
              :x2="t.x"
              :y1="botY0"
              :y2="botY1"
            />
            <line
              v-for="v in topTicks"
              :key="`tt${v}`"
              :x1="pad.l"
              :x2="pad.l + innerW"
              :y1="yTop(v)"
              :y2="yTop(v)"
            />
          </g>

          <!-- top pane -->
          <g :clip-path="`url(#${id}-top)`">
            <template v-for="l in drawnLevels" :key="`z${l.key}`">
              <rect
                v-if="l.zoneH > 0"
                :x="pad.l"
                :y="l.zoneY0"
                :width="innerW"
                :height="l.zoneH"
                :class="`zone ${l.key}`"
              />
            </template>
            <line
              v-for="l in drawnLevels.filter((d) => d.inside)"
              :key="`l${l.key}`"
              :x1="pad.l"
              :x2="pad.l + innerW"
              :y1="l.y"
              :y2="l.y"
              :class="`lvl ${l.key}`"
            />
            <path :d="spotPath" class="spot-line" />
          </g>
          <text
            v-for="v in topTicks"
            :key="`tl${v}`"
            :x="pad.l - 6"
            :y="yTop(v) + 3"
            class="tick"
            text-anchor="end"
          >
            {{ v.toFixed(2) }}
          </text>
          <text
            v-for="l in drawnLevels"
            :key="`t${l.key}`"
            :x="pad.l + innerW + 6"
            :y="l.labelY + 3"
            :class="`lvl-label ${l.key}`"
          >
            {{ levelText(l) }}
          </text>

          <!-- bottom pane -->
          <g class="bars">
            <rect
              v-for="(b, i) in bars"
              :key="`b${i}`"
              :x="b.x"
              :y="b.y"
              :width="barW"
              :height="Math.max(0, b.h)"
              :class="b.side"
            />
          </g>
          <path v-if="areaPath" :d="areaPath" class="area-pos" :clip-path="`url(#${id}-above)`" />
          <path v-if="areaPath" :d="areaPath" class="area-neg" :clip-path="`url(#${id}-below)`" />
          <line :x1="pad.l" :x2="pad.l + innerW" :y1="zeroY" :y2="zeroY" class="zero-base" />
          <path v-if="callWallPath" :d="callWallPath" class="wall-line call" />
          <path v-if="putWallPath" :d="putWallPath" class="wall-line put" />
          <path :d="cumPath" class="drift-line" data-testid="drift-path" />
          <g v-if="openingDot">
            <circle :cx="openingDot.x" :cy="openingDot.y" r="4" class="open-dot">
              <title>volume since the open, one lump</title>
            </circle>
          </g>
          <text
            v-for="v in botTicks"
            :key="`bt${v}`"
            :x="pad.l - 6"
            :y="yBot(v) + 3"
            class="tick"
            text-anchor="end"
          >
            {{ optGex(v, 0) }}
          </text>
          <text :x="pad.l + innerW + 6" :y="zeroY + 3" class="tick">Net drift</text>

          <!-- time axis -->
          <text
            v-for="t in timeTicks"
            :key="`x${t.x}`"
            :x="t.x"
            :y="H - 6"
            class="tick"
            text-anchor="middle"
          >
            {{ t.label }}
          </text>

          <!-- crosshair -->
          <g v-if="hover" class="cross" pointer-events="none">
            <line :x1="hover.x" :x2="hover.x" :y1="topY0" :y2="botY1" class="rule" />
            <circle :cx="hover.x" :cy="yTop(hover.p.spot)" r="3.5" class="dot spot" />
            <circle :cx="hover.x" :cy="yBot(hover.p.cum_net_m)" r="3.5" class="dot drift" />
            <circle
              v-if="hover.p.call_wall_cum_m != null"
              :cx="hover.x"
              :cy="yBot(hover.p.call_wall_cum_m)"
              r="3"
              class="dot callw"
            />
            <circle
              v-if="hover.p.put_wall_cum_m != null"
              :cx="hover.x"
              :cy="yBot(hover.p.put_wall_cum_m)"
              r="3"
              class="dot putw"
            />
          </g>

          <rect
            :x="pad.l"
            :y="topY0"
            :width="innerW"
            :height="botY1 - topY0"
            class="overlay"
            @pointermove="onMove"
            @pointerdown="onMove"
            @pointerleave="onLeave"
            @pointercancel="onLeave"
          />
        </svg>

        <div v-if="hover" class="tip fig" :style="tipStyle" data-testid="drift-tooltip">
          <div class="tip-time">{{ fmtTime(times[hover.i], true) }} ET</div>
          <div class="row">
            <span>Spot</span><b>{{ usd(hover.p.spot) }}</b>
          </div>
          <div class="row">
            <span>Net drift</span><b>{{ optSignedGex(hover.p.cum_net_m) }}</b>
          </div>
          <div class="row">
            <span>Interval calls</span><b class="c">{{ optSignedGex(hover.p.call_flow_m) }}</b>
          </div>
          <div class="row">
            <span>Interval puts</span><b class="p">{{ optSignedGex(hover.p.put_flow_m) }}</b>
          </div>
          <div class="row">
            <span>Call-wall zone</span
            ><b>{{
              hover.p.call_wall_cum_m == null ? DASH : optSignedGex(hover.p.call_wall_cum_m)
            }}</b>
          </div>
          <div class="row">
            <span>Put-wall zone</span
            ><b>{{
              hover.p.put_wall_cum_m == null ? DASH : optSignedGex(hover.p.put_wall_cum_m)
            }}</b>
          </div>
          <div v-if="hover.p.opening" class="note">volume since the open, one lump</div>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.drift {
  display: flex;
  flex-direction: column;
  gap: var(--s2);
  min-width: 0;
  font-family: var(--font-data);
  font-variant-numeric: tabular-nums;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--s3);
  flex-wrap: wrap;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s1) var(--s3);
}
.leg {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--t-nano);
  color: var(--ink-dim);
}
.ln {
  display: inline-block;
  width: 12px;
  height: 0;
  border-top: 2px solid var(--ink-soft);
}
.ln.call {
  border-color: var(--call);
}
.ln.put {
  border-color: var(--put);
}
.ln.zero {
  border-color: var(--warn);
  border-top-style: dashed;
}
.ln.drift {
  border-color: var(--ink);
}
.ln.callw {
  border-color: var(--call-hi);
  border-top-style: dashed;
}
.ln.putw {
  border-color: var(--put-hi);
  border-top-style: dashed;
}
.bar {
  display: inline-block;
  width: 6px;
  height: 8px;
  opacity: 0.55;
}
.bar.call {
  background: var(--call);
}
.bar.put {
  background: var(--put);
}
.meta {
  display: flex;
  align-items: center;
  gap: var(--s2);
  font-size: var(--t-nano);
  color: var(--ink-dim);
}
.pill {
  padding: 1px 6px;
  border-radius: var(--r-xs);
  border: var(--hair) solid var(--call);
  color: var(--call-hi);
  background: var(--call-wash);
  font-weight: 600;
  letter-spacing: var(--track-label);
}
.pill.delayed {
  border-color: var(--warn);
  color: var(--warn);
  background: var(--warn-wash);
}
.frame {
  position: relative;
  width: 100%;
  height: 340px;
  min-width: 0;
}
.svg {
  width: 100%;
  height: 100%;
  display: block;
  font-variant-numeric: tabular-nums;
}
.empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 var(--s3);
  text-align: center;
  color: var(--ink-dim);
  font-size: var(--t-micro);
  border: var(--hair) dashed var(--rule);
  border-radius: var(--r-md);
}
.empty .dash {
  font-size: 22px;
  opacity: 0.55;
}
.single-line {
  color: var(--ink-soft);
  font-size: var(--t-body);
}
.grid line {
  stroke: var(--rule);
  stroke-opacity: 0.5;
  stroke-width: 1;
}
.tick {
  font-size: var(--t-nano);
  fill: var(--ink-faint);
  font-family: var(--font-mono);
}
.zone {
  opacity: 1;
}
.zone.call {
  fill: var(--call-wash);
}
.zone.put {
  fill: var(--put-wash);
}
.lvl {
  stroke-width: 1;
}
.lvl.call {
  stroke: var(--call);
}
.lvl.put {
  stroke: var(--put);
}
.lvl.zero {
  stroke: var(--warn);
  stroke-dasharray: 5 4;
}
.lvl-label {
  font-size: var(--t-nano);
  font-family: var(--font-mono);
}
.lvl-label.call {
  fill: var(--call-hi);
}
.lvl-label.put {
  fill: var(--put-hi);
}
.lvl-label.zero {
  fill: var(--warn);
}
.spot-line,
.drift-line,
.wall-line,
.area-pos,
.area-neg {
  fill: none;
}
.spot-line {
  stroke: var(--ink-soft);
  stroke-width: 1.5;
  stroke-linejoin: round;
}
.area-pos {
  fill: var(--call-wash);
}
.area-neg {
  fill: var(--put-wash);
}
.drift-line {
  stroke: var(--ink);
  stroke-width: 1.5;
  stroke-linejoin: round;
}
.wall-line {
  stroke-width: 1;
  stroke-dasharray: 4 3;
}
.wall-line.call {
  stroke: var(--call-hi);
}
.wall-line.put {
  stroke: var(--put-hi);
}
.zero-base {
  stroke: var(--rule-hi);
  stroke-width: 1;
}
.bars rect {
  opacity: 0.35;
}
.bars rect.call {
  fill: var(--call);
}
.bars rect.put {
  fill: var(--put);
}
.open-dot {
  fill: var(--panel);
  stroke: var(--ink);
  stroke-width: 1.5;
}
.rule {
  stroke: var(--ink-faint);
  stroke-width: 1;
}
.dot {
  stroke: var(--panel);
  stroke-width: 1;
}
.dot.spot {
  fill: var(--ink-soft);
}
.dot.drift {
  fill: var(--ink);
}
.dot.callw {
  fill: var(--call-hi);
}
.dot.putw {
  fill: var(--put-hi);
}
.overlay {
  fill: transparent;
  touch-action: pan-y;
  cursor: crosshair;
}
.tip {
  position: absolute;
  pointer-events: none;
  min-width: 170px;
  padding: var(--s2) var(--s3);
  background: var(--panel-raise);
  border: var(--hair) solid var(--rule-hi);
  border-radius: var(--r-sm);
  font-size: var(--t-micro);
  color: var(--ink-soft);
  z-index: 2;
}
.tip-time {
  color: var(--ink);
  font-weight: 600;
  margin-bottom: 4px;
}
.row {
  display: flex;
  justify-content: space-between;
  gap: var(--s3);
}
.row span {
  color: var(--ink-dim);
}
.row b {
  font-weight: 560;
  color: var(--ink);
}
.row b.c {
  color: var(--call-hi);
}
.row b.p {
  color: var(--put-hi);
}
.note {
  margin-top: 4px;
  color: var(--warn);
}
</style>
