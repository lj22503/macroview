"""
补源适配器：处理 FRED 已撤销 / Yahoo 403 / akshare 停更的字段。

覆盖字段：
- nk225       日经225      -> akshare index_global_hist_sina('日经225指数')，同时给年初基准算 YTD
- us_ism_pmi  美国ISM制造业PMI -> macrodatahub 静态表格解析（FRED 序列已撤销、akshare 停更于 2025-09）
- move_idx    MOVE债市波动率  -> fininfostation us-sentiment 页面 SSR 数值（ICE  proprietary，从不上 FRED）

设计原则：
- 每个源失败独立返回 None，不中断其它字段；拿不到就是 None，前端显示「未采集」，绝不编数。
- 返回值带 source / date，便于前端标注来源与时效。
"""

from datetime import date
import html
import json
import re
import urllib.request

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"


def _http_text(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def fetch_nikkei():
    """日经225 当前点位 + 年初基准。返回 dict 或 None。"""
    try:
        import akshare as ak
        df = ak.index_global_hist_sina(symbol="日经225指数")
        if df is None or df.empty:
            return None
        df = df.copy()
        df["date"] = df["date"].astype(str)
        last = df.iloc[-1]
        year = str(date.today().year)
        y = df[df["date"].str.startswith(year)]
        out = {
            "value": float(last["close"]),
            "date": str(last["date"]),
            "source": "AKShare/Sina",
            "quality": "live",
        }
        if not y.empty:
            first = y.iloc[0]
            out["ytd_start"] = float(first["close"])
            out["ytd_start_date"] = str(first["date"])
        return out
    except Exception as e:
        return {"value": None, "source": "AKShare/Sina", "quality": "fallback", "error": str(e)[:160]}


def fetch_ism_pmi():
    """美国 ISM 制造业 PMI。macrodatahub 静态表格首行首列。"""
    url = "https://macrodatahub.com/zh/data/us-ism-manufacturing-and-services-pmi-604"
    try:
        h = _http_text(url)
        # 表头行含 <th>11-2026</th> 月份；CSS 里也有 MM-YYYY 噪声，须限定 <th>
        m = re.search(r"<th[^>]*>\s*(\d{2}-\d{4})\s*</th>", h)
        if not m:
            return {"value": None, "source": "MacroDataHub", "quality": "fallback", "error": "no period header"}
        period = m.group(1)
        idx = m.start()
        start = h.rfind("<table", 0, idx)
        end = h.find("</table>", idx)
        if start < 0 or end < 0:
            return {"value": None, "source": "MacroDataHub", "quality": "fallback", "error": "no table"}
        tbl = h[start:end]
        # 如 11-2026 -> 2026年11月
        m, y = period.split("-")
        for row in re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, re.S):
            cells = [html.unescape(re.sub(r"<[^>]+>", "", c)).strip()
                     for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", row, re.S)]
            if any("制造业PMI" in c.replace(" ", "") for c in cells):
                nums = [c for c in cells if re.fullmatch(r"\d+\.?\d*", c)]
                if nums:
                    return {
                        "value": float(nums[0]),
                        "date": f"{y}年{int(m)}月",
                        "source": "MacroDataHub(ISM)",
                        "quality": "live",
                    }
        return {"value": None, "source": "MacroDataHub", "quality": "fallback", "error": "PMI row not found"}
    except Exception as e:
        return {"value": None, "source": "MacroDataHub", "quality": "fallback", "error": str(e)[:160]}


def fetch_move_index():
    """MOVE 债市波动率。fininfostation us-sentiment 页面 SSR 数值。"""
    url = "https://fininfostation.com/us-sentiment"
    try:
        h = _http_text(url)
        # MOVE（美國公債選擇權隱含波動） ... >86.09<
        # 正文里带数值的标签是「MOVE（美國公債選擇權隱含波動）」
        m = re.search(r"MOVE[（(][^)）]{0,40}波動", h)
        if not m:
            return {"value": None, "source": "fininfostation", "quality": "fallback", "error": "no MOVE label"}
        seg = h[m.start():m.start() + 600]
        nums = re.findall(r'>\s*(\d{2,3}\.\d{1,2})\s*<', seg)
        if not nums:
            nums = re.findall(r'\b(\d{2,3}\.\d{1,2})\b', seg)
        if not nums:
            return {"value": None, "source": "fininfostation", "quality": "fallback", "error": "no value after MOVE"}
        val = float(nums[0])
        if not (20 <= val <= 300):  # MOVE 合理区间，防止抓错数字
            return {"value": None, "source": "fininfostation", "quality": "fallback", "error": f"value {val} out of range"}
        upd = re.search(r"更新[：:]\s*([\d-]+\s[\d:]+)", h)
        return {
            "value": val,
            "date": upd.group(1) if upd else str(date.today()),
            "source": "fininfostation",
            "quality": "live",
        }
    except Exception as e:
        return {"value": None, "source": "fininfostation", "quality": "fallback", "error": str(e)[:160]}


def fetch_all_supplements():
    """抓全部补源字段。"""
    return {
        "nk225": fetch_nikkei(),
        "us_ism_pmi": fetch_ism_pmi(),
        "move_idx": fetch_move_index(),
    }


if __name__ == "__main__":
    print(json.dumps(fetch_all_supplements(), ensure_ascii=False, indent=2))
