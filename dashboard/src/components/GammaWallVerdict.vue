<script setup lang="ts">
/**
 * One wall's verdict. The state is a heuristic read of traded volume against
 * the standing book; volume cannot tell opening from closing trades. A
 * missing wall is an em dash with a reason, never a zero.
 */
import { computed } from 'vue'
import { DASH, optGex, optSignedGex, optSignedPct, usd } from '@/format'
import { leanLabel, wallStateLabel, wallStateTone, type WallDrift } from '@/gammaDrift'

const props = defineProps<{
  wall: WallDrift | null
  side: 'call' | 'put'
  windowMinutes: number
}>()

const kicker = computed(() => (props.side === 'call' ? 'Call wall' : 'Put wall'))
const tone = computed(() => (props.wall ? wallStateTone(props.wall.state) : 'dim'))

const distance = computed(() => {
  const w = props.wall
  if (!w || !Number.isFinite(w.distance_pct)) return DASH
  return `${optSignedPct(w.distance_pct * 100)} from spot`
})

const buildShare = computed(() => {
  const s = props.wall?.build_share
  return s == null || !Number.isFinite(s) ? DASH : optSignedPct(s * 100, 1)
})

// Both halves share one scale so the bar compares calls to puts honestly.
const bar = computed(() => {
  const w = props.wall
  if (!w) return null
  const call = Math.max(0, w.window_call_m)
  const put = Math.abs(w.window_put_m)
  const max = Math.max(call, put)
  if (!(max > 0)) return null
  const net = Math.max(-max, Math.min(max, w.window_net_m))
  return {
    callPct: (call / max) * 50,
    putPct: (put / max) * 50,
    netPct: 50 + (net / max) * 50,
  }
})
</script>

<template>
  <article
    class="verdict"
    :class="[side, { missing: !wall }]"
    :data-testid="`wall-verdict-${side}`"
    :aria-label="kicker"
  >
    <header class="top">
      <span class="kicker">{{ kicker }}</span>
      <span v-if="wall" class="badge" :class="tone" data-testid="verdict-state">{{
        wallStateLabel(wall.state)
      }}</span>
    </header>

    <template v-if="!wall">
      <p class="level missing-value">{{ DASH }}</p>
      <p class="reason">No {{ side }} wall was located for this window.</p>
    </template>

    <template v-else>
      <p class="level fig">{{ usd(wall.level) }}</p>
      <p class="sub fig">
        {{ distance }}
        <span class="engaged" :class="{ on: wall.engaged }" data-testid="verdict-engaged">
          <i class="pip" />{{ wall.engaged ? 'Engaged' : 'Not engaged' }}
        </span>
      </p>

      <div class="tug" data-testid="verdict-tug">
        <div v-if="bar" class="track" aria-hidden="true">
          <span class="seg put" :style="{ width: `${bar.putPct}%`, right: '50%' }" />
          <span class="seg call" :style="{ width: `${bar.callPct}%`, left: '50%' }" />
          <span class="centre" />
          <span class="net" :style="{ left: `${bar.netPct}%` }" />
        </div>
        <div v-else class="track none">No volume in the zone</div>
        <div class="tug-labels fig">
          <span class="p">Puts {{ optGex(wall.window_put_m) }}</span>
          <span class="n">Net {{ optSignedGex(wall.window_net_m) }}</span>
          <span class="c">Calls {{ optGex(wall.window_call_m) }}</span>
        </div>
        <p class="window">Zone volume, last {{ windowMinutes }} min</p>
      </div>

      <p class="build">
        <span class="lbl">Build share</span>
        <b class="fig" data-testid="verdict-build">{{ buildShare }}</b>
        <span class="lbl">of the wall's standing gamma</span>
      </p>

      <div v-if="wall.state === 'undecided'" class="tie" data-testid="verdict-tiebreak">
        <span class="lbl">Tie-breaker · standing book</span>
        <p class="tie-main">
          <b>{{ leanLabel(wall.lean) }}</b>
          <span class="fig">{{ optSignedGex(wall.net_gamma_at_wall_m) }} net at the wall</span>
        </p>
        <p class="tie-why">{{ wall.lean_reason ?? DASH }}</p>
      </div>

      <p class="sentence">{{ wall.sentence }}</p>
    </template>

    <p class="foot">Heuristic — volume can't tell opening from closing trades.</p>
  </article>
</template>

<style scoped>
.verdict {
  display: flex;
  flex-direction: column;
  gap: var(--s2);
  min-width: 0;
  padding: var(--s4);
  border: var(--hair) solid var(--rule);
  border-top: 2px solid var(--rule-hi);
  border-radius: var(--r-md);
  background: var(--panel-hi);
  font-variant-numeric: tabular-nums;
}
.verdict.call {
  border-top-color: var(--call);
}
.verdict.put {
  border-top-color: var(--put);
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--s2);
}
.kicker {
  font-size: var(--t-micro);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--ink-dim);
}
.badge {
  padding: 1px 8px;
  border-radius: var(--r-xs);
  border: var(--hair) solid var(--rule-hi);
  font-size: var(--t-micro);
  font-weight: 600;
  color: var(--ink-dim);
}
.badge.call {
  color: var(--call-hi);
  border-color: var(--call);
  background: var(--call-wash);
}
.badge.put {
  color: var(--put-hi);
  border-color: var(--put);
  background: var(--put-wash);
}
.badge.flip {
  color: var(--warn);
  border-color: var(--warn);
  background: var(--warn-wash);
}
.level {
  margin: 0;
  font-size: var(--t-title, 1.6rem);
  line-height: 1.1;
  color: var(--ink);
}
.missing-value,
.reason {
  color: var(--ink-dim);
}
.reason,
.sub,
.sentence,
.window,
.build,
.foot,
.tie-why {
  margin: 0;
}
.sub {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--s2);
  font-size: var(--t-micro);
  color: var(--ink-soft);
}
.engaged {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ink-dim);
}
.engaged.on {
  color: var(--ink);
}
.pip {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: var(--hair) solid var(--ink-faint);
}
.engaged.on .pip {
  background: var(--warn);
  border-color: var(--warn);
}
.tug {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: var(--s1);
}
.track {
  position: relative;
  height: 10px;
  border-radius: var(--r-xs);
  background: var(--panel);
  border: var(--hair) solid var(--rule);
  overflow: hidden;
}
.track.none {
  height: auto;
  padding: 2px 6px;
  font-size: var(--t-nano);
  color: var(--ink-dim);
}
.seg {
  position: absolute;
  top: 0;
  bottom: 0;
}
.seg.call {
  background: var(--call);
}
.seg.put {
  background: var(--put);
}
.centre {
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--rule-hi);
}
.net {
  position: absolute;
  top: -1px;
  bottom: -1px;
  width: 3px;
  margin-left: -1px;
  background: var(--ink);
}
.tug-labels {
  display: flex;
  justify-content: space-between;
  font-size: var(--t-nano);
  color: var(--ink-dim);
}
.tug-labels .p {
  color: var(--put-hi);
}
.tug-labels .c {
  color: var(--call-hi);
}
.tug-labels .n {
  color: var(--ink);
}
.window {
  font-size: var(--t-nano);
  color: var(--ink-faint);
}
.build {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--s1) var(--s2);
  font-size: var(--t-micro);
  color: var(--ink-dim);
}
.build b {
  font-size: var(--t-body);
  color: var(--ink);
}
.tie {
  padding: var(--s2) var(--s3);
  border: var(--hair) dashed var(--warn);
  border-radius: var(--r-sm);
  background: var(--warn-wash);
}
.lbl {
  font-size: var(--t-nano);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--ink-dim);
}
.tie-main {
  display: flex;
  justify-content: space-between;
  gap: var(--s2);
  margin: 2px 0;
  font-size: var(--t-micro);
  color: var(--ink);
}
.tie-why {
  font-size: var(--t-micro);
  color: var(--ink-soft);
}
.sentence {
  font-size: var(--t-micro);
  color: var(--ink-soft);
}
.foot {
  margin-top: auto;
  font-size: var(--t-nano);
  color: var(--ink-faint);
}
</style>
