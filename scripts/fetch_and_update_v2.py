"""
每日数据拉取脚本 v2 — 多源备份版
拉取 FRED + yfinance + AKShare → merge → 分层存储 → 推送 GitHub
"""

import base64, os, sys, json, math, requests, socket
from datetime import date, datetime
from pathlib import Path
import warnings
warnings.filterwarnings('ignore')

# 止血：akshare/requests 内部调用无显式超时，网络抖动时可能无限挂起；
# 设置全局 socket 超时，单接口 30s 未返回即抛异常被各 try/except 捕获跳过。
socket.setdefaulttimeout(30)

if sys.platform == 'win32':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')

SCRIPT_DIR = Path(__file__).parent
DATA_DIR = SCRIPT_DIR.parent / "data"
sys.path.insert(0, str(SCRIPT_DIR))

from source_adapters.fred_adapter import fetch_all_fred
from source_adapters.akshare_adapter import fetch_all_akshare
from source_adapters.yahoo_chart_adapter import fetch_yahoo_assets
from source_adapters.ytd_adapter import attach_ytd
from source_adapters.supplement_adapter import fetch_all_supplements
import merge, storage, change_report

FRED_API_KEY = os.getenv("FRED_API_KEY", "")
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "")
GITHUB_OWNER = os.getenv("GITHUB_OWNER", "lj22503")
GITHUB_REPO = os.getenv("GITHUB_REPO", "macroview")
GITHUB_BRANCH = "main"


# ============ 中国数据取值助手 ============
# 历史缺陷：各接口一律用 df.iloc[0] 取"最新"，但 AKShare 各接口行序不一致
# （有的升序有的降序），且列位置硬编码，导致 cn_lpr_1y 取到 5.71（旧贷款基准）、
# cn_ppi_yy 取到 +5.0（错期/错列）等脏数据静默进信号。以下助手统一按"日期列取最大期"。
_DATE_HINTS = ("月份", "日期", "时间", "date", "trade_date", " reporting")


def _parse_period(v):
    """把 '2025年10月份' / '2025-10' / '202510' / Timestamp 统一成可比较的期数字符串。

    月频返回 'YYYYMM'，日频返回 'YYYYMMDD'。
    历史缺陷：早期版本一律粗化到月，日频序列（北向资金）同一月内 30 天同 key，
    sorted 只靠原行序稳定，reversed 之后变成"最旧在前"，3 日累计会取到几年前的数据。
    """
    import re
    import datetime as _dt
    if v is None:
        return None
    if isinstance(v, _dt.datetime):
        return f"{v.year:04d}{v.month:02d}{v.day:02d}"
    if isinstance(v, _dt.date):
        return f"{v.year:04d}{v.month:02d}{v.day:02d}"
    s = str(v).strip()
    if not s or s.lower() in ("nan", "none", "nat"):
        return None
    m = re.search(r"(\d{4})\D+(\d{1,2})\D+(\d{1,2})", s)
    if m:
        return f"{int(m.group(1)):04d}{int(m.group(2)):02d}{int(m.group(3)):02d}"
    m = re.search(r"(\d{4})\D+(\d{1,2})", s)
    if m:
        return f"{int(m.group(1)):04d}{int(m.group(2)):02d}"
    m = re.search(r"(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)", s)
    if m:
        return f"{m.group(1)}{m.group(2)}{m.group(3)}"
    m = re.search(r"(?<!\d)(\d{4})(\d{2})(?!\d)", s)
    if m:
        return f"{m.group(1)}{m.group(2)}"
    return None


def _date_col(df):
    for c in df.columns:
        s = str(c).lower()
        if any(h in s for h in _DATE_HINTS):
            return c
    return None


def _latest_row(df):
    """按日期列返回 (最新行, 期数字符串)。无日期列时才回退末行。"""
    if df is None or len(df) == 0:
        return None, None
    dcol = _date_col(df)
    if dcol is not None:
        pairs = [(_parse_period(v), i) for i, v in enumerate(df[dcol])]
        pairs = [(k, i) for k, i in pairs if k]
        if pairs:
            _, idx = max(pairs)
            return df.iloc[idx], str(df.iloc[idx][dcol])
    return df.iloc[-1], None


def _pick_col(cols, includes, excludes=()):
    """按关键词选列，避免硬编码列位置。"""
    for c in cols:
        s = str(c)
        if all(x in s for x in includes) and not any(x in s for x in excludes):
            return c
    return None


def _sanity(name, value, lo, hi):
    """区间校验：明显离谱的值判为取错列/取错期，返回 None 并告警。"""
    if value is None:
        return None
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    if v != v:  # NaN
        return None
    if not (lo <= v <= hi):
        print(f"  [SANITY] {name}={v} 超出合理区间 [{lo},{hi}]，已丢弃")
        return None
    return v


def _ak_call(ak, names, **kwargs):
    """按顺序尝试 akshare 接口名，返回第一个成功且有数据的 DataFrame。

    历史缺陷：脚本原先硬写单个接口名。akshare 1.20.x 起多个接口改名
    （macro_china_money_supply→_em、macro_china_lpr→interest_rate_lpr_em、
    bond_zh_us_rate→bond_zh_us_yield_em、macro_china_shrzgm→macro_china_social_financing），
    直接调用抛 AttributeError 后整块中国数据变空，而 meta 仍可能写 success。
    这里做成"新名优先、旧名兜底"，版本升级或降级都不会静默失效。
    """
    if ak is None:
        return None
    import time
    tried = []
    for name in names:
        fn = getattr(ak, name, None)
        if fn is None:
            tried.append(f"{name}:无此接口")
            continue
        # 东财等数据源存在偶发 ConnectionReset，单次失败不代表接口失效，重试一次再判死。
        for attempt in range(2):
            try:
                df = fn(**kwargs)
                if df is not None and len(df) > 0:
                    print(f"  [AK] {name} 命中（{len(df)} 行）")
                    return df
                tried.append(f"{name}:空表")
                break
            except Exception as e:
                if attempt == 0:
                    time.sleep(1.5)
                    continue
                tried.append(f"{name}:{str(e)[:60]}")
    print(f"  [WARN] 接口全部不可用 -> {'; '.join(tried)}")
    return None


def fetch_china_data() -> dict:
    print("\n[China/AKShare] 拉取中国数据...")
    try:
        import akshare as ak, pandas as pd
    except ImportError as e:
        # 历史缺陷：这里原来只打印一行 WARN 然后 return {}，中国数据会整块变空，
        # 但上游照旧写 status=success，故障被完全吞掉（11-07 断档就是这条路）。
        # 现在把错误显式落到 china_data 里，由 meta.status / verify_health 兜住。
        print(f"  [ERROR] akshare 未安装，中国数据全部缺失: {e}")
        return {"_error": {"value": None, "name": "AKShare 依赖缺失", "detail": str(e)}}

    result = {}

    # PMI
    # 历史缺陷：原写法用 cols[3] 当作"财新制造业PMI"，该列实际是"非制造业-指数"，
    # 等于给财新 PMI 灌了一条虚假数据。现拆开：官方制造业/非制造业用 PMI 接口，
    # 财新走独立接口，拿不到就留空。
    try:
        df = ak.macro_china_pmi()
        row, period = _latest_row(df)
        if row is None:
            raise ValueError("空表")
        cols = df.columns.tolist()
        mfg_col = _pick_col(cols, ["制造业"], ["同比", "非"]) or cols[1]
        nmfg_col = _pick_col(cols, ["非制造业"], ["同比"])
        v_mfg = _sanity("cn_pmi_official", row.get(mfg_col), 20, 70)
        v_nmfg = _sanity("cn_pmi_nonmfg", row.get(nmfg_col) if nmfg_col else None, 20, 70)
        result["cn_pmi_official"] = {"value": v_mfg, "name": "官方制造业PMI", "period": period, "source": "AKShare"}
        result["cn_pmi_nonmfg"] = {"value": v_nmfg, "name": "非制造业PMI", "period": period, "source": "AKShare"}
        print(f"  cn_pmi_official: {v_mfg} / 非制造业: {v_nmfg} ({period})")
    except Exception as e:
        print(f"  [ERROR] PMI: {e}")
        result["cn_pmi_official"] = {"value": None, "name": "官方制造业PMI", "source": "AKShare"}
        result["cn_pmi_nonmfg"] = {"value": None, "name": "非制造业PMI", "source": "AKShare"}

    # 财新制造业PMI（独立接口；失败即留空，不再用非制造业冒名）
    try:
        df = _ak_call(ak, ["macro_china_cx_pmi_yearly", "macro_china_pmi_cx", "macro_china_cx_pmi"])
        if df is None:
            raise ValueError("当前 akshare 版本已移除财新 PMI 接口，且无替代接口")
        row, period = _latest_row(df)
        v = None
        if row is not None:
            cols = df.columns.tolist()
            c = _pick_col(cols, ["财新"]) or _pick_col(cols, ["PMI"]) or cols[-1]
            v = _sanity("cn_pmi_caixin", row.get(c), 20, 70)
        result["cn_pmi_caixin"] = {"value": v, "name": "财新制造业PMI", "period": period, "source": "AKShare"}
        print(f"  cn_pmi_caixin: {v} ({period})")
    except Exception as e:
        print(f"  [WARN] 财新PMI 不可用: {e}")
        result["cn_pmi_caixin"] = {"value": None, "name": "财新制造业PMI", "source": "AKShare"}

    # CPI
    try:
        df = ak.macro_china_cpi()
        row, period = _latest_row(df)
        if row is None:
            raise ValueError("空表")
        cols = df.columns.tolist()
        yoy_col = _pick_col(cols, ["全国", "同比"]) or _pick_col(cols, ["同比"]) or _pick_col(cols, ["同比增长"])
        v = _sanity("cn_cpi_yy", row.get(yoy_col) if yoy_col else None, -10, 20)
        result["cn_cpi_yy"] = {"value": v, "name": "CPI同比", "period": period, "source": "AKShare"}
        print(f"  cn_cpi_yy: {v}% ({period})")
    except Exception as e:
        print(f"  [ERROR] CPI: {e}")
        result["cn_cpi_yy"] = {"value": None, "name": "CPI同比", "source": "AKShare"}

    # PPI
    try:
        df = ak.macro_china_ppi()
        row, period = _latest_row(df)
        if row is None:
            raise ValueError("空表")
        cols = df.columns.tolist()
        yoy_col = _pick_col(cols, ["同比"]) or _pick_col(cols, ["当月同比增长"])
        v = _sanity("cn_ppi_yy", row.get(yoy_col) if yoy_col else None, -30, 30)
        result["cn_ppi_yy"] = {"value": v, "name": "PPI同比", "period": period, "source": "AKShare"}
        print(f"  cn_ppi_yy: {v}% ({period})")
    except Exception as e:
        print(f"  [ERROR] PPI: {e}")
        result["cn_ppi_yy"] = {"value": None, "name": "PPI同比", "source": "AKShare"}

    # M1/M2
    # 历史缺陷：原 trend 用"剪刀差绝对水平"冒充"方向"（spread > -3 一律叫"收窄"），
    # 与后端 score_m1_m2_spread 的语义不符（它要的是环比方向），导致剪刀差改善也只拿 0 分。
    # 现改为"最新期 vs 上一期"判断方向。
    try:
        df = _ak_call(ak, ["macro_china_money_supply_em", "macro_china_money_supply"])
        if df is None:
            raise ValueError("接口不可用（新旧名称均失败）")
        row, period = _latest_row(df)
        if row is None:
            raise ValueError("空表")
        cols = df.columns.tolist()
        m1_col = _pick_col(cols, ["M1", "同比"], ["环比", "数量"])
        m2_col = _pick_col(cols, ["M2", "同比"], ["环比", "数量"])
        if m1_col is None or m2_col is None:
            raise ValueError(f"未找到 M1/M2 同比列: {cols}")
        m1_yoy = _sanity("cn_m1_yoy", row.get(m1_col), -30, 60)
        m2_yoy = _sanity("cn_m2_yoy", row.get(m2_col), -30, 60)
        if m1_yoy is None or m2_yoy is None:
            raise ValueError("M1/M2 同比取值异常")
        spread = round(m1_yoy - m2_yoy, 1)

        prev_spread = None
        dcol = _date_col(df)
        if dcol is not None:
            pairs = sorted([(_parse_period(v), i) for i, v in enumerate(df[dcol]) if _parse_period(v)])
            if len(pairs) >= 2:
                p_row = df.iloc[pairs[-2][1]]
                p_m1 = _sanity("prev_m1_yoy", p_row.get(m1_col), -30, 60)
                p_m2 = _sanity("prev_m2_yoy", p_row.get(m2_col), -30, 60)
                if p_m1 is not None and p_m2 is not None:
                    prev_spread = round(p_m1 - p_m2, 1)

        if prev_spread is None:
            trend = "持平"
        elif spread - prev_spread >= 0.3:
            trend = "收窄"
        elif spread - prev_spread <= -0.3:
            trend = "走阔"
        else:
            trend = "持平"

        result["cn_m1_m2_spread"] = {
            "value": spread, "spread": spread, "m1_yoy": m1_yoy, "m2_yoy": m2_yoy,
            "prev_spread": prev_spread, "trend": trend, "period": period,
            "name": "M1-M2剪刀差", "source": "AKShare",
        }
        print(f"  cn_m1_m2_spread: {spread}% (前期 {prev_spread}, {trend}, {period})")
    except Exception as e:
        print(f"  [ERROR] M1/M2: {e}")
        result["cn_m1_m2_spread"] = {"value": None, "name": "M1-M2剪刀差", "source": "AKShare"}

    # LPR
    # 历史缺陷：原写法"从第一行往后找第一个非空 LPR1Y"，取到的是最早一期数据
    # （cn_lpr_1y=5.71，那是旧贷款基准利率，不是 LPR）。现改为按日期取最新期 + 区间校验，
    # 并允许向前回溯（LPR 只在调整日更新，最新行可能为空）。
    try:
        df = _ak_call(ak, ["interest_rate_lpr_em", "macro_china_lpr"])
        if df is None:
            raise ValueError("接口不可用（新旧名称均失败）")
        if len(df) == 0:
            raise ValueError("空表")
        cols = df.columns.tolist()
        cand = [c for c in cols if 'LPR' in str(c).upper() and '5' not in str(c)]
        cand = cand or [c for c in cols if 'LPR' in str(c).upper()]
        if not cand:
            raise ValueError(f"未找到 LPR 列: {cols}")
        dcol = _date_col(df)
        order = list(range(len(df)))
        if dcol is not None:
            pairs = sorted([(_parse_period(v), i) for i, v in enumerate(df[dcol]) if _parse_period(v)])
            if pairs:
                order = [i for _, i in reversed(pairs)]
        v, used_period = None, None
        for i in order[:24]:
            row = df.iloc[i]
            for c in cand:
                val = _sanity(f"cn_lpr_1y[{c}]", row.get(c), 0.5, 6.0)
                if val is not None:
                    v, used_period = val, (str(row[dcol]) if dcol is not None else None)
                    break
            if v is not None:
                break
        result["cn_lpr_1y"] = {"value": v, "name": "1年期LPR", "period": used_period, "source": "AKShare"}
        print(f"  cn_lpr_1y: {v}% ({used_period})")
    except Exception as e:
        print(f"  [ERROR] LPR: {e}")
        result["cn_lpr_1y"] = {"value": None, "name": "1年期LPR", "source": "AKShare"}

    # 中债收益率（改用 bond_zh_us_rate：bond_china_yield 已停更至2021，且列名"曲线名称"原匹配"债券类型"永远失败）
    try:
        df = _ak_call(ak, ["bond_zh_us_yield_em", "bond_zh_us_rate"])
        if df is not None and len(df) > 0:
            row, period = _latest_row(df)
            col10 = _pick_col(df.columns.tolist(), ['中国', '10年']) or '中国国债收益率10年'
            # 历史缺陷：原写法 `row.get(col10) if row else None`，row 是 pandas Series，
            # 直接用真值判断会抛 "truth value of a Series is ambiguous"，整段中债收益率被吞成空值。
            val_10y = _sanity("cn_10y_yield", row.get(col10) if row is not None else None, 0.3, 8.0)
            if val_10y is not None:
                result["cn_10y_yield"] = {"value": val_10y, "name": "10Y中债收益率", "period": period, "source": "AKShare"}
                print(f"  cn_10y_yield: {val_10y}%")
            else:
                result["cn_10y_yield"] = {"value": None, "name": "10Y中债收益率", "source": "AKShare"}
    except Exception as e:
        print(f"  [ERROR] 中债收益率: {e}")
        result["cn_10y_yield"] = {"value": None, "name": "10Y中债收益率", "source": "AKShare"}

    # 北向资金
    # 历史缺陷：iloc[0] 假定降序；且 2024-08-19 起交易所停止披露日度净买入，
    # 接口长期返回 NaN/空，「3日累计」必须基于最近 3 个有效交易日而非最近 3 行。
    try:
        df = ak.stock_hsgt_hist_em(symbol='北向资金')
        if df is None or len(df) == 0:
            raise ValueError("空表")
        cols = df.columns.tolist()
        net_col = _pick_col(cols, ['净买额']) or _pick_col(cols, ['净流入']) or _pick_col(cols, ['净买入'])
        if net_col is None:
            raise ValueError(f"未找到净买额列: {cols}")
        dcol = _date_col(df)
        order = list(range(len(df)))
        if dcol is not None:
            pairs = sorted([(_parse_period(v), i) for i, v in enumerate(df[dcol]) if _parse_period(v)])
            if pairs:
                order = [i for _, i in reversed(pairs)]
        vals = []
        for i in order:
            val = _sanity("north_net", df.iloc[i].get(net_col), -2000, 2000)
            if val is not None:
                vals.append(val)
            if len(vals) >= 3:
                break
        if not vals:
            raise ValueError("净买额全为空（2024-08-19 起日度净买入已停止披露）")
        result["north_money_3d"] = {"value": round(sum(vals), 2), "name": "北向资金3日累计",
                                    "source": "AKShare", "samples": len(vals), "stale": len(vals) < 3}
        result["north_money"] = {"value": round(vals[0], 2), "name": "北向资金当日", "source": "AKShare"}
        print(f"  north_money_3d: {round(sum(vals), 2)}亿（基于最近 {len(vals)} 个有效交易日）")
    except Exception as e:
        print(f"  [ERROR] 北向资金: {e}")
        result["north_money_3d"] = {"value": None, "name": "北向资金3日累计", "source": "AKShare"}
        result["north_money"] = {"value": None, "name": "北向资金当日", "source": "AKShare"}

    # 社融增量（macro_china_shrzgm 可用，单位：亿元）
    try:
        df = _ak_call(ak, ["macro_china_social_financing", "macro_china_shrzgm"])
        if df is None:
            raise ValueError("接口不可用（新旧名称均失败）")
        row, period = _latest_row(df)
        if row is None:
            raise ValueError("空表")
        cols = df.columns.tolist()
        c = _pick_col(cols, ['社会融资规模增量']) or _pick_col(cols, ['社会融资'])
        val = _sanity("cn_social_financing", row.get(c) if c else None, -1000, 100000)
        # 该接口更新频率不稳，若最新期距当前超过 3 个月，显式标记陈旧，避免旧值冒充当月数据。
        stale = False
        per = _parse_period(period)
        if per and len(per) >= 6:
            import datetime as _dt
            _now = _dt.date.today()
            gap = (_now.year - int(per[:4])) * 12 + (_now.month - int(per[4:6]))
            if gap > 3:
                stale = True
                print(f"  [WARN] 社融数据陈旧：最新期 {period}，已 {gap} 个月未更新")
        result["cn_social_financing"] = {"value": val, "name": "社融增量", "period": period,
                                        "source": "AKShare", "stale": stale}
        if val is not None:
            print(f"  cn_social_financing: {val} 亿元 ({period})")
    except Exception as e:
        print(f"  [ERROR] 社融增量: {e}")
        result["cn_social_financing"] = {"value": None, "name": "社融增量", "source": "AKShare"}
    return result


def calculate_signals(fred_merged: dict, china_data: dict) -> dict:
    """信号打分统一委托 backend/signal_engine.py，杜绝两份规则漂移。

    历史缺陷：本文件曾自带一个简化 score()，阈值与方向都与后端不一致
    （cn_us_spread 越负反而得分越高、north_money 同样方向反了），同一份数据
    「落盘 json」与「后端页面」会得出相反结论。现只保留后端一份打分源。
    另：因子缺失不再静默当 0 分输出 NEUTRAL，而是按权重算覆盖率，覆盖率不足直接 INCOMPLETE。
    """
    print("\n[Signal] 计算信号...")
    try:
        sys.path.insert(0, str(SCRIPT_DIR.parent / "backend"))
        from signal_engine import calculate_risk_score, WEIGHTS
    except Exception as e:
        print(f"  [ERROR] 无法加载 backend/signal_engine: {e}")
        return {"bias": "ERROR", "score": None, "coverage": 0.0,
                "status": "engine_missing", "missing": [], "factor_details": {}}

    cn_10y = china_data.get("cn_10y_yield", {}).get("value")
    us_10y = fred_merged.get("us_10y_yield", {}).get("value")
    cn_us_spread = round((cn_10y - us_10y) * 100, 2) if (cn_10y is not None and us_10y is not None) else None

    m1m2 = china_data.get("cn_m1_m2_spread", {})
    m1m2_val = m1m2.get("spread")
    if m1m2_val is None:
        m1m2_val = m1m2.get("value")

    raw = {
        "cn_us_spread": cn_us_spread,
        "m1_m2_spread": m1m2_val,
        "vix": fred_merged.get("vix", {}).get("value"),
        "north_money": china_data.get("north_money_3d", {}).get("value"),
        "credit_spread": fred_merged.get("hy_spread_oas", {}).get("value"),
    }
    missing = [k for k, v in raw.items() if v is None]
    coverage = round(sum(WEIGHTS[k] for k in raw if raw[k] is not None) / sum(WEIGHTS.values()), 4)

    res = calculate_risk_score(
        cn_us_spread=raw["cn_us_spread"],
        cn_us_spread_trend=None,          # 缺历史序列无法判方向，传 None 让后端按纯水平分档
        m1_m2_spread=raw["m1_m2_spread"],
        m1_m2_spread_trend=m1m2.get("trend"),
        vix=raw["vix"],
        north_money_3d=raw["north_money"],
        credit_spread=raw["credit_spread"],
    )

    enough = coverage >= 0.7
    if not enough:
        print(f"  [WARN] 因子覆盖率 {coverage:.0%}，缺失 {missing} -> bias 降级 INCOMPLETE（不再伪装 NEUTRAL）")

    factor_details = {
        f.name: {"value": f.value, "signal": f.signal, "weight": f.weight,
                 "contribution": round(f.contribution, 4), "trend": f.trend,
                 "view": f.view, "narrative": f.narrative}
        for f in res.factor_details
    }
    return {
        "bias": res.bias if enough else "INCOMPLETE",
        "raw_bias": res.bias,
        "score": res.score if enough else None,
        "partial_score": res.score,
        "label": res.label if enough else "数据不足",
        "primary_driver": res.primary_driver if enough else [],
        "suggestions": res.suggestions if enough else None,
        "narrative": res.narrative if enough else "因子覆盖率不足，本次不给出仓位结论。",
        "coverage": coverage,
        "status": "ok" if enough else ("partial" if coverage > 0 else "failed"),
        "missing": missing,
        "confidence": res.confidence,
        "cn_us_spread_trend_source": "missing",
        "factor_details": factor_details,
        "inputs": raw,
    }


def _json_safe(obj):
    """递归清洗：把 NaN/Inf 等非有限浮点转成 None，保证输出合法 JSON"""
    if isinstance(obj, dict):
        return {k: _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_json_safe(v) for v in obj]
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    return obj


def push_to_github(data: dict, filename: str = "all_indicators.json") -> bool:
    data = _json_safe(data)
    if not GITHUB_TOKEN:
        storage.save_latest(data)
        return False
    url = f"https://api.github.com/repos/{GITHUB_OWNER}/{GITHUB_REPO}/contents/data/{filename}"
    sha = None
    try:
        resp = requests.get(url, headers={"Authorization": f"token {GITHUB_TOKEN}"}, timeout=10)
        if resp.status_code == 200:
            sha = resp.json().get("sha")
    except Exception:
        pass
    content = json.dumps(data, ensure_ascii=False, indent=2)
    payload = {"message": f"chore: 更新宏观数据 {datetime.now().strftime('%Y-%m-%d %H:%M')}", "content": base64.b64encode(content.encode()).decode(), "branch": GITHUB_BRANCH}
    if sha:
        payload["sha"] = sha
    try:
        resp = requests.put(url, headers={"Authorization": f"token {GITHUB_TOKEN}"}, json=payload, timeout=15)
        if resp.status_code in [200, 201]:
            print(f"  [SUCCESS] 已推送 {filename}")
            return True
        print(f"  [ERROR] GitHub push failed: {resp.status_code}")
    except Exception as e:
        print(f"  [ERROR] GitHub push: {e}")
    return False


def main():
    print("=" * 50)
    print("宏观仪表盘 v2 — 多源备份版")
    print(f"时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 50)

    print("\n[FRED] 拉取 FRED 数据...")
    fred_results = fetch_all_fred()
    for k, r in fred_results.items():
        if r.value is None:
            print(f"  {k}: NULL (error={r.error})")
        else:
            print(f"  {k}: {r.value} ({r.source}, {r.quality})")

    print("\n[yfinance] yfinance 已放弃直连（429），美股指数由 FRED/AKShare 覆盖；nk225/move_idx 由 Yahoo Chart API 直连补充")
    yf_results = fetch_yahoo_assets()
    for k, r in yf_results.items():
        print(f"  {k}: {r.value} ({r.source}, {r.quality})" if r.is_valid() else f"  {k}: NULL ({r.error})")

    print("\n[AKShare] 拉取 AKShare 资产备用...")
    ak_results = fetch_all_akshare()
    for k, r in ak_results.items():
        print(f"  {k}: {r.value} ({r.source})" if r.is_valid() else f"  {k}: NULL ({r.error})")

    china_data = fetch_china_data()

    print("\n[Merge] 合并多源数据...")
    merged = merge.merge_results(fred_results, yf_results, ak_results)

    fred_for_signals = merge.build_fred(merged)
    assets_out = merge.build_assets(merged)
    # 股票指数补年初至今收益率（YTD）：只加展示字段，不改任何取值口径或评分
    print("\n[YTD] 采集股票指数年初基准价...")
    assets_out = attach_ytd(assets_out)
    for k in ("hs300", "hsi", "nk225", "spx"):
        a = assets_out.get(k) or {}
        print(f"  {k}: ytd={a.get('ytd')} start={a.get('ytd_start')} ({a.get('ytd_start_date')}, {a.get('ytd_source')})")

    # 补源：FRED 已撤销(IS M/MOVE)、Yahoo 403(日经)、akshare 停更 的字段。
    # 只覆盖「拿不到有效值」的字段，不覆盖已成功的主源数据；拿不到就保持 None，绝不编数。
    print("\n[Supplement] 补源（日经/ISM/MOVE）...")
    supp = fetch_all_supplements()
    # 日经225：主源(yahoo)失败时用新浪源，同时补年初基准
    nk = supp.get("nk225") or {}
    if nk.get("value") is not None:
        nk_asset = assets_out.setdefault("nk225", {})
        nk_asset["value"] = nk["value"]
        nk_asset["date"] = nk.get("date")
        nk_asset["source"] = nk.get("source", "AKShare/Sina")
        if nk.get("ytd_start") is not None:
            start = nk["ytd_start"]
            nk_asset["ytd_start"] = start
            nk_asset["ytd_start_date"] = nk.get("ytd_start_date")
            nk_asset["ytd_source"] = "AKShare/Sina"
            try:
                nk_asset["ytd"] = round((float(nk["value"]) / float(start) - 1) * 100, 2)
            except (TypeError, ValueError, ZeroDivisionError):
                nk_asset["ytd"] = None
        print(f"  nk225: {nk['value']} ({nk.get('source')}) ytd={nk_asset.get('ytd')}")
    else:
        print(f"  nk225: 未采集 ({nk.get('error', 'no data')})")
    # ISM 制造业 PMI
    ism = supp.get("us_ism_pmi") or {}
    if ism.get("value") is not None:
        fred_for_signals["us_ism_pmi"] = {
            "value": ism["value"],
            "date": ism.get("date"),
            "source": ism.get("source", "MacroDataHub"),
        }
        print(f"  us_ism_pmi: {ism['value']} ({ism.get('source')}, {ism.get('date')})")
    else:
        print(f"  us_ism_pmi: 未采集 ({ism.get('error', 'no data')})")
    # MOVE 债市波动率
    mv = supp.get("move_idx") or {}
    if mv.get("value") is not None:
        fred_for_signals["move_idx"] = {
            "value": mv["value"],
            "date": mv.get("date"),
            "source": mv.get("source", "fininfostation"),
        }
        print(f"  move_idx: {mv['value']} ({mv.get('source')})")
    else:
        print(f"  move_idx: 未采集 ({mv.get('error', 'no data')})")

    overview = calculate_signals(fred_for_signals, china_data)

    def _has_value(v):
        if not isinstance(v, dict):
            return False
        x = v.get("value")
        return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(float(x))

    # 覆盖与来源按「补源之后」的最终结果统计，不再把 MOVE/ISM 这类补源字段
    # 当成 unavailable，也不让 meta 长期停在过时的 15/22。
    valid = sum(1 for v in merged.values() if _has_value(v))
    filled = set()
    for source_map in (fred_for_signals, assets_out):
        for k, v in source_map.items():
            if k in filled or not _has_value(v):
                continue
            if not _has_value(merged.get(k)):
                valid += 1
                filled.add(k)
    total = len(merged)

    source_status = {k: v.get("source") for k, v in merged.items()}
    for source_map in (fred_for_signals, assets_out):
        for k, v in source_map.items():
            if _has_value(v) and source_status.get(k) in (None, '', 'unavailable'):
                source_status[k] = v.get("source")

    today = date.today().isoformat()
    previous_date, previous = change_report.load_previous(DATA_DIR, today)

    # 历史缺陷：meta.status 曾硬编码 "success"，无论缺多少数据源都报成功，
    # 结果是工作流常年绿灯、前端看到的是静默退化的 NEUTRAL。现按真实覆盖情况定级。
    signal_status = overview.get("status", "unknown")
    signal_cov = overview.get("coverage", 0.0)
    china_ok = sum(1 for v in china_data.values() if isinstance(v, dict) and v.get("value") is not None)
    if valid == 0:
        meta_status = "failed"
    elif signal_status == "ok":
        meta_status = "success"
    else:
        meta_status = "partial"

    output = {
        "meta": {
            "updated_at": datetime.now().isoformat(),
            "data_date": date.today().isoformat(),
            "status": meta_status,
            "source_coverage": f"{valid}/{total}",
            "china_fields_ok": china_ok,
            "signal_status": signal_status,
            "signal_coverage": signal_cov,
            "missing_factors": overview.get("missing", []),
        },
        "overview": overview,
        "china": china_data,
        "fred": fred_for_signals,
        "assets": assets_out,
    }
    output["changes"] = change_report.build_change_report(output, previous, previous_date, today)

    freshness = storage.assess_freshness(output["meta"]["updated_at"])
    print(f"\n  覆盖: {valid}/{total} ({freshness})")
    print(f"  变化: {output['changes']['count']} 项，对比 {previous_date or '无快照'}")

    # 兜底清洗：任何非有限浮点（NaN/Inf）转 null，避免写出非法 JSON 让前端整体解析失败
    output = _json_safe(output)

    print("\n[Storage] 分层存储...")
    storage.save_latest(output, freshness=freshness)
    storage.save_archive(output)
    storage.update_meta(today, freshness, source_status, total, valid, meta_status)
    print(f"  已保存: data/all_indicators.json")

    # 线上页面优先读同源静态文件；自动更新必须同步这份，否则仓库数据变了页面不动。
    public_file = SCRIPT_DIR.parent / "frontend" / "public" / "data" / "all_indicators.json"
    public_file.parent.mkdir(parents=True, exist_ok=True)
    with open(public_file, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
    print(f"  已同步: frontend/public/data/all_indicators.json")

    # --no-push：本次只刷新本地数据，不推 GitHub（避免未授权的外发改动）
    if "--no-push" in sys.argv:
        print("\n[Push] --no-push 已指定，跳过 GitHub 推送（数据仅存本地）")
    else:
        print("\n[Push] 推送 GitHub...")
        pushed = push_to_github(output)
        if not pushed:
            print("  [WARN] GitHub 推送失败，数据已存本地")

    print(f"\n[Health] status={meta_status} signal={signal_status} "
          f"signal_cov={signal_cov:.0%} sources={valid}/{total} china_ok={china_ok}")
    if meta_status != "success":
        print(f"  [ALERT] 本次数据不完整，缺失因子: {overview.get('missing')}")

    print("\n" + "=" * 50)
    print("完成!")
    print("=" * 50)


if __name__ == "__main__":
    main()
