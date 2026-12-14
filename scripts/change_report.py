"""从日快照生成可展示的「较上次变化」数据。

只做事实对比，不评分、不下结论。拿不到上一份快照时返回空列表，
前端据此显示「本次尚无对比快照」，而不是编一个变化。
"""

import json
import math
from datetime import datetime
from pathlib import Path

FIELD_INFO = {
    "cn_pmi_official": ("官方制造业 PMI", ""),
    "cn_pmi_nonmfg": ("非制造业 PMI", ""),
    "cn_cpi_yy": ("中国 CPI 同比", "%"),
    "cn_ppi_yy": ("中国 PPI 同比", "%"),
    "cn_m1_m2_spread": ("M1-M2 剪刀差", "%"),
    "us_ism_pmi": ("美国 ISM 制造业 PMI", ""),
    "us_cpi_yy": ("美国 CPI 同比", "%"),
    "us_core_pce_yy": ("美国核心 PCE", "%"),
    "fed_funds_rate": ("联邦基金利率", "%"),
    "us_10y_yield": ("美债 10 年期收益率", "%"),
    "us_2y_yield": ("美债 2 年期收益率", "%"),
    "dxy_idx": ("美元指数", ""),
    "vix": ("VIX 波动率", ""),
    "move_idx": ("MOVE 债市波动率", ""),
    "hy_spread_oas": ("高收益债 OAS", "bp"),
    "usd_cnh": ("美元 / 离岸人民币", ""),
    "gold_spot": ("黄金现货", ""),
    "wti_oil": ("WTI 原油", ""),
    "spx": ("标普 500", ""),
    "hs300": ("沪深 300", ""),
    "hsi": ("恒生指数", ""),
    "nk225": ("日经 225", ""),
}

PMI_KEYS = {"cn_pmi_official", "cn_pmi_nonmfg", "us_ism_pmi"}


def _finite(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    return math.isfinite(float(v))


def _find(snapshot, key):
    if not isinstance(snapshot, dict):
        return None, None
    for section in ("china", "fred", "assets"):
        item = snapshot.get(section, {}).get(key)
        if isinstance(item, dict) and _finite(item.get("value")):
            return float(item["value"]), item
    return None, None


def _flag(key, prev, current):
    if key in PMI_KEYS:
        if prev < 50 <= current:
            return "从收缩转扩张"
        if prev >= 50 > current:
            return "从扩张转收缩"
    if key == "vix":
        if prev < 20 <= current:
            return "升破 20"
        if prev >= 20 > current:
            return "回落至 20 下"
    if key == "hy_spread_oas":
        if prev < 450 <= current:
            return "升破 450bp"
        if prev >= 450 > current:
            return "回落至 450bp 下"
    return ""


def load_previous(data_dir, today):
    """取今天之前最近的一期数据作为「较上次」的对比基准。

    两层来源：
      1) archives 目录——本地开发会留历史快照，优先用其中 < today 的最近一份；
      2) data/all_indicators.json——归档不可用时（Actions checkout 不会下载被
         gitignore 的 archives），回退读仓库里保留的这一份。该文件每次运行会
         被覆盖成最新一期，所以 checkout 时它天然就是「上一期」快照。

    这样仓库只保留一期数据、不堆积历史，页面仍能对比相邻两期。
    同日重复运行时 data_date == today，不当作上期，避免「自己比自己」。
    """
    archive_dir = Path(data_dir) / "archives"
    if archive_dir.exists():
        files = sorted(
            (p for p in archive_dir.glob("*.json") if p.stem < today and len(p.stem) == 10),
            key=lambda p: p.stem,
        )
        if files:
            try:
                with open(files[-1], encoding="utf-8") as f:
                    return files[-1].stem, json.load(f)
            except (OSError, ValueError):
                pass

    # 回退：仓库里保留的最近一期数据文件
    latest_file = Path(data_dir) / "all_indicators.json"
    if latest_file.exists():
        try:
            with open(latest_file, encoding="utf-8") as f:
                snapshot = json.load(f)
            meta = snapshot.get("meta", {}) if isinstance(snapshot, dict) else {}
            pdate = meta.get("data_date") or (meta.get("updated_at") or "")[:10]
            if pdate and len(pdate) == 10 and pdate < today:
                return pdate, snapshot
        except (OSError, ValueError):
            pass
    return None, None


def build_change_report(latest, previous, previous_date, current_date, top_n=6):
    items = []
    for key, (label, unit) in FIELD_INFO.items():
        prev, _ = _find(previous, key)
        current, meta = _find(latest, key)
        if prev is None or current is None:
            continue
        delta = current - prev
        if abs(delta) < 1e-9:
            continue
        scale = 10 if abs(prev) >= 50 else 1
        score = abs(delta) / max(abs(prev), scale)
        items.append(
            {
                "key": key,
                "label": label,
                "prev": round(prev, 4),
                "current": round(current, 4),
                "delta": round(delta, 4),
                "unit": unit,
                "flag": _flag(key, prev, current),
                "source": meta.get("source") if isinstance(meta, dict) else None,
                "score": round(score, 6),
            }
        )

    items.sort(key=lambda x: x["score"], reverse=True)
    return {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "current_date": current_date,
        "previous_date": previous_date,
        "top": items[:top_n],
        "count": len(items),
    }
