"""Net gamma drift: is new positioning at a gamma wall holding it or eroding it?

Open interest settles once a day, so an intraday "build" cannot be read from
OI. It is inferred from traded volume. Each live chain snapshot carries the
session's cumulative volume per contract; the difference between two
snapshots is what traded in between. That volume is priced as dollar-gamma at
the current spot, with the desk's display sign (calls positive, puts
negative):

    Δvolume · multiplier · Γ(spot) · spot² · 0.01

The first snapshot of a session holds all volume since the open in one lump
and is marked ``opening``.

Walls (call resistance, put wall) come from ``gamma_resistance`` on the first
snapshot of the session and stay fixed for the day, the way a published
pre-market level does.

Wall verdict, per wall, over the trailing window:

* calls building in the wall zone (net drift positive) → ``hold``
* puts building in the wall zone (net drift negative) → ``fail``
* neither side builds enough → ``undecided``; the standing book's net gamma
  repriced with spot at the wall gives a separate ``lean``
* spot already through the wall → ``broken``

This is a heuristic. Volume cannot tell an opening trade from a closing one,
and nothing here knows who is long the options. No published study tests
this rule directly; see ``docs/research/gamma-drift.md``.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping, Sequence

from .gamma_resistance import (
    DEFAULT_RATE,
    TENOR_FLOOR_YEARS,
    _bs_gamma,
    _first,
    _net_revalued,
    _number,
    _parse_leg,
    _provider_gamma,
    _round,
    _row_dte,
    _usable_iv,
    _usable_yield,
    gamma_resistance_from_chain,
)

# A strike within this fraction of spot of the wall counts as "at the wall".
WALL_ZONE_PCT = 0.005
# Spot within this fraction of a wall is testing it; beyond it the other way is broken.
ENGAGE_PCT = 0.005
# Net zone flow over the window, as a share of the wall's standing OI gamma,
# needed before calling a side. Below it the wall is undecided.
BUILD_SHARE_MIN = 0.02
# Total zone flow below this share of the wall is a quiet tape, not a balanced one.
ACTIVITY_SHARE_MIN = 0.03
WINDOW_MINUTES = 30
MAX_SAMPLES = 4000


@dataclass
class _Sample:
    t: datetime
    spot: float
    book_net_m: float | None
    call_flow: float
    put_flow: float  # <= 0
    cum_net: float
    zone: dict[str, tuple[float, float]]  # wall side -> (call flow, put flow) this interval
    zone_cum: dict[str, float]
    opening: bool


@dataclass
class _Wall:
    side: str
    level: float
    zone_lo: float
    zone_hi: float


@dataclass
class DriftSession:
    symbol: str
    max_dte: int
    session_date: str
    rate: float = DEFAULT_RATE
    walls: dict[str, _Wall] = field(default_factory=dict)
    walls_locked: bool = False
    last_volume: dict[str, float] = field(default_factory=dict)
    samples: list[_Sample] = field(default_factory=list)
    strike_flow: dict[float, list[float]] = field(default_factory=dict)
    book: dict[str, Any] | None = None
    net_at_wall_m: dict[str, float | None] = field(default_factory=dict)
    zone_oi_m: dict[str, float] = field(default_factory=dict)
    source: str = "unknown"
    delayed: bool = True
    warnings: list[str] = field(default_factory=list)
    # Held by the caller across "is a sample due?" and ingest, so two polls cannot interleave.
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def last_time(self) -> datetime | None:
        return self.samples[-1].t if self.samples else None

    def ingest(
        self,
        rows: Sequence[Mapping[str, Any]],
        *,
        spot: float | None,
        t: datetime,
        source: str,
        delayed: bool,
        warnings: Sequence[str] = (),
    ) -> None:
        """Fold one chain snapshot into the session."""
        self.source = source
        self.delayed = delayed
        self.warnings = list(warnings)
        book = gamma_resistance_from_chain(
            rows, spot=spot, asof=t, now=t, max_dte=self.max_dte, min_dte=0, rate=self.rate
        )
        self.book = book
        spot = book.get("spot")
        if not book.get("measurable") or spot is None:
            return
        if not self.walls_locked:
            self._lock_walls(book, spot)
        self._refresh_wall_book(rows, book, spot, t)
        self._ingest_flow(rows, spot=spot, t=t, book_net_m=book.get("net_gamma_m"))

    def _lock_walls(self, book: Mapping[str, Any], spot: float) -> None:
        half = spot * WALL_ZONE_PCT
        for side, key in (("call", "call_resistance"), ("put", "put_wall")):
            level = (book.get(key) or {}).get("level")
            if level is None:
                continue
            self.walls[side] = _Wall(side, float(level), float(level) - half, float(level) + half)
        self.walls_locked = bool(self.walls)

    def _refresh_wall_book(
        self,
        rows: Sequence[Mapping[str, Any]],
        book: Mapping[str, Any],
        spot: float,
        t: datetime,
    ) -> None:
        by_strike = book.get("by_strike") or []
        legs = []
        for row in rows:
            leg, skip, _ = _parse_leg(
                row, spot=spot, asof=t, min_dte=0, max_dte=self.max_dte, rate=self.rate
            )
            if not skip and leg is not None:
                legs.append(leg)
        for side, wall in self.walls.items():
            self.zone_oi_m[side] = sum(
                float(row.get("abs_gex_m") or 0.0)
                for row in by_strike
                if wall.zone_lo <= float(row["strike"]) <= wall.zone_hi
            )
            at_wall = _net_revalued(legs, wall.level, self.rate)
            self.net_at_wall_m[side] = at_wall / 1e6 if at_wall is not None else None

    def _ingest_flow(
        self,
        rows: Sequence[Mapping[str, Any]],
        *,
        spot: float,
        t: datetime,
        book_net_m: float | None,
    ) -> None:
        opening = not self.samples
        call_flow = put_flow = 0.0
        zone = {side: [0.0, 0.0] for side in self.walls}
        for row in rows:
            parsed = _flow_leg(row, spot=spot, asof=t, max_dte=self.max_dte, rate=self.rate)
            if parsed is None:
                continue
            key, right, strike, volume, per_contract = parsed
            previous = self.last_volume.get(key)
            self.last_volume[key] = volume
            if previous is None:
                traded = volume
            elif volume >= previous:
                traded = volume - previous
            else:
                # Cumulative volume went backwards: a provider reset, not a trade.
                traded = 0.0
            if traded <= 0:
                continue
            dollar = traded * per_contract
            cell = self.strike_flow.setdefault(strike, [0.0, 0.0])
            if right == "call":
                call_flow += dollar
                cell[0] += dollar
            else:
                put_flow -= dollar
                cell[1] -= dollar
            for side, wall in self.walls.items():
                if wall.zone_lo <= strike <= wall.zone_hi:
                    if right == "call":
                        zone[side][0] += dollar
                    else:
                        zone[side][1] -= dollar
        previous_cum = self.samples[-1].cum_net if self.samples else 0.0
        previous_zone = self.samples[-1].zone_cum if self.samples else {}
        sample = _Sample(
            t=t,
            spot=spot,
            book_net_m=book_net_m,
            call_flow=call_flow,
            put_flow=put_flow,
            cum_net=previous_cum + call_flow + put_flow,
            zone={side: (cells[0], cells[1]) for side, cells in zone.items()},
            zone_cum={
                side: previous_zone.get(side, 0.0) + cells[0] + cells[1]
                for side, cells in zone.items()
            },
            opening=opening,
        )
        self.samples.append(sample)
        if len(self.samples) > MAX_SAMPLES:
            # Keep the opening lump: dropping it would silently shift every cumulative line.
            del self.samples[1 : len(self.samples) - MAX_SAMPLES + 1]

    def payload(self) -> dict[str, Any]:
        book = self.book or {}
        spot = self.samples[-1].spot if self.samples else book.get("spot")
        measurable = bool(self.samples) and bool(self.walls)
        reason = None
        if not measurable:
            reason = book.get("reason") or ("no_walls" if self.samples else "unmeasured")
        return {
            "symbol": self.symbol,
            "max_dte": self.max_dte,
            "session_date": self.session_date,
            "source": self.source,
            "delayed": self.delayed,
            "asof": self.last_time.isoformat() if self.last_time else book.get("asof"),
            "spot": spot,
            "measurable": measurable,
            "reason": reason,
            "zero_gamma": book.get("zero_gamma"),
            "walls": {
                "call": self._wall_read("call", spot),
                "put": self._wall_read("put", spot),
            },
            "series": [_point(sample) for sample in self.samples],
            "strike_flow": [
                {
                    "strike": _round(strike, 4),
                    "call_m": _round(cells[0] / 1e6, 6),
                    "put_m": _round(cells[1] / 1e6, 6),
                }
                for strike, cells in sorted(self.strike_flow.items())
            ],
            "window_minutes": WINDOW_MINUTES,
            "thresholds": {
                "engage_pct": ENGAGE_PCT,
                "build_share": BUILD_SHARE_MIN,
                "activity_share": ACTIVITY_SHARE_MIN,
            },
            "warnings": list(self.warnings),
            "method": (
                "Intraday volume per contract, differenced between live chain snapshots and "
                "priced as dollar-gamma per 1% at the current spot. Calls positive, puts "
                "negative. Walls fixed at the session's first snapshot."
            ),
        }

    def _wall_read(self, side: str, spot: float | None) -> dict[str, Any] | None:
        wall = self.walls.get(side)
        if wall is None or spot is None or spot <= 0:
            return None
        oi_m = self.zone_oi_m.get(side, 0.0)
        window = self._window_samples()
        call_m = sum(sample.zone.get(side, (0.0, 0.0))[0] for sample in window) / 1e6
        put_m = sum(sample.zone.get(side, (0.0, 0.0))[1] for sample in window) / 1e6
        net_m = call_m + put_m
        build = net_m / oi_m if oi_m > 0 else None
        activity = (call_m - put_m) / oi_m if oi_m > 0 else None
        distance = (wall.level - spot) / spot
        engaged = abs(distance) <= ENGAGE_PCT
        broken = (side == "put" and spot < wall.level * (1 - ENGAGE_PCT)) or (
            side == "call" and spot > wall.level * (1 + ENGAGE_PCT)
        )
        at_wall = self.net_at_wall_m.get(side)
        lean: str | None = None
        lean_reason: str | None = None
        if build is None:
            state = "unmeasured"
        elif broken:
            state = "broken"
        elif build >= BUILD_SHARE_MIN:
            state = "hold"
        elif build <= -BUILD_SHARE_MIN:
            state = "fail"
        else:
            state = "undecided"
            lean, lean_reason = _lean(at_wall)
        since_open = bool(window) and window[0].opening
        return {
            "side": side,
            "level": _round(wall.level, 4),
            "zone_lo": _round(wall.zone_lo, 4),
            "zone_hi": _round(wall.zone_hi, 4),
            "oi_gamma_m": _round(oi_m, 6),
            "engaged": engaged,
            "distance_pct": _round(distance, 6),
            "window_call_m": _round(call_m, 6),
            "window_put_m": _round(put_m, 6),
            "window_net_m": _round(net_m, 6),
            "build_share": _round(build, 6),
            "activity_share": _round(activity, 6),
            "state": state,
            "lean": lean,
            "lean_reason": lean_reason,
            "net_gamma_at_wall_m": _round(at_wall, 6),
            "sentence": _sentence(side, state, build, activity, lean, since_open),
        }

    def _window_samples(self) -> list[_Sample]:
        """Samples inside the trailing window. The opening lump counts only when alone."""
        if not self.samples:
            return []
        cutoff = self.samples[-1].t - timedelta(minutes=WINDOW_MINUTES)
        recent = [s for s in self.samples if s.t > cutoff and not s.opening]
        if recent:
            return recent
        return [self.samples[0]] if self.samples[0].opening else []


def _flow_leg(
    row: Mapping[str, Any],
    *,
    spot: float,
    asof: datetime,
    max_dte: int,
    rate: float,
) -> tuple[str, str, float, float, float] | None:
    """(key, right, strike, cumulative volume, dollar-gamma per contract) or None."""
    right = str(_first(row, "right", "contract_type", "option_type", "type") or "").strip().lower()
    if right in {"c", "call", "calls"}:
        right = "call"
    elif right in {"p", "put", "puts"}:
        right = "put"
    else:
        return None
    strike = _number(_first(row, "strike", "strike_price"))
    volume = _number(_first(row, "volume", "volume_today"))
    if strike is None or strike <= 0 or volume is None or volume < 0:
        return None
    dte = _row_dte(row, asof)
    if dte is None or dte < 0 or dte > max_dte:
        return None
    years = TENOR_FLOOR_YEARS if dte == 0 else dte / 365.0
    iv, _ = _usable_iv(_first(row, "iv", "implied_vol", "impliedVolatility"))
    gamma = None
    if iv is not None:
        gamma = _bs_gamma(
            spot=spot,
            strike=strike,
            years=years,
            iv=iv,
            rate=rate,
            yield_rate=_usable_yield(_first(row, "dividend_yield", "yield_rate", "q")),
        )
    if gamma is None or gamma <= 0:
        gamma = _provider_gamma(_first(row, "gamma"))
    if gamma is None:
        return None
    multiplier = _number(_first(row, "multiplier", "contract_multiplier")) or 100.0
    if multiplier <= 0:
        return None
    occ = str(_first(row, "occ_symbol", "contractSymbol", "contract_symbol") or "").strip()
    expiry = _first(row, "expiry", "expiration", "expiration_date")
    key = occ.upper() or f"{expiry}|{dte}|{right}|{strike:g}"
    return key, right, strike, volume, multiplier * gamma * spot * spot * 0.01


def _lean(net_at_wall_m: float | None) -> tuple[str | None, str | None]:
    if net_at_wall_m is None:
        return None, "The standing book cannot be repriced at the wall."
    if net_at_wall_m > 0:
        return "hold", "Net gamma is positive with spot at the wall, so hedging dampens the test."
    if net_at_wall_m < 0:
        return "break", "Net gamma is negative with spot at the wall, so hedging extends the move."
    return None, "Net gamma is flat with spot at the wall."


def _sentence(
    side: str,
    state: str,
    build: float | None,
    activity: float | None,
    lean: str | None,
    since_open: bool,
) -> str:
    name = "call wall" if side == "call" else "put wall"
    span = "since the open" if since_open else f"in the last {WINDOW_MINUTES} minutes"
    share = f"{abs(build) * 100:.0f}% of the wall" if build is not None else ""
    if state == "unmeasured":
        return f"The {name} has no standing gamma to measure against."
    if state == "broken":
        return f"Spot is through the {name}."
    if state == "hold":
        return f"Calls are building at the {name} {span} (+{share}). Positive drift: leans hold."
    if state == "fail":
        return f"Puts are building at the {name} {span} (−{share}). Negative drift: leans fail."
    quiet = activity is not None and activity < ACTIVITY_SHARE_MIN
    head = (
        f"Little is trading at the {name} {span}."
        if quiet
        else f"Calls and puts are trading evenly at the {name} {span}."
    )
    if lean == "hold":
        return head + " The standing book leans hold."
    if lean == "break":
        return head + " The standing book leans break."
    return head


def _point(sample: _Sample) -> dict[str, Any]:
    return {
        "t": sample.t.isoformat(),
        "spot": _round(sample.spot, 4),
        "book_net_m": sample.book_net_m,
        "call_flow_m": _round(sample.call_flow / 1e6, 6),
        "put_flow_m": _round(sample.put_flow / 1e6, 6),
        "cum_net_m": _round(sample.cum_net / 1e6, 6),
        "call_wall_cum_m": _round(sample.zone_cum["call"] / 1e6, 6)
        if "call" in sample.zone_cum
        else None,
        "put_wall_cum_m": _round(sample.zone_cum["put"] / 1e6, 6)
        if "put" in sample.zone_cum
        else None,
        "opening": sample.opening,
    }


class GammaDriftTracker:
    """One drift session per (symbol, max_dte), reset when the session date changes."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[tuple[str, int], DriftSession] = {}

    def session(self, symbol: str, max_dte: int, session_date: str) -> DriftSession:
        key = (symbol.upper(), max_dte)
        with self._lock:
            current = self._sessions.get(key)
            if current is None or current.session_date != session_date:
                current = DriftSession(symbol.upper(), max_dte, session_date)
                self._sessions[key] = current
            return current


def empty_payload(symbol: str, max_dte: int, reason: str, warnings: Sequence[str]) -> dict:
    session = DriftSession(symbol.upper(), max_dte, datetime.now(timezone.utc).date().isoformat())
    session.warnings = list(warnings)
    payload = session.payload()
    payload["reason"] = reason
    payload["session_date"] = None
    return payload
