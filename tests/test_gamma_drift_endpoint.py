"""GET /api/gamma/drift — route parsing and sampling cadence. No provider is touched."""

from __future__ import annotations

import io
import json
from datetime import datetime, timedelta, timezone

from edge.daily_plays.gamma_drift import GammaDriftTracker
from edge.tools import api_server


class _FakeSocket:
    def __init__(self, request_bytes: bytes):
        self.rfile = io.BytesIO(request_bytes)
        self.wfile = io.BytesIO()

    def makefile(self, mode="r", buffering=None):
        return self.rfile if "r" in mode else self.wfile

    def sendall(self, b: bytes):
        self.wfile.write(b)


class _FakeServer:
    server_name = "127.0.0.1"
    server_port = 8787


def _request(path: str):
    raw = f"GET {path} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n".encode()
    sock = _FakeSocket(raw)
    api_server.ApiRequestHandler(sock, ("127.0.0.1", 12345), _FakeServer())  # type: ignore[arg-type]
    sock.wfile.seek(0)
    header, _, body = sock.wfile.read().partition(b"\r\n\r\n")
    status = int(header.decode().split("\r\n")[0].split(" ")[1])
    return status, json.loads(body.decode())


def _setup(monkeypatch, chain):
    monkeypatch.setenv("EDGE_REQUIRE_AUTH", "0")
    monkeypatch.delenv("CLERK_JWT_KEY", raising=False)
    monkeypatch.delenv("CLERK_AUTHORIZED_PARTIES", raising=False)
    monkeypatch.setattr(api_server, "_GAMMA_DRIFT", GammaDriftTracker())
    calls = {"n": 0}

    def fake_chain(symbol, max_dte):
        calls["n"] += 1
        return chain(calls["n"])

    monkeypatch.setattr(api_server, "_gamma_drift_chain", fake_chain)
    return calls


def _rows(put_volume: float) -> list[dict]:
    expiry = (datetime.now(timezone.utc).date() + timedelta(days=3)).isoformat()
    rows = []
    for strike in range(90, 111):
        for right, wall in (("call", 105), ("put", 95)):
            rows.append(
                {
                    "right": right,
                    "strike": strike,
                    "expiry": expiry,
                    "open_interest": 20_000 if strike == wall else 500,
                    "volume": put_volume if (right == "put" and strike == 95) else 0,
                    "iv": 0.25,
                    "occ_symbol": f"X{right}{strike}",
                }
            )
    return rows


def test_bad_symbol_and_dte_are_400(monkeypatch):
    _setup(monkeypatch, lambda n: ([], None, "unavailable", True, []))
    assert _request("/api/gamma/drift?symbol=")[0] == 400
    assert _request("/api/gamma/drift?symbol=SPY&max_dte=abc")[0] == 400


def test_no_chain_is_an_honest_empty_read(monkeypatch):
    _setup(monkeypatch, lambda n: ([], None, "unavailable", True, ["Delayed chain unavailable"]))
    status, body = _request("/api/gamma/drift?symbol=SPY&max_dte=7")
    assert status == 200
    assert body["measurable"] is False
    assert body["reason"] == "chain_unavailable"
    assert body["series"] == []
    assert body["warnings"] == ["Delayed chain unavailable"]


def test_polls_inside_the_interval_reuse_the_sample(monkeypatch):
    calls = _setup(monkeypatch, lambda n: (_rows(1000 * n), 100.0, "lse_live", False, []))
    _, first = _request("/api/gamma/drift?symbol=SPY&max_dte=7")
    _, second = _request("/api/gamma/drift?symbol=SPY&max_dte=7")
    assert calls["n"] == 1
    assert first["series"] == second["series"]
    assert first["walls"]["put"]["level"] == 95
    assert first["source"] == "lse_live" and first["delayed"] is False


def test_due_poll_appends_a_sample(monkeypatch):
    calls = _setup(monkeypatch, lambda n: (_rows(1000 * n), 100.0, "lse_live", False, []))
    monkeypatch.setattr(api_server, "_GAMMA_DRIFT_MIN_INTERVAL_S", 0.0)
    _request("/api/gamma/drift?symbol=SPY&max_dte=7")
    _, body = _request("/api/gamma/drift?symbol=SPY&max_dte=7")
    assert calls["n"] == 2
    assert len(body["series"]) == 2
    assert body["series"][1]["put_flow_m"] < 0
    assert body["series"][1]["opening"] is False


def test_provider_gap_keeps_the_last_good_sample(monkeypatch):
    def chain(n):
        if n == 1:
            return _rows(1000), 100.0, "lse_live", False, []
        return [], None, "unavailable", True, ["Live chain unavailable: timeout"]

    _setup(monkeypatch, chain)
    monkeypatch.setattr(api_server, "_GAMMA_DRIFT_MIN_INTERVAL_S", 0.0)
    _request("/api/gamma/drift?symbol=SPY&max_dte=7")
    _, body = _request("/api/gamma/drift?symbol=SPY&max_dte=7")
    assert body["measurable"] is True
    assert len(body["series"]) == 1
    assert "Showing the last good sample." in body["warnings"]
