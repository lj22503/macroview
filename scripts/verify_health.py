# -*- coding: utf-8 -*-
"""宏观数据健康检查 —— 数据不完整就以非零退出码失败，让 Actions 变红。

历史背景（为什么需要这个文件）：
    工作流曾用 `pip install requests pandas yfinance` 手动装包，漏了 akshare，
    导致 11-07 之后所有中国数据字段为空；而 meta.status 当时硬编码 "success"、
    脚本退出码恒为 0，Actions 常年绿灯，故障被静默吞掉近一个月，前端只看到一个
    残缺默认的 NEUTRAL。现在由本文件在提交之后做守门，数据残缺必须可见。

运行位置：仓库根目录（读取 data/all_indicators.json）。
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "all_indicators.json"

REQUIRED_CHINA = [
    "cn_pmi_official", "cn_pmi_nonmfg", "cn_cpi_yy", "cn_ppi_yy",
    "cn_m1_m2_spread", "cn_lpr_1y", "cn_10y_yield", "cn_social_financing",
]
# 北向资金：2024-08-19 起交易所停止披露日度净买入，长期为空属已知事实，
# 只提示不判失败（该因子的处理方式另行裁决）。
OPTIONAL_CHINA = ["north_money_3d"]


def main() -> int:
    if not DATA.exists():
        print(f"::error::找不到数据文件 {DATA}")
        return 2

    d = json.loads(DATA.read_text(encoding="utf-8"))
    meta = d.get("meta", {}) or {}
    ov = d.get("overview", {}) or {}
    china = d.get("china", {}) or {}

    print("=" * 56)
    print("宏观数据健康检查")
    print("=" * 56)
    print(f"  数据日期    : {meta.get('data_date')}")
    print(f"  meta.status : {meta.get('status')}")
    print(f"  源覆盖      : {meta.get('source_coverage')}")
    print(f"  信号状态    : {meta.get('signal_status')} (权重覆盖 {meta.get('signal_coverage')})")
    print(f"  缺失因子    : {meta.get('missing_factors')}")
    print(f"  bias        : {ov.get('bias')}   score={ov.get('score')}")
    print(f"  raw_bias    : {ov.get('raw_bias')}   部分分={ov.get('partial_score')}")

    empty = [k for k in REQUIRED_CHINA if (china.get(k) or {}).get("value") is None]
    ok_cnt = len(REQUIRED_CHINA) - len(empty)
    print(f"  中国关键字段: {ok_cnt}/{len(REQUIRED_CHINA)} 有值")
    if empty:
        print(f"  为空的字段  : {empty}")
    opt_empty = [k for k in OPTIONAL_CHINA if (china.get(k) or {}).get("value") is None]
    if opt_empty:
        print(f"  可选字段为空: {opt_empty}（北向日频净买入已停止披露，不判失败）")

    problems = []
    if meta.get("status") != "success":
        problems.append(f"meta.status={meta.get('status')}")
    if empty:
        problems.append(f"{len(empty)} 个中国关键字段为空")
    if ov.get("bias") == "INCOMPLETE":
        problems.append(f"信号权重覆盖不足 {ov.get('coverage')}")

    if problems:
        print("\n::error::宏观数据不完整: " + "; ".join(problems))
        return 1

    print("\nOK: 数据完整")
    return 0


if __name__ == "__main__":
    sys.exit(main())
