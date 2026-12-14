"""
FRED 适配器 — 美联储经济数据
"""

import os
import requests

from . import SourceAdapter, SourceResult


# 需要 FRED 服务端直接算「同比 %」的序列（units=pc1）。
# 教训（2026-12-14）：PCEPILFE / CPIAUCSL 是指数水平值（131.3 / 337.2），
# 原先乘 0.01 当成同比，导致 us_core_pce_yy=1.31、us_cpi_yy=3.37 全错。
FRED_UNITS = {
    "PCEPILFE": "pc1",
    "CPIAUCSL": "pc1",
    "CPILFESL": "pc1",
    "PCEPI": "pc1",
    "CPITRNSL": "pc1",
}

# 只对「原始单位需要换算」的序列保留倍率
FRED_MULTIPLIERS = {
    "BAMLH0A0HYM2": 100,
}

# 同比类指标合理值域（%）。超出即视为口径错误，宁可置空也不出数。
FRED_PLAUSIBLE = {
    "us_core_pce_yy": (-8.0, 15.0),
    "us_cpi_yy": (-8.0, 25.0),
    "us_core_cpi_yy": (-8.0, 25.0),
}

FRED_SERIES = {
    "spx": "SP500",
    "vix": "VIXCLS",
    "move_idx": "MOVE",
    "us_10y_yield": "DGS10",
    "us_2y_yield": "DGS2",
    "us_core_pce_yy": "PCEPILFE",
    "us_cpi_yy": "CPIAUCSL",
    "us_core_cpi_yy": "CPILFESL",
    "us_ism_pmi": "NAPMPMI",
    "fed_balance_sheet": "WALCL",
    "on_rrp_balance": "RRPONTSYD",
    "fed_funds_rate": "FEDFUNDS",
    "dxy_idx": "DTWEXBGS",
    "hy_spread_oas": "BAMLH0A0HYM2",
    "ted_spread": "TEDRATE",
    "btc_usd": "CBBTCUSD",
    "gold_spot_fred": "GOLDAMGBD228NLBM",
    "wti_oil_fred": "DCOILWTICO",
    "usd_cnh_fred": "DEXCHUS",
    "usd_jpy": "DEXJPUS",
}


def fetch_fred_series(series_id: str, api_key: str = "") -> SourceResult:
    if not api_key:
        api_key = os.getenv("FRED_API_KEY", "")

    if not api_key:
        return SourceResult(value=None, source="FRED", date=None, quality="fallback", error="FRED_API_KEY not set")

    url = "https://api.stlouisfed.org/fred/series/observations"
    params = {
        "series_id": series_id,
        "api_key": api_key,
        "file_type": "json",
        "sort_order": "desc",
        "limit": 1,
    }
    if series_id in FRED_UNITS:
        # 让 FRED 服务端直接返回同比（percent change from year ago）
        params["units"] = FRED_UNITS[series_id]

    last_err = None
    data = None
    for attempt in range(2):
        try:
            resp = requests.get(url, params=params, timeout=25)
            if resp.status_code != 200:
                last_err = f"HTTP {resp.status_code}: {resp.text[:200]}"
                continue
            data = resp.json()
            last_err = None
            break
        except Exception as e:
            last_err = f"{type(e).__name__}: {e}"
            data = None
    if last_err is not None or data is None:
        return SourceResult(value=None, source="FRED", date=None, quality="fallback", error=last_err or "empty response")

    try:
        if "error" in data:
            return SourceResult(value=None, source="FRED", date=None, quality="fallback", error=data.get("error", "unknown"))
        if "observations" not in data or not data["observations"]:
            return SourceResult(value=None, source="FRED", date=None, quality="fallback", error="no observations")

        obs = data["observations"][0]
        val_str = obs["value"]
        if val_str == "." or val_str is None:
            return SourceResult(value=None, source="FRED", date=obs["date"], quality="fallback", error="null value")

        val = float(val_str)
        if series_id in FRED_MULTIPLIERS:
            val = val * FRED_MULTIPLIERS[series_id]

        return SourceResult(value=val, source="FRED", date=obs["date"], quality="live")
    except Exception as e:
        return SourceResult(value=None, source="FRED", date=None, quality="fallback", error=str(e))


class FredAdapter(SourceAdapter):
    name = "FRED"

    def fetch(self, symbol: str) -> SourceResult:
        return fetch_fred_series(symbol, os.getenv("FRED_API_KEY", ""))

    def fetch_all(self) -> dict[str, SourceResult]:
        out = super().fetch_all(FRED_SERIES)
        return check_plausible(out)


def check_plausible(results: dict[str, SourceResult]) -> dict[str, SourceResult]:
    """同比类字段值域校验：拦下「指数水平值被当同比」这类口径错误"""
    for field, (lo, hi) in FRED_PLAUSIBLE.items():
        node = results.get(field)
        if node is None or node.value is None:
            continue
        if not (lo <= node.value <= hi):
            results[field] = SourceResult(
                value=None,
                source="FRED",
                date=node.date,
                quality="fallback",
                error=f"值域异常: {node.value} 不在 [{lo},{hi}]，疑似口径错误(水平值当作同比)，已置空",
            )
    return results


def fetch_all_fred() -> dict[str, SourceResult]:
    return FredAdapter().fetch_all()
