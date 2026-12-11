"""年初至今（YTD）基准适配器

职责：为股票指数补一个「年初首个交易日收盘价」，用来算 YTD 涨跌幅。
不碰任何评分/信号逻辑；拿不到就返回 None，由展示层显示「未采集」，绝不编造。

数据源多源兜底（本机实测连通的一个即可）：
- 沪深300：东财 stock_zh_index_daily_em → 腾讯 stock_zh_index_daily_tx → 新浪 stock_zh_index_daily
- 恒生指数：新浪 stock_hk_index_daily_sina → 东财 stock_hk_index_daily_em
- 标普500：新浪 index_us_stock_sina(.INX)
- 日经225：Yahoo Chart（^N225，range=ytd）；Yahoo 403 时返回 None

YTD 口径：以「今年第一个有收盘价的交易日」为基准。
current 由调用方传入（即 assets 里既有的当前点位），因此 YTD 的分母来自历史序列、
分子沿用页面展示值；若两者来源不同会在 start_source 里标注，展示层可据此说明。
"""

import warnings
warnings.filterwarnings('ignore')

from datetime import date

# 每个指数的候选取数方案：(akshare 函数名, kwargs)
def _plans(key):
    year = date.today().year
    return {
        "hs300": [
            ("stock_zh_index_daily_em", {"symbol": "sh000300"}),
            ("stock_zh_index_daily_tx", {"symbol": "sh000300"}),
            ("stock_zh_index_daily", {"symbol": "sh000300"}),
        ],
        "hsi": [
            ("stock_hk_index_daily_sina", {"symbol": "HSI"}),
            ("stock_hk_index_daily_em", {"symbol": "HSI"}),
        ],
        "spx": [
            ("index_us_stock_sina", {"symbol": ".INX"}),
        ],
    }.get(key, [])


def _year_start_close(df, year):
    """从日线 DataFrame 里取本年首个交易日收盘价；返回 (date_str, close) 或 None"""
    if df is None or len(df) == 0:
        return None
    if "date" not in df.columns or "close" not in df.columns:
        return None
    d = df[["date", "close"]].copy()
    d["date"] = d["date"].astype(str)
    y = d[d["date"].str.startswith(str(year))]
    y = y[y["close"].notna()]
    if len(y) == 0:
        return None
    row = y.iloc[0]
    try:
        close = float(row["close"])
    except (TypeError, ValueError):
        return None
    if close <= 0:
        return None
    return str(row["date"])[:10], close


def fetch_year_start(key, year=None):
    """取单个指数的年初基准；返回 {date, value, source} 或 None"""
    year = year or date.today().year
    try:
        import akshare as ak
    except Exception:
        return None
    for fn_name, kwargs in _plans(key):
        fn = getattr(ak, fn_name, None)
        if fn is None:
            continue
        try:
            df = fn(**kwargs)
            r = _year_start_close(df, year)
            if r:
                return {"date": r[0], "value": r[1], "source": fn_name}
        except Exception:
            continue
    # 日经225：Yahoo Chart 是唯一可用源；403/断连时返回 None
    if key == "nk225":
        try:
            import json
            import urllib.parse
            import urllib.request
            url = (
                "https://query1.finance.yahoo.com/v8/finance/chart/"
                f"{urllib.parse.quote('^N225')}?period1=0&interval=1d"
            )
            req = urllib.request.Request(
                url, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"}
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8", "replace"))
            result = (data.get("chart", {}).get("result") or [{}])[0]
            ts = result.get("timestamp") or []
            closes = (result.get("indicators", {}).get("quote", [{}])[0].get("close") or [])
            pairs = [(t, c) for t, c in zip(ts, closes) if c is not None]
            for t, c in pairs:
                d = date.fromtimestamp(t)
                if d.year == year:
                    return {"date": d.isoformat(), "value": float(c), "source": "YahooChart"}
        except Exception:
            return None
    return None


def attach_ytd(assets_out):
    """给 assets_out 里的股票指数附加 ytd / ytd_start / ytd_start_date / ytd_source。

    current 使用 assets_out 里既有的 value（与页面点位一致）。
    年初基准拿不到时写 None，展示层显示「未采集」。
    """
    year = date.today().year
    for key in ("hs300", "hsi", "nk225", "spx"):
        item = assets_out.get(key)
        if not isinstance(item, dict):
            continue
        current = item.get("value")
        start = fetch_year_start(key, year)
        if start and current is not None:
            try:
                cur = float(current)
                item["ytd"] = round((cur / start["value"] - 1) * 100, 2)
                item["ytd_start"] = start["value"]
                item["ytd_start_date"] = start["date"]
                item["ytd_source"] = start["source"]
            except (TypeError, ValueError, ZeroDivisionError):
                item["ytd"] = None
        else:
            item["ytd"] = None
            item["ytd_start"] = start["value"] if start else None
            item["ytd_start_date"] = start["date"] if start else None
            item["ytd_source"] = start["source"] if start else None
    return assets_out
