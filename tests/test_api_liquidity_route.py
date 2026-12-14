from edge.tests.test_api_server_security import _no_auth, _request


def test_liquidity_analyze_reports_unavailable_in_the_view_contract(monkeypatch):
    _no_auth(monkeypatch)
    res = _request("GET", "/api/liquidity/analyze?symbol=SPY&timeframe=5m&range=session")
    assert res.status == 200
    body = res.json()
    assert body["available"] is False
    assert body["reason"]
