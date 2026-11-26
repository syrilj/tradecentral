"""Net gamma drift: intraday volume at the walls, and the hold / fail read."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from edge.daily_plays.gamma_drift import (
    ACTIVITY_SHARE_MIN,
    WINDOW_MINUTES,
    DriftSession,
    GammaDriftTracker,
)

T0 = datetime(2026, 11, 24, 15, 0, tzinfo=timezone.utc)
EXPIRY = (T0.date() + timedelta(days=3)).isoformat()


def _row(right: str, strike: float, *, oi: float, volume: float, iv: float = 0.25) -> dict:
    return {
        "right": right,
        "strike": strike,
        "open_interest": oi,
        "volume": volume,
        "iv": iv,
        "expiry": EXPIRY,
        "occ_symbol": f"X{EXPIRY}{right[0]}{strike:g}",
        "multiplier": 100,
    }


def _chain(volumes: dict[tuple[str, float], float] | None = None) -> list[dict]:
    """Call wall at 105, put wall at 95, a thin book elsewhere."""
    volumes = volumes or {}
    rows = []
    for strike in range(90, 111):
        call_oi = 20_000 if strike == 105 else 500
        put_oi = 20_000 if strike == 95 else 500
        rows.append(_row("call", strike, oi=call_oi, volume=volumes.get(("call", strike), 0)))
        rows.append(_row("put", strike, oi=put_oi, volume=volumes.get(("put", strike), 0)))
    return rows


def _session() -> DriftSession:
    return DriftSession("XYZ", 7, T0.date().isoformat())


def _feed(session: DriftSession, rows: list[dict], *, spot: float, minutes: float) -> None:
    session.ingest(
        rows, spot=spot, t=T0 + timedelta(minutes=minutes), source="test", delayed=False
    )


def test_walls_lock_on_first_snapshot() -> None:
    s = _session()
    _feed(s, _chain(), spot=100.0, minutes=0)
    payload = s.payload()
    assert payload["measurable"] is True
    assert payload["walls"]["call"]["level"] == 105
    assert payload["walls"]["put"]["level"] == 95
    # Walls stay put even when spot moves enough to change "above spot".
    _feed(s, _chain(), spot=106.0, minutes=5)
    assert s.payload()["walls"]["call"]["level"] == 105


def test_opening_lump_then_interval_differences() -> None:
    s = _session()
    _feed(s, _chain({("call", 100): 1000}), spot=100.0, minutes=0)
    _feed(s, _chain({("call", 100): 1500}), spot=100.0, minutes=1)
    series = s.payload()["series"]
    assert series[0]["opening"] is True and series[1]["opening"] is False
    assert series[0]["call_flow_m"] > 0
    # 500 contracts in the interval against 1000 in the lump, same spot and gamma.
    assert series[1]["call_flow_m"] == pytest.approx(series[0]["call_flow_m"] / 2, rel=1e-4)
    assert series[1]["cum_net_m"] == pytest.approx(
        series[0]["call_flow_m"] + series[1]["call_flow_m"], rel=1e-4
    )


def test_volume_going_backwards_is_not_a_trade() -> None:
    s = _session()
    _feed(s, _chain({("put", 99): 800}), spot=100.0, minutes=0)
    _feed(s, _chain({("put", 99): 300}), spot=100.0, minutes=1)
    assert s.payload()["series"][1]["put_flow_m"] == 0


def test_puts_building_at_put_wall_reads_fail() -> None:
    s = _session()
    _feed(s, _chain(), spot=100.0, minutes=0)
    _feed(s, _chain({("put", 95): 6000}), spot=95.3, minutes=10)
    wall = s.payload()["walls"]["put"]
    assert wall["engaged"] is True
    assert wall["window_put_m"] < 0 and wall["window_call_m"] == 0
    assert wall["state"] == "fail"
    assert wall["lean"] is None


def test_calls_building_at_put_wall_reads_hold() -> None:
    s = _session()
    _feed(s, _chain(), spot=100.0, minutes=0)
    _feed(s, _chain({("call", 95): 6000}), spot=95.3, minutes=10)
    wall = s.payload()["walls"]["put"]
    assert wall["state"] == "hold"
    assert wall["build_share"] > 0


def test_same_rule_at_call_wall() -> None:
    s = _session()
    _feed(s, _chain(), spot=100.0, minutes=0)
    _feed(s, _chain({("put", 105): 6000}), spot=104.6, minutes=10)
    assert s.payload()["walls"]["call"]["state"] == "fail"


def test_quiet_wall_is_undecided_with_book_lean() -> None:
    s = _session()
    _feed(s, _chain(), spot=100.0, minutes=0)
    _feed(s, _chain({("call", 95): 5, ("put", 95): 5}), spot=95.3, minutes=10)
    wall = s.payload()["walls"]["put"]
    assert wall["state"] == "undecided"
    assert wall["activity_share"] < ACTIVITY_SHARE_MIN
    # Heavy put OI at 95: repriced with spot at the wall, net gamma is negative.
    assert wall["net_gamma_at_wall_m"] < 0
    assert wall["lean"] == "break"
    assert wall["lean_reason"]


def test_spot_through_the_wall_is_broken() -> None:
    s = _session()
    _feed(s, _chain(), spot=100.0, minutes=0)
    _feed(s, _chain({("call", 95): 6000}), spot=93.0, minutes=10)
    assert s.payload()["walls"]["put"]["state"] == "broken"


def test_window_drops_old_flow_and_opening_lump() -> None:
    s = _session()
    _feed(s, _chain({("put", 95): 9000}), spot=100.0, minutes=0)
    _feed(s, _chain({("put", 95): 9000}), spot=100.0, minutes=5)
    _feed(s, _chain({("put", 95): 9000}), spot=100.0, minutes=5 + WINDOW_MINUTES + 1)
    wall = s.payload()["walls"]["put"]
    # The lump is excluded once later samples exist and nothing traded since.
    assert wall["window_put_m"] == 0
    assert wall["state"] == "undecided"


def test_opening_lump_alone_reads_since_the_open() -> None:
    s = _session()
    _feed(s, _chain({("put", 95): 6000}), spot=100.0, minutes=0)
    wall = s.payload()["walls"]["put"]
    assert wall["state"] == "fail"
    assert "since the open" in wall["sentence"]


def test_unmeasurable_book_has_no_series() -> None:
    s = _session()
    _feed(s, [], spot=100.0, minutes=0)
    payload = s.payload()
    assert payload["measurable"] is False
    assert payload["series"] == []
    assert payload["walls"] == {"call": None, "put": None}


def test_strike_flow_carries_signed_session_totals() -> None:
    s = _session()
    _feed(s, _chain({("call", 101): 100, ("put", 99): 100}), spot=100.0, minutes=0)
    flow = {row["strike"]: row for row in s.payload()["strike_flow"]}
    assert flow[101]["call_m"] > 0 and flow[101]["put_m"] == 0
    assert flow[99]["put_m"] < 0


def test_contracts_outside_window_are_ignored() -> None:
    s = DriftSession("XYZ", 1, T0.date().isoformat())
    _feed(s, _chain({("call", 100): 1000}), spot=100.0, minutes=0)
    # The 3-day expiry is outside a 1-day window, so nothing is measured at all.
    assert s.payload()["measurable"] is False


def test_tracker_resets_on_new_session_date() -> None:
    tracker = GammaDriftTracker()
    first = tracker.session("xyz", 7, "2026-11-24")
    assert tracker.session("XYZ", 7, "2026-11-24") is first
    assert tracker.session("XYZ", 7, "2026-11-25") is not first
    assert tracker.session("XYZ", 30, "2026-11-25") is not first
