"""
信号合成引擎
- 各因子打分（-2 到 +2）
- 加权合成 RISK ON/OFF
- 仓位映射
"""

from dataclasses import dataclass
from typing import List, Dict, Optional

# ============ 权重配置 ============
# 权重修正（2026-12-11，本人授权）：剔除两个数据源已失效的因子。
# - cn_us_spread：利差水平无法代理资金流向（2026 中美利差深度倒挂同时人民币升值约4.5%，
#   高盛/国盛均指出汇率定价逻辑已变），且趋势序列缺失、只能按静态水平打分。保留展示，不计入总分。
# - north_money：交易所 2024-08 起停止披露北向每日实时净买入，输入的"3日累计"口径不可靠。保留展示，不计入总分。
# 其余三因子按原相对比例归一化：0.25/0.65、0.15/0.65、0.25/0.65。
# 权重配置（2026-12-11 口径修正）
# 剔除两个数据源失效/被证伪的因子：它们的权重作废，但不重新分配给其余因子——
# 在信息不确定时不放大剩余因子，避免单个弱传导因子（如美国信用利差）独自定义结论。
# 剔除前原始权重：cn_us 0.20 / m1_m2 0.25 / vix 0.15 / north 0.15 / credit 0.25
WEIGHTS = {
    "cn_us_spread": 0.0,    # 剔除：利差≠资金流向（2026 人民币升值证伪"倒挂=外逃"），趋势源缺失
    "m1_m2_spread": 0.25,   # M1-M2剪刀差（本土实体活性）
    "vix": 0.15,            # VIX（全球波动，弱传导）
    "north_money": 0.0,     # 剔除：北向每日净买入 2024-08 起停止披露，输入不可靠
    "credit_spread": 0.25,  # 美国高收益债利差（全球信用，弱传导）；保持原权重，不放大
}

# 被剔除因子的说明，供展示层标注"不计入综合评分"
EXCLUDED_FACTORS = {
    "cn_us_spread": "利差水平不能代表资金流向（2026 年倒挂同时人民币升值），且缺少趋势序列，故不纳入综合评分。该数值仅作观察。",
    "north_money": "交易所自 2024 年 8 月起停止披露北向每日净买入，该口径不可靠，故不纳入综合评分。该数值仅作观察。",
}

# ============ 打分规则 ============
def score_cn_us_spread(value: Optional[float], trend: str = "持平") -> int:
    """中美利差打分

    trend 传 None 表示"趋势未知"（没有历史序列可判方向），此时退化为纯水平分档。
    历史缺陷：原实现只有"水平 + 方向"双条件，趋势缺失时所有分支都不命中、
    静默返回 0，等于把 -333bp 的深度倒挂当成"中性"。
    """
    if value is None:
        return 0
    if trend is None:
        if value > -150:
            return 2
        elif value > -200:
            return 1
        elif value > -250:
            return 0
        elif value > -300:
            return -1
        return -2
    if value > -150 and trend == "收窄":
        return 2
    elif -200 <= value <= -150 and trend == "收窄":
        return 1
    elif -250 <= value <= -200 and trend == "持平":
        return 0
    elif value < -250 and trend == "走阔":
        return -1
    elif value < -300 and trend == "加速走阔":
        return -2
    return 0

def score_m1_m2_spread(value: Optional[float], trend: str = "持平") -> int:
    """M1-M2剪刀差打分

    口径修正（2026-12-11，本人授权）：剪刀差的绝对水平优先于趋势方向。
    M1-M2 < 0 意味着 M1 增速慢于 M2、资金活性偏弱，这是事实；"收窄"只是边际改善，
    不能把仍为负的剪刀差打成正档（旧逻辑 value>-3 且收窄 → +2，等于把 -2.7% 判成"扩张/资金活化"）。
    新口径：
      - 水平非负才允许正档；
      - 水平为负：收窄最多回到中性 0，持平/走阔按深度给负档。
    trend=None 退化为纯水平分档。
    """
    if value is None:
        return 0
    if value >= 0:
        # 剪刀差已转正：资金活性改善，按水平给正档
        return 2 if value >= 1 else 1
    # 剪刀差仍为负：绝对水平为负，不允许正档
    if trend == "收窄":
        # 边际改善，但不改"为负"这一事实 → 中性 0
        return 0
    if trend is None:
        # 趋势未知，退化为纯水平分档（均为负档，不给正档）
        if value > -3:
            return -1
        elif value > -5:
            return -1
        elif value > -8:
            return -1
        elif value > -12:
            return -2
        return -2
    # 持平 / 走阔：按负值深度给负档
    if value > -3:
        return -1
    elif value > -6:
        return -1
    elif value > -10:
        return -2
    return -2

def score_vix(value: Optional[float]) -> int:
    """VIX打分"""
    if value is None:
        return 0
    if value < 14:
        return 2
    elif 14 <= value < 18:
        return 1
    elif 18 <= value <= 22:
        return 0
    elif 22 < value <= 28:
        return -1
    else:  # > 28
        return -2

def score_north_money_3d(value: Optional[float]) -> int:
    """北向资金3日累计打分"""
    if value is None:
        return 0
    if value > 100:
        return 2
    elif 50 < value <= 100:
        return 1
    elif -50 <= value <= 50:
        return 0
    elif -100 <= value < -50:
        return -1
    else:  # < -100
        return -2

def score_credit_spread(value: Optional[float]) -> int:
    """高收益债利差打分"""
    if value is None:
        return 0
    if value < 350:
        return 2
    elif 350 <= value < 450:
        return 1
    elif 450 <= value <= 550:
        return 0
    elif 550 < value <= 700:
        return -1
    else:  # > 700
        return -2

# ============ 仓位映射 ============
def map_score_to_allocation(score: float) -> Dict[str, int]:
    """总分映射到仓位"""
    if score >= 1.5:
        return {"equity": 85, "bond": 10, "gold": 5, "cash": 0}
    elif score >= 0.5:
        return {"equity": 65, "bond": 25, "gold": 10, "cash": 0}
    elif score >= -0.5:
        return {"equity": 45, "bond": 35, "gold": 10, "cash": 10}
    elif score >= -1.5:
        return {"equity": 25, "bond": 40, "gold": 15, "cash": 20}
    else:
        return {"equity": 10, "bond": 40, "gold": 20, "cash": 30}

def map_score_to_label(score: float) -> str:
    """总分映射到叙事标签"""
    if score >= 1.5:
        return "全面扩张"
    elif score >= 0.5:
        return "温和复苏"
    elif score >= -0.5:
        return "结构分化"
    elif score >= -1.5:
        return "收缩压力"
    else:
        return "系统性风险"

def map_score_to_bias(score: float) -> str:
    """总分映射到 RISK ON/OFF"""
    if score > 0.3:
        return "RISK_ON"
    elif score < -0.3:
        return "RISK_OFF"
    else:
        return "NEUTRAL"

# ============ 观点话术映射 ============
def get_view_comment(factor: str, value: Optional[float], signal: int) -> Dict[str, str]:
    """获取观点话术"""
    views = {
        "cn_us_spread": {
            # 口径修正（2026-12-11）：利差水平是两国长端利率之差，不是资金流向的直接观测。
            # 2026 年中美利差深度倒挂的同时人民币升值约 4.5%（在岸/离岸 6.66 附近），
            # "利差倒挂=资本外逃"被事实证伪。档位词只陈述利差本身，不推断跨境资金方向。
            2: ("利差处于高位", "中国长端利率相对美国更高，利差为正"),
            1: ("利差为正", "中国长端利率略高于美国"),
            0: ("利差接近持平", "中美长端利率大致相当"),
            -1: ("利差倒挂", "中国长端利率低于美国，倒挂幅度有限"),
            -2: ("利差深度倒挂", "中国长端利率显著低于美国，倒挂幅度较大；资金实际流向需结合汇率与结售汇数据判断"),
        },
        "m1_m2_spread": {
            # 档位词改为对数值与趋势的中性描述，不做"牛市/躺平/通缩"式结论推断
            2: ("剪刀差转正", "M1 增速已高于 M2，剪刀差为正"),
            1: ("剪刀差转正", "M1 增速略高于 M2，剪刀差为正"),
            0: ("剪刀差收窄，但仍为负", "M1 增速仍低于 M2，负差较前期收窄"),
            -1: ("剪刀差为负", "M1 增速低于 M2，负差未明显收窄"),
            -2: ("剪刀差深度为负", "M1 增速显著低于 M2，负差走阔"),
        },
        "vix": {
            # 口径修正（2026-12-11）：原档位词把低波动说成"过度自满、大跌前兆"却又打 +2 进攻分，
            # 定性方向与打分方向自相矛盾。改为只陈述波动率水平，不做顶部/底部推断。
            2: ("波动率偏低", "VIX 低于常态区间，期权定价的预期波动较小"),
            1: ("波动率略低", "VIX 略低于常态区间"),
            0: ("波动正常区间", "VIX 处于历史常态区间"),
            -1: ("波动率偏高", "VIX 高于常态区间，期权定价的预期波动上升"),
            -2: ("波动率显著抬升", "VIX 处于高位，市场对冲需求明显上升"),
        },
        "north_money": {
            # 口径修正（2026-12-11）：交易所 2024-08 起已停止披露北向每日实时净买入，
            # "聪明钱/战略撤离"属过度推断。只陈述可得口径下的净额方向。
            2: ("净流入较多", "可得口径下北向渠道呈较大净买入"),
            1: ("小幅净流入", "可得口径下北向渠道呈净买入"),
            0: ("窄幅波动", "可得口径下北向净额接近零，方向不明"),
            -1: ("小幅净流出", "可得口径下北向渠道呈净卖出"),
            -2: ("净流出较多", "可得口径下北向渠道呈较大净卖出"),
        },
        "credit_spread": {
            # 口径修正（2026-12-11）：去掉"歌舞升平/违约潮"等情绪化推断，只陈述利差水平。
            2: ("利差偏窄", "高收益债相对国债的风险补偿处于较低水平"),
            1: ("利差略窄", "高收益债风险补偿略低于常态"),
            0: ("利差居中", "高收益债风险补偿处于常态区间"),
            -1: ("利差走阔", "高收益债风险补偿高于常态"),
            -2: ("利差显著走阔", "高收益债风险补偿处于高位"),
        },
    }

    if factor in views and signal in views[factor]:
        signal_text, narrative = views[factor][signal]
    else:
        signal_text, narrative = "未知", "数据不足"

    return {
        "view": signal_text,
        "narrative": narrative,
    }

# ============ 信号合成主函数 ============
@dataclass
class FactorResult:
    name: str
    name_cn: str
    value: Optional[float]
    signal: int
    weight: float
    contribution: float
    trend: str
    view: str
    narrative: str

@dataclass
class ScoreResult:
    bias: str
    confidence: int
    score: float
    label: str
    primary_driver: List[str]
    suggestions: Dict[str, int]
    narrative: str
    factor_details: List[FactorResult]

def calculate_risk_score(
    cn_us_spread: Optional[float] = None,
    cn_us_spread_trend: str = "持平",
    m1_m2_spread: Optional[float] = None,
    m1_m2_spread_trend: str = "持平",
    vix: Optional[float] = None,
    north_money_3d: Optional[float] = None,
    credit_spread: Optional[float] = None,
) -> ScoreResult:
    """计算 RISK ON/OFF 评分"""

    # 各因子打分
    signals = {
        "cn_us_spread": score_cn_us_spread(cn_us_spread, cn_us_spread_trend),
        "m1_m2_spread": score_m1_m2_spread(m1_m2_spread, m1_m2_spread_trend),
        "vix": score_vix(vix),
        "north_money": score_north_money_3d(north_money_3d),
        "credit_spread": score_credit_spread(credit_spread),
    }

    # 计算加权总分
    total_score = sum(
        signals[f] * WEIGHTS[f]
        for f in WEIGHTS.keys()
    )

    # 各因子详情
    factor_details = []
    primary_drivers = []

    factor_names = {
        "cn_us_spread": ("中美利差", "bp"),
        "m1_m2_spread": ("M1-M2剪刀差", "%"),
        "vix": ("VIX恐慌指数", ""),
        "north_money": ("北向资金3日累计", "亿"),
        "credit_spread": ("高收益债利差", "bp"),
    }

    factor_values = {
        "cn_us_spread": cn_us_spread,
        "m1_m2_spread": m1_m2_spread,
        "vix": vix,
        "north_money": north_money_3d,
        "credit_spread": credit_spread,
    }

    trends = {
        "cn_us_spread": cn_us_spread_trend,
        "m1_m2_spread": m1_m2_spread_trend,
        "vix": "平稳" if vix and 14 <= vix <= 22 else ("偏高" if vix and vix > 22 else "偏低"),
        "north_money": "流入" if north_money_3d and north_money_3d > 50 else ("流出" if north_money_3d and north_money_3d < -50 else "观望"),
        "credit_spread": "平稳" if credit_spread and 350 <= credit_spread <= 550 else ("走扩" if credit_spread and credit_spread > 550 else "收窄"),
    }

    for factor, weight in WEIGHTS.items():
        signal = signals[factor]
        value = factor_values.get(factor)
        trend = trends.get(factor, "持平")
        name_cn, unit = factor_names.get(factor, (factor, ""))

        contribution = signal * weight
        view_info = get_view_comment(factor, value, signal)

        if signal > 0 and factor in ["cn_us_spread", "m1_m2_spread", "vix", "north_money", "credit_spread"]:
            primary_drivers.append(name_cn)

        factor_details.append(FactorResult(
            name=factor,
            name_cn=name_cn,
            value=value,
            signal=signal,
            weight=weight,
            contribution=contribution,
            trend=trend,
            view=view_info["view"],
            narrative=view_info["narrative"],
        ))

    # 置信度：基于有多少有效数据
    valid_count = sum(1 for v in factor_values.values() if v is not None)
    confidence = min(95, max(30, valid_count * 19))  # 每有一个有效数据 +19%，全有 = 95%

    # 映射到输出
    bias = map_score_to_bias(total_score)
    label = map_score_to_label(total_score)
    suggestions = map_score_to_allocation(total_score)

    # 生成叙事文本
    if primary_drivers:
        narrative = f"{'、'.join(primary_drivers[:3])}，{label}。"
    else:
        narrative = f"多空信号交织，市场 {label}。"

    return ScoreResult(
        bias=bias,
        confidence=confidence,
        score=round(total_score, 2),
        label=label,
        primary_driver=primary_drivers[:3],
        suggestions=suggestions,
        narrative=narrative,
        factor_details=factor_details,
    )
