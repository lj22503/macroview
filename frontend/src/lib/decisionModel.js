/**
 * 决策视图模型（纯展示层）
 *
 * 铁律：本文件不重算任何业务结论。
 * signal / view / narrative / weight / contribution / suggestions / label
 * 一律原样取自后端 backend/signal_engine.py 的输出。
 * 本文件只做三件事：摆位置、格式化数字、把缺失与停更如实标出来。
 */

import { buildChains, buildDataChecks } from './chains';

const POS_LO = 8; // 体温条左端留白（%）
const POS_HI = 92; // 体温条右端留白（%）
const STALE_DAYS = 45; // 停更提示阈值，仅用于界面标注，不参与任何打分

const BIAS_TEXT = {
  RISK_ON: '偏进攻',
  NEUTRAL: '中性',
  RISK_OFF: '偏防守',
  INCOMPLETE: '数据不足',
};

const BIAS_TONE = {
  RISK_ON: 'good',
  NEUTRAL: 'flat',
  RISK_OFF: 'bad',
  INCOMPLETE: 'unknown',
};

/** signal(-2..+2) 映射到体温条位置（8%..92%），纯线性摆位，不引入新阈值 */
export function signalPosition(signal) {
  if (signal === null || signal === undefined || Number.isNaN(Number(signal))) return null;
  const s = Math.max(-2, Math.min(2, Number(signal)));
  return POS_LO + ((s + 2) / 4) * (POS_HI - POS_LO);
}

/** signal 语义色：正偏强、负偏弱、0 中性、缺失未知 */
export function signalTone(signal) {
  if (signal === null || signal === undefined || Number.isNaN(Number(signal))) return 'unknown';
  const s = Number(signal);
  if (s > 0) return 'good';
  if (s < 0) return 'bad';
  return 'flat';
}

export function biasText(bias) {
  return BIAS_TEXT[bias] || BIAS_TEXT.INCOMPLETE;
}

export function biasTone(bias) {
  return BIAS_TONE[bias] || 'unknown';
}

export function fmt(value, digits = 2) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (digits === 0) return n.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
  return n.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/* ============ 第二层：四张体检卡配置 ============ */

/**
 * 四张体检卡：标题是用户真正关心的四个总体问题，固定不改。
 * 卡片结论由综合解读层（buildVerdicts）用多读数交叉得出，
 * 不再拿某一个因子代替整个问题。scale 是总体方向刻度，不是单因子档位。
 */
export const HEALTH_CARDS = [
  {
    key: 'china',
    factor: 'm1_m2_spread',
    question: '中国经济在扩张还是收缩？',
    freshKey: 'china.cn_m1_m2_spread',
    metricLabel: 'M1-M2 剪刀差',
    unit: '%',
    digits: 2,
    scale: ['收缩', '结构分化', '扩张'],
    facts: [
      { label: '官方制造业 PMI', path: ['china_core', 'cn_pmi_official', 'value'], fresh: 'china.cn_pmi_official', digits: 1 },
      { label: 'CPI 同比', path: ['china_core', 'cn_cpi_yy', 'value'], fresh: 'china.cn_cpi_yy', digits: 1, suffix: '%' },
      { label: '社会融资规模', path: ['china_core', 'cn_social_financing', 'value'], fresh: 'china.cn_social_financing', digits: 0, suffix: '亿' },
    ],
  },
  {
    key: 'external',
    factor: 'cn_us_spread',
    question: '外部世界在变好还是变坏？',
    freshKey: 'fred.us_10y_yield',
    metricLabel: '中美 10Y 利差',
    unit: 'bp',
    digits: 0,
    scale: ['变坏', '好坏参半', '变好'],
    facts: [
      { label: '美国核心 PCE 同比', path: ['global_macro', 'us_core_pce_yy', 'value'], fresh: 'fred.us_core_pce_yy', digits: 2, suffix: '%' },
      { label: '美国 CPI 同比', path: ['global_macro', 'us_cpi_yy', 'value'], fresh: 'fred.us_cpi_yy', digits: 2, suffix: '%' },
      { label: '美国 10Y 国债', path: ['global_macro', 'us_10y_yield', 'value'], fresh: 'fred.us_10y_yield', digits: 2, suffix: '%' },
    ],
  },
  {
    key: 'flow',
    factor: 'north_money',
    question: '钱在往哪流？',
    freshKey: 'china.north_money_3d',
    metricLabel: '北向资金 3 日累计',
    unit: '亿',
    digits: 2,
    scale: ['流出', '观望', '流入'],
    facts: [
      { label: '北向资金当日', path: ['china_core', 'north_money', 'value'], fresh: 'china.north_money', digits: 2, suffix: '亿' },
      { label: '美元指数', path: ['fx_liquidity', 'dxy_idx', 'value'], fresh: 'fred.dxy_idx', digits: 2 },
      { label: '美元兑离岸人民币', path: ['fx_liquidity', 'usd_cnh', 'value'], fresh: 'assets.usd_cnh', digits: 4 },
    ],
  },
  {
    key: 'risk',
    factor: 'vix',
    question: '市场在恐慌还是平静？',
    freshKey: 'fred.vix',
    metricLabel: 'VIX 恐慌指数',
    unit: '',
    digits: 2,
    scale: ['恐慌', '常态', '平静'],
    facts: [
      { label: 'MOVE 债市波动率', path: ['risk_monitor', 'move_idx', 'value'], fresh: 'fred.move_idx', digits: 2 },
      { label: '高收益利差 OAS', path: ['risk_monitor', 'hy_spread_oas', 'value'], fresh: 'fred.hy_spread_oas', digits: 0, suffix: 'bp' },
      { label: 'TED 利差', path: ['risk_monitor', 'ted_spread', 'value'], fresh: 'fred.ted_spread', digits: 2 },
    ],
  },
];

/** 每张体检卡主指标的取值路径，与后端 factor_details 的 key 一一对应 */
export const FACTOR_VALUE_PATH = {
  m1_m2_spread: ['china_core', 'cn_m1_m2_spread', 'value'],
  cn_us_spread: ['fx_liquidity', 'cn_us_10y_spread', 'value'],
  north_money: ['china_core', 'north_money_3d', 'value'],
  vix: ['risk_monitor', 'vix', 'value'],
  credit_spread: ['risk_monitor', 'hy_spread_oas', 'value'],
};

/** 因子中文名，仅用于「主要驱动」标签，取自后端 factor_details 既有 key */
export const FACTOR_LABEL = {
  cn_us_spread: '中美利差',
  m1_m2_spread: 'M1-M2 剪刀差',
  vix: 'VIX 波动率',
  north_money: '北向资金',
  credit_spread: '信用利差',
};

/* ============ 展示层措辞：结论性短语 → 可核对的事实表述 ============ */

/**
 * 后端 factor_details[].view 是按档位给出的结论性短语（如「资本外逃加剧」「资金活化」）。
 * 这类措辞读起来像事实判断，展示层统一换成中性、可核对的说法；
 * 后端原文仍原样保留在 stateRaw 字段，页面以示对照。
 * 这里只改叫法，不改任何 signal / 权重 / 贡献 / 仓位结论。
 */
const STATE_PLAIN = {
  // 与改后端口径一致：绝对水平为负不允许正档；收窄=0（中性），持平/走阔=负档
  'm1_m2_spread:2': '剪刀差转正，资金活性改善',
  'm1_m2_spread:1': '剪刀差转正，接近零轴',
  'm1_m2_spread:0': '剪刀差收窄，但仍为负',
  'm1_m2_spread:-1': '剪刀差为负，未明显收窄',
  'm1_m2_spread:-2': '剪刀差深度为负，负差走阔',

  'cn_us_spread:2': '利差大幅收窄',
  'cn_us_spread:1': '利差小幅收窄',
  'cn_us_spread:0': '利差大致持平',
  'cn_us_spread:-1': '利差走阔',
  'cn_us_spread:-2': '利差深度倒挂',

  'north_money:2': '北向三日持续净流入',
  'north_money:1': '北向小幅净流入',
  'north_money:0': '北向窄幅波动，方向不明',
  'north_money:-1': '北向小幅净流出',
  'north_money:-2': '北向三日持续净流出',

  'vix:2': '波动率处于低位',
  'vix:1': '波动率略低于常态',
  'vix:0': '波动率处于常态区间',
  'vix:-1': '波动率高于常态',
  'vix:-2': '波动率显著抬升',

  'credit_spread:1': '信用利差偏窄',
  'credit_spread:0': '信用利差居中',
  'credit_spread:-1': '信用利差走阔',
};

export function plainState(factor, signal, fallback, value) {
  // 防御：M1-M2 剪刀差数值为负时，不允许展示正档措辞。
  // 旧数据文件里 signal=+2（收窄即判扩张）与新口径不一致，刷新前会命中正档 key，
  // 这里以实际数值为准拦截，避免出现"-2.7% 却是资金活性改善"的自相矛盾。
  if (factor === 'm1_m2_spread' && value !== null && value !== undefined && Number(value) < 0 && signal > 0) {
    // 旧数据 signal 与新口径不一致时，用数值与趋势的中性陈述兜底（trend 取后端已有字段）
    return fallback && /收窄|持平|走阔/.test(String(fallback)) ? fallback : '剪刀差仍为负';
  }
  const key = `${factor}:${signal}`;
  return STATE_PLAIN[key] || fallback || '';
}

function pickAny(data, paths) {
  for (const p of paths) {
    const v = pick(data, p);
    if (v !== null && v !== undefined && v !== '') return v;
  }
  return null;
}

/** 各因子「依据」用的原始读数，只陈述数值与口径，不做推断 */
const BASIS_RAW = {
  m1_m2_spread(data) {
    const base = [['china_core', 'cn_m1_m2_spread'], ['china', 'cn_m1_m2_spread']];
    const m1 = pickAny(data, base.map((p) => [...p, 'm1_yoy']));
    const m2 = pickAny(data, base.map((p) => [...p, 'm2_yoy']));
    const sp = pickAny(data, base.map((p) => [...p, 'spread']));
    const prev = pickAny(data, base.map((p) => [...p, 'prev_spread']));
    const trend = pickAny(data, base.map((p) => [...p, 'trend']));
    const period = pickAny(data, base.map((p) => [...p, 'period']));
    const rows = [];
    if (m1 !== null && m2 !== null) {
      rows.push({ k: '原始读数', v: `M1 同比 ${fmt(m1, 1)}% · M2 同比 ${fmt(m2, 1)}%` });
      rows.push({ k: '剪刀差', v: `${fmt(m1 - m2, 2)}%（M1 − M2）` });
    } else if (sp !== null) {
      rows.push({ k: '剪刀差', v: `${fmt(sp, 2)}%` });
    }
    if (prev !== null) {
      rows.push({
        k: '对比上期',
        v: `前值 ${fmt(prev, 2)}%；${trend || '趋势未标注'}${period ? `（${period}）` : ''}`,
      });
    }
    return rows;
  },

  cn_us_spread(data) {
    const cn = pickAny(data, [
      ['china_core', 'cn_10y_yield', 'value'],
      ['china', 'cn_10y_yield', 'value'],
      ['fx_liquidity', 'cn_10y_yield'],
    ]);
    const us = pickAny(data, [
      ['global_macro', 'us_10y_yield', 'value'],
      ['fred', 'us_10y_yield', 'value'],
    ]);
    const sp = pickAny(data, [['fx_liquidity', 'cn_us_10y_spread', 'value']]);
    const rows = [];
    if (cn !== null && us !== null) {
      rows.push({ k: '原始读数', v: `中国 10Y ${fmt(cn, 2)}% · 美国 10Y ${fmt(us, 2)}%` });
      rows.push({ k: '利差口径', v: `中国 − 美国 = ${fmt((cn - us) * 100, 0)}bp` });
    } else if (sp !== null) {
      rows.push({ k: '利差口径', v: `${fmt(sp, 0)}bp（中国 − 美国）` });
    }
    return rows;
  },

  north_money(data) {
    const v = pickAny(data, [
      ['china_core', 'north_money_3d', 'value'],
      ['china', 'north_money_3d', 'value'],
    ]);
    const n = pickAny(data, [['china', 'north_money_3d', 'samples']]);
    const rows = [];
    if (v !== null) rows.push({ k: '原始读数', v: `3 日累计 ${fmt(v, 2)} 亿${n ? `（${n} 个交易日）` : ''}` });
    return rows;
  },

  vix(data) {
    const v = pickAny(data, [
      ['risk_monitor', 'vix', 'value'],
      ['fred', 'vix', 'value'],
    ]);
    const dt = pickAny(data, [['fred', 'vix', 'date'], ['risk_monitor', 'vix', 'date']]);
    const rows = [];
    if (v !== null) rows.push({ k: '原始读数', v: `VIX ${fmt(v, 2)}${dt ? `（${dt}）` : ''}` });
    return rows;
  },

  credit_spread(data) {
    const v = pickAny(data, [
      ['risk_monitor', 'hy_spread_oas', 'value'],
      ['fred', 'hy_spread_oas', 'value'],
    ]);
    const rows = [];
    if (v !== null) rows.push({ k: '原始读数', v: `高收益利差 OAS ${fmt(v, 0)}bp` });
    return rows;
  },
};

/**
 * 判定依据：只摆「后端给了什么档位、这个档位按什么数字给的」，
 * 不额外推导因果，也不替用户下结论。
 */
function buildBasis(factor, signal, weight, contribution, data) {
  const rows = [];
  rows.push({
    k: '信号档位',
    v: signal === null || signal === undefined ? '后端本次未给出' : `${signal > 0 ? '+' : ''}${signal}（区间 -2 ~ +2）`,
  });
  if (typeof weight === 'number') rows.push({ k: '因子权重', v: `${(weight * 100).toFixed(0)}%` });
  if (typeof contribution === 'number') {
    rows.push({ k: '计入评分', v: `${contribution > 0 ? '+' : ''}${contribution.toFixed(2)}` });
  }
  const raw = BASIS_RAW[factor] ? BASIS_RAW[factor](data) : [];
  return rows.concat(raw);
}

/* ============ 第三层：仪表舱分组配置 ============ */

/**
 * 仪表舱：按资产类别折叠，指标全部来自现有 normalize 输出。
 * 这里只决定「放在哪一组」，不改变任何取值口径。
 */
export const COCKPIT_GROUPS = [
  {
    key: 'stock',
    name: '股票',
    rows: [
      { label: '沪深 300', path: ['assets', 'hs300', 'value'], fresh: 'assets.hs300', digits: 2, ytdKey: 'hs300' },
      { label: '恒生指数', path: ['assets', 'hsi', 'value'], fresh: 'assets.hsi', digits: 2, ytdKey: 'hsi' },
      { label: '日经 225', path: ['assets', 'nk225', 'value'], fresh: 'assets.nk225', digits: 2, ytdKey: 'nk225' },
      { label: '标普 500', path: ['assets', 'spx', 'value'], fresh: 'fred.spx', digits: 2, ytdKey: 'spx' },
      { label: '北向资金 3 日累计', path: ['china_core', 'north_money_3d', 'value'], fresh: 'china.north_money_3d', digits: 2, suffix: '亿' },
    ],
  },
  {
    key: 'china',
    name: '中国经济',
    rows: [
      { label: '官方制造业 PMI', path: ['china_core', 'cn_pmi_official', 'value'], fresh: 'china.cn_pmi_official', digits: 1 },
      { label: '财新制造业 PMI', path: ['china_core', 'cn_pmi_caixin', 'value'], fresh: 'china.cn_pmi_caixin', digits: 1 },
      { label: 'CPI 同比', path: ['china_core', 'cn_cpi_yy', 'value'], fresh: 'china.cn_cpi_yy', digits: 1, suffix: '%' },
      { label: 'PPI 同比', path: ['china_core', 'cn_ppi_yy', 'value'], fresh: 'china.cn_ppi_yy', digits: 1, suffix: '%' },
      { label: 'M1-M2 剪刀差', path: ['china_core', 'cn_m1_m2_spread', 'value'], fresh: 'china.cn_m1_m2_spread', digits: 2, suffix: '%' },
      { label: '社会融资规模', path: ['china_core', 'cn_social_financing', 'value'], fresh: 'china.cn_social_financing', digits: 0, suffix: '亿' },
      { label: 'LPR 1 年期', path: ['china_core', 'cn_lpr_1y', 'value'], fresh: 'china.cn_lpr_1y', digits: 2, suffix: '%' },
    ],
  },
  {
    key: 'bond',
    name: '债券',
    rows: [
      { label: '中国 10Y 国债', path: ['china_core', 'cn_10y_yield', 'value'], fresh: 'china.cn_10y_yield', digits: 4, suffix: '%' },
      { label: '美国 10Y 国债', path: ['global_macro', 'us_10y_yield', 'value'], fresh: 'fred.us_10y_yield', digits: 2, suffix: '%' },
      { label: '美国 2Y 国债', path: ['global_macro', 'us_2y_yield', 'value'], fresh: 'fred.us_2y_yield', digits: 2, suffix: '%' },
      { label: '中美 10Y 利差', path: ['fx_liquidity', 'cn_us_10y_spread', 'value'], fresh: 'fred.us_10y_yield', digits: 0, suffix: 'bp' },
      { label: '高收益利差 OAS', path: ['risk_monitor', 'hy_spread_oas', 'value'], fresh: 'fred.hy_spread_oas', digits: 0, suffix: 'bp' },
      { label: 'TED 利差', path: ['risk_monitor', 'ted_spread', 'value'], fresh: 'fred.ted_spread', digits: 2 },
    ],
  },
  {
    key: 'commodity',
    name: '商品',
    rows: [
      { label: '黄金现货', path: ['assets', 'gold_spot', 'value'], fresh: 'assets.gold_spot', digits: 2 },
      { label: 'WTI 原油', path: ['assets', 'wti_oil', 'value'], fresh: 'assets.wti_oil', digits: 2 },
      { label: '比特币', path: ['assets', 'btc_usd', 'value'], fresh: 'fred.btc_usd', digits: 0 },
    ],
  },
  {
    key: 'fx',
    name: '外汇',
    rows: [
      { label: '美元指数 DXY', path: ['fx_liquidity', 'dxy_idx', 'value'], fresh: 'fred.dxy_idx', digits: 2 },
      { label: '美元兑离岸人民币', path: ['fx_liquidity', 'usd_cnh', 'value'], fresh: 'assets.usd_cnh', digits: 4 },
      { label: '美元兑日元', path: ['fx_liquidity', 'usd_jpy', 'value'], fresh: 'assets.usd_jpy', digits: 2 },
    ],
  },
  {
    key: 'vol',
    name: '波动率',
    rows: [
      { label: 'VIX 恐慌指数', path: ['risk_monitor', 'vix', 'value'], fresh: 'fred.vix', digits: 2 },
      { label: 'MOVE 债市波动率', path: ['risk_monitor', 'move_idx', 'value'], fresh: 'fred.move_idx', digits: 2 },
      { label: '中国 A 股 VIX', path: ['risk_monitor', 'cn_vix', 'value'], fresh: 'fred.cn_vix', digits: 2 },
      { label: '美联储资产负债表', path: ['global_macro', 'fed_balance_sheet', 'value'], fresh: 'fred.fed_balance_sheet', digits: 0, suffix: '百万' },
      { label: '隔夜逆回购余额', path: ['global_macro', 'on_rrp_balance', 'value'], fresh: 'fred.on_rrp_balance', digits: 3 },
      { label: '联邦基金利率', path: ['global_macro', 'fed_funds_rate', 'value'], fresh: 'fred.fed_funds_rate', digits: 2, suffix: '%' },
    ],
  },
];

/* ============ 取值与停更标注 ============ */

function pick(data, path) {
  let cur = data;
  for (const key of path) {
    if (cur === null || cur === undefined) return null;
    cur = cur[key];
  }
  return cur === undefined ? null : cur;
}

function daysSince(dateStr) {
  if (!dateStr) return null;
  let s = String(dateStr).trim();
  if (/^\d{6}$/.test(s)) s = `${s.slice(0, 4)}-${s.slice(4, 6)}-01`; // period 形如 202604
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(s)) return null;
  if (s.length === 7) s = `${s}-01`;
  const t = new Date(`${s}T00:00:00`).getTime();
  if (Number.isNaN(t)) return null;
  return Math.floor((Date.now() - t) / 86400000);
}

/**
 * 读取单个指标：只做取值、格式化与停更标注。
 * 停更判定优先采用后端 fresh.stale，其次按日期天数兜底；两者都只影响「标注」，不影响数值。
 */
function readMetric(data, path, freshKey, digits = 2, opts = {}) {
  const fresh = (freshKey && data?.freshness?.[freshKey]) || null;
  const raw = pick(data, path);
  const num = raw === null || raw === undefined || raw === '' ? null : Number(raw);
  const value = Number.isFinite(num) ? num : null;

  let text = fmt(value, digits);
  if (text !== '—' && opts.suffix) text = `${text}${opts.suffix}`;

  let stale = false;
  let staleText = '';
  const stamp = fresh?.date || fresh?.period || null;
  const gap = daysSince(stamp);
  if (value !== null && (fresh?.stale === true || (gap !== null && gap > STALE_DAYS))) {
    stale = true;
    if (stamp && gap !== null && gap > STALE_DAYS) staleText = `最新 ${stamp}，${gap} 天前`;
    else if (stamp) staleText = `最新 ${stamp}`;
    else staleText = '后端标记为停更';
  }

  // 数据时间：只透出后端已有的 date / period，缺失显示「—」，不推断
  let dateText = '—';
  if (stamp) dateText = String(stamp);
  else if (raw && typeof raw === 'object') {
    const d = raw.date || raw.period;
    if (d) dateText = String(d);
  }

  return { text, value, stale, staleText, fresh, dateText };
}

/* ============ 第一层：首屏 ============ */

const ALLOC_NAME = {
  equity: '股票',
  bond: '债券',
  gold: '黄金',
  cash: '现金',
};

/**
 * Hero：状态灯、结论、仓位建议、关键读数。
 * 所有业务字段（bias/label/score/confidence/narrative/suggestions/primary_driver）
 * 均直接取自后端 overview，缺失就显示「未提供」，绝不补默认值。
 */
export function buildHero(data, verdicts = {}) {
  if (!data) return null;
  const ov = data?.overview || {};
  const meta = data?.meta || {};
  const bias = ov.bias || 'INCOMPLETE';

  const suggestions = ov.suggestions;
  const alloc = suggestions && typeof suggestions === 'object'
    ? Object.keys(suggestions)
        .filter((k) => Number(suggestions[k]) > 0)
        .map((k) => ({ key: k, name: ALLOC_NAME[k] || k, pct: Number(suggestions[k]) }))
    : [];

  const backendDrivers = Array.isArray(ov.primary_driver) ? ov.primary_driver : [];
  const details = ov.factor_details || {};
  const drivers = backendDrivers.length
    ? backendDrivers.map((name, i) => ({ key: `d${i}`, name }))
    : // 后端未给 primary_driver 时，仅按后端已有的 contribution 绝对值排序取前 3，做标签展示
      Object.entries(details)
        .filter(([, v]) => typeof v?.contribution === 'number')
        .sort((a, b) => Math.abs(b[1].contribution) - Math.abs(a[1].contribution))
        .slice(0, 3)
        .map(([k]) => ({ key: k, name: FACTOR_LABEL[k] || k }));

  // 首屏只回答用户的问题，不先摆模型标签。四问结论汇总成一句判断。
  const tags = ['china', 'external', 'flow', 'risk'].map((k) => verdicts[k]?.tag).filter(Boolean);
  let focus = tags.length === 4 ? `${tags.join('；')}。` : (ov.narrative || '');
  if (!focus) {
    if (bias === 'INCOMPLETE') focus = '本次数据尚未就绪，暂未给出环境判断。';
    else focus = ov.label || '';
  }

  // 变化提示：只读采集脚本写进数据文件的 changes，不伪造、不读浏览器够不到的归档目录
  const rawChanges = Array.isArray(data?.changes?.top) ? data.changes.top : [];
  const fmtChange = (c) => {
    if (!c || !Number.isFinite(Number(c.prev)) || !Number.isFinite(Number(c.current))) return '';
    const prev = Number(c.prev);
    const current = Number(c.current);
    const delta = Number(c.delta || current - prev);
    const digits = Math.abs(current) >= 100 ? 2 : (Math.abs(current) >= 10 ? 1 : 2);
    const sign = delta > 0 ? '+' : '';
    const suffix = c.unit || '';
    const arrow = `${t(prev, digits, suffix)} → ${t(current, digits, suffix)}`;
    return `${c.label} ${arrow}（${sign}${t(delta, digits, suffix)}${c.flag ? `，${c.flag}` : ''}）`;
  };
  const changeItems = rawChanges.map(fmtChange).filter(Boolean);
  const change = {
    date: data?.changes?.previous_date || null,
    items: changeItems.slice(0, 2),
  };

  // 最该注意的一处：取四问里第一处读数打架，沿用已有结论，不另造因果
  const conflictVerdict = ['china', 'external', 'flow', 'risk']
    .map((k) => verdicts[k])
    .find((v) => v?.conflict);
  const alert = conflictVerdict?.conflict
    ? { title: conflictVerdict.conflict.title, finding: conflictVerdict.conflict.finding }
    : null;

  const staleCount = buildFreshnessIndex(data).staleCount;

  return {
    bias,
    biasText: biasText(bias),
    biasTone: biasTone(bias),
    label: ov.label || '',
    focus,
    score: ov.score ?? null,
    confidence: ov.confidence ?? null,
    coverage: meta.source_coverage || null,
    dataDate: meta.data_date || '',
    updatedAt: meta.updated_at || '',
    staleCount,
    change,
    alert,
    alloc,
    drivers,
  };
}

/* ============ 综合解读层：四个总体问题，由多读数交叉回答 ============
 * 后端 signal_engine 只算风险偏好与仓位，不回答这四个问题。
 * 这里做的事：
 *   1. 每个问题读一组真实指标（不是拿一个因子代替整个问题）；
 *   2. 按固定规则得出环境判断，数值每次刷新都跟着变；
 *   3. 读数打架时明确写出采信谁、为什么，而不是让读者自己猜。
 * 本层不改后端 score / bias / 仓位建议。
 *
 * 判定阈值来源：investment-skills/frameworks/macro-view/references/judgment-rules.md
 * 该文件是网站四问/传导链与本 skill 报告共用的唯一判定契约。
 * 改 verdict 里的任何阈值（如 VIX 20、PMI 50、利差 -200bp）前，先在契约里改，
 * 再同步本文件、chains.js、change_report.py，避免网站与周报 PDF 结论打架。
 */
function n(data, path) {
  const v = pick(data, path);
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}

function t(v, digits = 1, suffix = '') {
  return v === null ? '未提供' : `${v.toFixed(digits)}${suffix}`;
}

function verdictChina(d) {
  const pmf = n(d, ['china_core', 'cn_pmi_official', 'value']);
  const pmn = n(d, ['china_core', 'cn_pmi_nonmfg', 'value']);
  const pmx = n(d, ['china_core', 'cn_pmi_caixin', 'value']);
  const spread = n(d, ['china_core', 'cn_m1_m2_spread', 'value']);
  const social = n(d, ['china_core', 'cn_social_financing', 'value']);
  const cpi = n(d, ['china_core', 'cn_cpi_yy', 'value']);
  const ppi = n(d, ['china_core', 'cn_ppi_yy', 'value']);

  const pmis = [pmf, pmn, pmx].filter((v) => v !== null);
  const below = pmis.filter((v) => v < 50).length;

  let headline;
  let tag = '经济方向待观察';
  let tone = 'flat';
  let position = null;
  if (pmis.length === 0) {
    headline = '三个 PMI 读数都缺失，暂时无法判断经济方向。';
  } else if (below === pmis.length) {
    headline = '制造业和非制造业都在收缩区间，经济还没转向扩张。';
    tag = '经济仍在收缩';
    tone = 'bad';
    position = 20;
  } else if (below === 0) {
    headline = '三个 PMI 都在扩张区间，经济在回暖。';
    tag = '经济在扩张';
    tone = 'good';
    position = 80;
  } else {
    headline = `PMI 读数分化：${below} 个在荣枯线下、${pmis.length - below} 个在荣枯线上，当前是结构分化，不是全面扩张或全面收缩。`;
    tag = '经济结构分化';
    position = 50;
  }
  if (spread !== null && spread < 0) {
    headline += ' M1-M2 剪刀差仍为负，企业资金没有明显活化。';
  }

  const evidence = [
    pmf !== null && { label: '官方制造业 PMI', text: t(pmf, 1), note: pmf < 50 ? '50 下 · 收缩' : '50 上 · 扩张' },
    pmn !== null && { label: '非制造业 PMI', text: t(pmn, 1), note: pmn < 50 ? '50 下 · 收缩' : '50 上 · 扩张' },
    pmx !== null && { label: '财新制造业 PMI', text: t(pmx, 1), note: pmx < 50 ? '50 下 · 收缩' : '50 上 · 扩张' },
    spread !== null && { label: 'M1-M2 剪刀差', text: t(spread, 2, '%'), note: spread < 0 ? '仍为负' : '已转正' },
    social !== null && { label: '社融增量', text: t(social, 0, '亿'), note: '实体拿到多少钱' },
  ].filter(Boolean);

  let conflict = null;
  if (ppi !== null && cpi !== null && pmf !== null && ppi > 0 && cpi < 1 && pmf < 50) {
    conflict = {
      title: '物价读数打架：PPI 为正，PMI 却在收缩',
      items: [
        { label: 'PPI 同比', text: t(ppi, 1, '%') },
        { label: 'CPI 同比', text: t(cpi, 1, '%') },
        { label: '官方制造业 PMI', text: `${t(pmf, 1)}（50 下）` },
      ],
      finding: '采信 PMI 的收缩信号。PPI 转正与需求端读数对不上，先不作为「工业景气改善」的证据；口径核清前，不用它否定经济偏弱的判断。',
    };
  }

  return {
    headline,
    tag,
    tone,
    position,
    evidence,
    conflict,
    method: `结论由 ${pmis.length} 个 PMI、M1-M2 剪刀差与社融交叉得出。这是环境判断，不是仓位信号。`,
  };
}

function verdictExternal(d) {
  const ism = n(d, ['global_macro', 'us_ism_pmi', 'value']);
  const cpi = n(d, ['global_macro', 'us_cpi_yy', 'value']);
  const pce = n(d, ['global_macro', 'us_core_pce_yy', 'value']);
  const ffr = n(d, ['global_macro', 'fed_funds_rate', 'value']);
  const us10 = n(d, ['global_macro', 'us_10y_yield', 'value']);

  let headline;
  let tag = '外部待观察';
  let tone = 'flat';
  let position = null;
  if (ism === null && cpi === null) {
    headline = '美国景气与通胀读数缺失，暂时无法判断外部环境。';
  } else {
    const growth = ism !== null && ism >= 50;
    const hot = cpi !== null && cpi >= 3;
    if (growth && !hot) {
      headline = '美国制造业在扩张、通胀压力不大，外部环境偏友好。';
      tag = '外部环境偏友好';
      tone = 'good';
      position = 75;
    } else if (growth && hot) {
      headline = '美国制造业在扩张，但通胀仍高于目标、政策难松。外部环境是「增长可以，利率不便宜」。';
      tag = '增长可以、利率不便宜';
      position = 55;
    } else if (!growth && !hot) {
      headline = '美国制造业在收缩，通胀压力已退，外部在等需求回升。';
      tag = '外部等待需求回升';
      position = 45;
    } else {
      headline = '美国制造业在收缩、通胀又高，这是外部最难受的组合。';
      tag = '外部压力较大';
      tone = 'bad';
      position = 25;
    }
  }

  const evidence = [
    ism !== null && { label: '美国 ISM PMI', text: t(ism, 1), note: ism >= 50 ? '扩张' : '收缩' },
    cpi !== null && { label: '美国 CPI 同比', text: t(cpi, 2, '%'), note: cpi >= 3 ? '高于目标' : '接近目标' },
    ffr !== null && { label: '联邦基金利率', text: t(ffr, 2, '%'), note: '政策利率' },
    us10 !== null && { label: '美国 10Y', text: t(us10, 2, '%'), note: '估值分母' },
  ].filter(Boolean);

  let conflict = null;
  if (pce !== null && cpi !== null && pce + 1 < cpi) {
    conflict = {
      title: '通胀口径打架',
      items: [
        { label: '核心 PCE 同比', text: t(pce, 2, '%') },
        { label: 'CPI 同比', text: t(cpi, 2, '%') },
        ...(ffr !== null ? [{ label: '联邦基金利率', text: t(ffr, 2, '%') }] : []),
      ],
      finding: ffr !== null
        ? `采信 CPI。政策利率还在 ${t(ffr, 2, '%')}，与「核心通胀只有 ${t(pce, 2, '%')}、马上可以松手」对不上。核心 PCE 这个读数先不作为降息依据。`
        : `采信 CPI。核心 PCE 只有 ${t(pce, 2, '%')}，明显低于 CPI ${t(cpi, 2, '%')}，且政策利率未提供，先不作为降息依据。`,
    };
  }

  return {
    headline,
    tag,
    tone,
    position,
    evidence,
    conflict,
    method: '结论由 ISM、CPI 与政策利率交叉得出；核心 PCE 与其他读数打架时给出采信判断。',
  };
}

function verdictFlow(d) {
  const spread = n(d, ['fx_liquidity', 'cn_us_10y_spread', 'value']);
  const cnh = n(d, ['fx_liquidity', 'usd_cnh', 'value']);
  const dxy = n(d, ['fx_liquidity', 'dxy_idx', 'value']);
  const north = n(d, ['china_core', 'north_money_3d', 'value']);
  const hsYtd = n(d, ['assets', 'hs300', 'ytd']);

  const cnhStrong = cnh !== null && cnh < 7.1;
  let headline;
  let tag = '资金方向待观察';
  let tone = 'flat';
  let position = null;
  if (spread === null && cnh === null) {
    headline = '利差与汇率读数缺失，暂时无法判断资金方向。';
  } else if (spread !== null && spread < -200 && cnhStrong) {
    headline = '中美利差深度倒挂，但人民币没有贬值。教科书里「倒挂＝资金外逃」那一环并没有发生。';
    tag = '资金没有明显外逃';
    position = 50;
  } else if (spread !== null && spread < -200) {
    headline = '中美利差深度倒挂，汇率承压，资金面有流出压力。';
    tag = '资金有流出压力';
    tone = 'bad';
    position = 25;
  } else if (north !== null && north > 50) {
    headline = '资金在净流入，风险偏好回升。';
    tag = '资金在流入';
    tone = 'good';
    position = 75;
  } else {
    headline = '利差与资金流都还在常态区间，钱没有明显方向。';
    tag = '资金方向不明';
    position = 50;
  }

  const evidence = [
    spread !== null && { label: '中美 10Y 利差', text: t(spread, 0, 'bp'), note: spread < 0 ? '倒挂' : '为正' },
    cnh !== null && { label: 'USD/CNH', text: t(cnh, 4), note: cnh < 7.1 ? '人民币偏强' : cnh > 7.3 ? '贬值压力' : '中性区间' },
    dxy !== null && { label: 'DXY 美元指数', text: t(dxy, 2), note: '并行变量' },
    north !== null && { label: '北向 3 日累计', text: t(north, 2, '亿'), note: '已停披露，参考' },
    hsYtd !== null && { label: '沪深 300 今年以来', text: `${hsYtd > 0 ? '+' : ''}${t(hsYtd, 2, '%')}`, note: '价格结果' },
  ].filter(Boolean);

  let conflict = null;
  if (spread !== null && spread < -200 && cnhStrong) {
    conflict = {
      title: '利差与汇率打架',
      items: [
        { label: '中美 10Y 利差', text: t(spread, 0, 'bp') },
        { label: 'USD/CNH', text: `${t(cnh, 4)}（人民币未贬）` },
        ...(dxy !== null ? [{ label: 'DXY 美元指数', text: t(dxy, 2) }] : []),
      ],
      finding: '采信汇率的实际方向。利差只影响资金流出的意愿，人民币没贬说明换汇行为没跟上。北向每日净买入已停披露，不能当独立证据。别把倒挂直接读成 A 股必跌。',
    };
  }

  return {
    headline,
    tag,
    tone,
    position,
    evidence,
    conflict,
    method: '结论由利差、人民币汇率、北向与股指年内表现交叉得出；利差与汇率矛盾时采信汇率。',
  };
}

function verdictRisk(d) {
  const vix = n(d, ['risk_monitor', 'vix', 'value']);
  const move = n(d, ['risk_monitor', 'move_idx', 'value']);
  const oas = n(d, ['risk_monitor', 'hy_spread_oas', 'value']);
  const ted = n(d, ['risk_monitor', 'ted_spread', 'value']);
  const tedDate = pick(d, ['freshness', 'fred.ted_spread', 'date']);

  const live = [vix, move, oas].filter((v) => v !== null);
  const hotCount = [vix !== null && vix >= 20, move !== null && move >= 100, oas !== null && oas >= 500].filter(Boolean).length;

  let headline;
  let tag = '市场状态待观察';
  let tone = 'flat';
  let position = null;
  if (!live.length) {
    headline = '风险温度计读数缺失，暂时无法判断市场状态。';
  } else if (hotCount >= 2) {
    headline = '多个风险温度计同时亮起，市场压力在升高，该按防守思路看。';
    tag = '市场压力升高';
    tone = 'bad';
    position = 20;
  } else if (hotCount === 1) {
    headline = '有一类市场出现预警，其余还正常。先盯住亮灯的那一类。';
    tag = '局部风险预警';
    position = 40;
  } else {
    headline = '股市、债市、信用市场读数都在常态区间，没有危机信号；但常态不等于可以激进。';
    tag = '市场无危机信号';
    tone = 'good';
    position = 65;
  }

  const evidence = [
    vix !== null && { label: 'VIX 股指波动', text: t(vix, 2), note: vix >= 20 ? '偏恐慌' : '未到恐慌线' },
    move !== null && { label: 'MOVE 债市波动', text: t(move, 2), note: move >= 100 ? '债市异常' : '常态' },
    oas !== null && { label: '高收益债 OAS', text: t(oas, 0, 'bp'), note: oas >= 500 ? '信用承压' : '常态' },
    ted !== null && {
      label: 'TED 利差',
      text: t(ted, 2),
      note: tedDate ? `截至 ${String(tedDate).slice(0, 4)}，已停更` : '已停更，不参与判断',
    },
  ].filter(Boolean);

  return {
    headline,
    tag,
    tone,
    position,
    evidence,
    conflict: null,
    method: '结论由 VIX / MOVE / 高收益债 OAS 三类温度计共同得出；停更的 TED 只标注，不参与判断。',
  };
}

export function buildVerdicts(data) {
  if (!data) return {};
  return {
    china: verdictChina(data),
    external: verdictExternal(data),
    flow: verdictFlow(data),
    risk: verdictRisk(data),
  };
}

/* ============ 第二层：四张体检卡 ============ */

/**
 * 体检卡：状态、信号位置、口径说明、佐证读数。
 * signal/tone/position 全部由后端 factor_details 的 signal 推出，不重算。
 */
export function buildHealthCards(data, verdictsOverride = null) {
  if (!data) return [];
  const details = data?.overview?.factor_details || {};
  const verdicts = verdictsOverride || buildVerdicts(data);

  return HEALTH_CARDS.map((card) => {
    const f = details?.[card.factor] || null;
    const verdict = verdicts[card.key] || null;
    const signal = typeof f?.signal === 'number' && Number.isFinite(f.signal) ? f.signal : null;
    const position = signalPosition(signal);

    const facts = (card.facts || []).map((item) => {
      const m = readMetric(data, item.path, item.fresh, item.digits, { suffix: item.suffix });
      return { label: item.label, text: m.text, stale: m.stale, staleText: m.staleText };
    });

    const main = readMetric(data, FACTOR_VALUE_PATH[card.factor], card.freshKey, card.digits, {
      suffix: card.unit,
    });

    return {
      key: card.key,
      question: card.question,
      factor: card.factor,
      // 卡片结论：多读数综合判决。标题回答「用户问什么」，verdict 回答「现在是什么状态」。
      verdict,
      tone: verdict ? verdict.tone : signalTone(signal),
      position: verdict ? verdict.position : position,
      headline: verdict ? verdict.headline : '本次数据不足，无法给出综合判断。',
      scale: card.scale,
      // 以下是后端单因子信号，仅作折叠对照，不再充当整卡结论
      metricLabel: card.metricLabel,
      metricText: main.text,
      stale: main.stale,
      staleText: main.staleText,
      signal,
      weight: typeof f?.weight === 'number' ? f.weight : null,
      contribution: typeof f?.contribution === 'number' ? f.contribution : null,
      state: f?.view ? plainState(card.factor, signal, f.view, f?.value) : '后端本次未给出该维度结论',
      stateRaw: f?.view || '',
      basis: buildBasis(card.factor, signal, f?.weight, f?.contribution, data),
      narrative: f?.narrative || '',
      facts,
    };
  });
}

/* ============ 第三层：仪表舱 ============ */

export function buildCockpit(data) {
  if (!data) return [];
  return COCKPIT_GROUPS.map((group) => ({
    key: group.key,
    name: group.name,
    rows: group.rows.map((row) => {
      const m = readMetric(data, row.path, row.fresh, row.digits, { suffix: row.suffix });
      // 股票指数：若采集端已提供年初至今收益率（assets.<key>.ytd）则展示，否则如实标注未采集
      let ytdText = null;
      if (row.ytdKey) {
        const yraw = pick(data, ['assets', row.ytdKey, 'ytd']);
        ytdText = (yraw === null || yraw === undefined || !Number.isFinite(Number(yraw)))
          ? '未采集'
          : `${Number(yraw) > 0 ? '+' : ''}${Number(yraw).toFixed(2)}%`;
      }
      return {
        label: row.label, text: m.text, stale: m.stale, staleText: m.staleText,
        dateText: m.dateText, ytdText,
      };
    }),
  }));
}

/* ============ 汇总 ============ */

/**
 * 视图模型入口：把后端的 all_indicators.json 归一化成三个层次的展示数据。
 * 不修改、不新增任何业务结论，纯取值与格式化。
 */
export function buildViewModel(data) {
  if (!data) {
    return { ready: false, hero: null, cards: [], cockpit: [], chains: [], dataChecks: [], freshnessSummary: null };
  }
  const verdicts = buildVerdicts(data);
  const cards = buildHealthCards(data, verdicts);
  return {
    ready: true,
    hero: buildHero(data, verdicts),
    cards,
    health: cards,
    cockpit: buildCockpit(data),
    chains: buildChains(data),
    dataChecks: buildDataChecks(data),
    freshnessSummary: buildFreshnessIndex(data),
  };
}

/** 停更索引：按 module 归类的 freshness，用于页面顶部提示 */
export function buildFreshnessIndex(data) {
  const fresh = data?.freshness || {};
  const keys = Object.keys(fresh);
  let staleCount = 0;
  keys.forEach((k) => {
    const item = fresh[k];
    const gap = daysSince(item?.date || item?.period);
    if (item?.stale === true || (gap !== null && gap > STALE_DAYS)) staleCount += 1;
  });
  return {
    total: keys.length,
    staleCount,
    coverage: data?.meta?.source_coverage || null,
    signalCoverage: data?.meta?.signal_coverage ?? null,
    dataFreshness: data?.meta?.data_freshness || '',
    signalStatus: data?.meta?.signal_status || '',
  };
}
