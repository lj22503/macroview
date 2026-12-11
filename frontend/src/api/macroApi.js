import axios from 'axios';

const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com/lj22503/macroview/main/data';
const API_BASE = import.meta.env.VITE_API_URL;
// 同源静态数据：构建时由 frontend/public/data 提供，本地开发/离线预览都走这条，
// 避免 GitHub raw 上的脏数据（历史遗留裸 NaN）导致首屏无数据。
const LOCAL_DATA_URL = `${import.meta.env.BASE_URL || '/'}data/all_indicators.json`;

const api = axios.create({
  timeout: 15000,
});

// 容错解析：后端历史上曾把 NaN/Infinity 直接写进 JSON（非法字面量），
// axios 默认静默失败会把整段字符串当成数据，导致页面全站「数据不足」且无报错。
// 这里先把裸 NaN/Infinity 归一成 null 再解析，解析彻底失败时抛出明确错误。
const parseJsonLoose = (text) => {
  if (text == null) throw new Error('数据为空');
  if (typeof text === 'object') return text;
  const cleaned = String(text)
    .replace(/:\s*NaN\b/g, ': null')
    .replace(/:\s*-Infinity\b/g, ': null')
    .replace(/:\s*Infinity\b/g, ': null');
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    console.error('数据文件不是合法 JSON，已中止解析：', e);
    throw new Error('数据文件损坏（非法 JSON），请检查后端写盘');
  }
};

// 统一全景接口（首屏使用）
export const fetchDashboard = async () => {
  if (API_BASE) {
    try {
      const resp = await axios.get(`${API_BASE}/api/v1/dashboard`);
      return resp.data;
    } catch (e) {
      console.error('Dashboard API failed:', e);
    }
  }
  // Fallback 1：同源静态数据（public/data/all_indicators.json）
  try {
    const local = await axios.get(LOCAL_DATA_URL, { responseType: 'text', transformResponse: (d) => d });
    return normalizeGithubData(parseJsonLoose(local.data));
  } catch (e) {
    console.warn('本地静态数据不可用，回退 GitHub：', e?.message || e);
  }
  // Fallback 2：GitHub 远程数据（按文本拉取，自行容错解析）
  const GITHUB_URL = `${GITHUB_RAW_BASE}/all_indicators.json`;
  try {
    const resp = await axios.get(GITHUB_URL, { responseType: 'text', transformResponse: (d) => d });
    return normalizeGithubData(parseJsonLoose(resp.data));
  } catch (e) {
    console.error('GitHub fetch failed:', e);
    throw e;
  }
};

// 将 GitHub JSON 格式转换为前端期望的格式
function normalizeGithubData(raw) {
  const { meta, overview, china, fred, assets } = raw;

  // 计算数据新鲜度
  const dataDate = meta?.data_date || new Date().toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  let dataFreshness = 'expired';
  if (dataDate === today) dataFreshness = 'fresh';
  else if (dataDate === yesterday) dataFreshness = 'stale';

  // 构建 factor_details（如果不存在）
  const factorDetails = overview?.factor_details || generateFactorDetails(fred, china);

  return {
    meta: {
      ...(meta || {}),
      updated_at: meta?.updated_at || new Date().toISOString(),
      data_date: dataDate,
      data_freshness: dataFreshness,
      status: meta?.status || 'success',
    },
    overview: {
      // 展示层不再伪造业务结论：字段缺失时保留 null，由 UI 显式呈现「未提供」
      bias: overview?.bias || 'INCOMPLETE',
      confidence: overview?.confidence ?? null,
      score: overview?.score ?? null,
      label: overview?.label || '数据不足',
      primary_driver: overview?.primary_driver || [],
      suggestions: overview?.suggestions || null,
      narrative: overview?.narrative || '',
      factor_details: factorDetails,
    },
    china_core: normalizeChinaData(china),
    global_macro: normalizeFredGlobal(fred),
    fx_liquidity: normalizeFxLiquidity(fred, assets, china),
    assets: normalizeAssets(assets, fred),
    risk_monitor: normalizeRiskMonitor(fred),
    // 采集脚本生成的「较上次变化」：浏览器只读这份随数据同步的快照，不读 archives 目录
    changes: raw?.changes || null,
    // 原始数据新鲜度索引：仅透出 date / period / stale，用于页面诚实标注「数据停更」
    freshness: buildFreshnessIndex(raw),
  };
}

function buildFreshnessIndex(raw) {
  const out = {};
  ['china', 'fred', 'assets'].forEach((group) => {
    const src = raw?.[group];
    if (!src || typeof src !== 'object') return;
    Object.entries(src).forEach(([key, val]) => {
      if (!val || typeof val !== 'object') return;
      out[`${group}.${key}`] = {
        date: val.date || null,
        period: val.period || null,
        stale: val.stale === true,
        quality: val.quality || null,
      };
    });
  });
  return out;
}

function generateFactorDetails(fred, china) {
  const vix = fred?.vix?.value;
  const spread = calculateSpread(china?.cn_10y_yield?.value, fred?.us_10y_yield?.value);
  const hySpread = fred?.hy_spread_oas?.value;
  const northMoney = china?.north_money_3d?.value;

  return {
    vix: { signal: vix ? (vix < 14 ? 2 : vix < 18 ? 1 : vix < 22 ? 0 : vix < 28 ? -1 : -2) : 0, weight: 0.15, view: '--', narrative: '' },
    cn_us_spread: { signal: spread ? (spread > -150 ? 2 : spread > -200 ? 1 : spread > -250 ? 0 : -1) : 0, weight: 0.20, view: '--', narrative: '' },
    m1_m2_spread: { signal: 0, weight: 0.25, view: '--', narrative: '' },
    north_money: { signal: northMoney ? (northMoney > 100 ? 2 : northMoney > 50 ? 1 : northMoney > -50 ? 0 : northMoney > -100 ? -1 : -2) : 0, weight: 0.15, view: '--', narrative: '' },
    credit_spread: { signal: hySpread ? (hySpread < 350 ? 2 : hySpread < 450 ? 1 : hySpread < 550 ? 0 : hySpread < 700 ? -1 : -2) : 0, weight: 0.25, view: '--', narrative: '' },
  };
}

function calculateSpread(cnYield, usYield) {
  if (cnYield && usYield) return (cnYield - usYield) * 100;
  return null;
}

function normalizeChinaData(china) {
  return {
    cn_pmi_official: { value: china?.cn_pmi_official?.value, source: 'AKShare' },
    cn_pmi_nonmfg: { value: china?.cn_pmi_nonmfg?.value, source: 'AKShare' },
    cn_pmi_caixin: { value: china?.cn_pmi_caixin?.value, source: 'AKShare' },
    cn_cpi_yy: { value: china?.cn_cpi_yy?.value, source: 'AKShare' },
    cn_ppi_yy: { value: china?.cn_ppi_yy?.value, source: 'AKShare' },
    cn_m1_m2_spread: china?.cn_m1_m2_spread || null,
    cn_lpr_1y: { value: china?.cn_lpr_1y?.value, source: 'AKShare' },
    cn_social_financing: { value: china?.cn_social_financing?.value, source: 'AKShare' },
    cn_10y_yield: china?.cn_10y_yield || null,
    north_money_3d: { value: china?.north_money_3d?.value || china?.north_money?.value, source: 'AKShare' },
    north_money: { value: china?.north_money?.value, source: 'AKShare' },
  };
}

function normalizeFredGlobal(fred) {
  return {
    us_ism_pmi: { value: fred?.us_ism_pmi?.value, source: fred?.us_ism_pmi?.source || 'FRED' },
    us_core_pce_yy: { value: fred?.us_core_pce_yy?.value, source: 'FRED' },
    us_cpi_yy: { value: fred?.us_cpi_yy?.value, source: 'FRED' },
    fed_balance_sheet: { value: fred?.fed_balance_sheet?.value, source: 'FRED' },
    on_rrp_balance: { value: fred?.on_rrp_balance?.value, source: 'FRED' },
    fed_funds_rate: { value: fred?.fed_funds_rate?.value, source: 'FRED' },
    us_10y_yield: { value: fred?.us_10y_yield?.value, source: 'FRED' },
    us_2y_yield: { value: fred?.us_2y_yield?.value, source: 'FRED' },
  };
}

function normalizeFxLiquidity(fred, assets, china) {
  // cn_10y_yield 在数据里挂在 china 组，assets/fred 均无该字段，按组兜底
  const cn10y = china?.cn_10y_yield?.value ?? assets?.cn_10y_yield?.value ?? fred?.cn_10y_yield;
  const us10y = fred?.us_10y_yield?.value;
  const spread = cn10y != null && us10y != null ? (cn10y - us10y) * 100 : null;

  return {
    dxy_idx: { value: fred?.dxy_idx?.value, source: 'FRED' },
    cn_us_10y_spread: { value: spread, source: 'calculated' },
    usd_cnh: { value: assets?.usd_cnh?.value, source: 'yfinance' },
    usd_jpy: { value: assets?.usd_jpy?.value, source: 'yfinance' },
  };
}

function normalizeAssets(assets, fred) {
  return {
    spx: { value: fred?.spx?.value || assets?.spx?.value, source: 'FRED/yfinance' },
    hs300: { value: assets?.hs300?.value, source: 'yfinance' },
    hsi: { value: assets?.hsi?.value, source: 'yfinance' },
    nk225: { value: assets?.nk225?.value, source: assets?.nk225?.source || 'yfinance' },
    gold_spot: { value: assets?.gold_spot?.value || assets?.gold?.value, source: 'yfinance' },
    wti_oil: { value: assets?.wti_oil?.value || assets?.crude?.value, source: 'yfinance' },
    btc_usd: { value: fred?.btc_usd?.value, source: 'FRED' },
    us_10y_yield: { value: fred?.us_10y_yield?.value, unit: '%', source: 'FRED' },
  };
}

function normalizeRiskMonitor(fred) {
  return {
    vix: { value: fred?.vix?.value, source: 'FRED' },
    move_idx: { value: fred?.move_idx?.value, source: fred?.move_idx?.source || 'FRED' },
    hy_spread_oas: { value: fred?.hy_spread_oas?.value, source: 'FRED' },
    ted_spread: { value: fred?.ted_spread?.value, source: 'FRED' },
    cn_vix: { value: fred?.cn_vix?.value, source: 'FRED' },
  };
}

// 顶层概览（独立刷新）
export const fetchOverview = () => {
  if (!API_BASE) return Promise.reject(new Error('No API configured'));
  return axios.get(`${API_BASE}/api/v1/overview`).then(r => r.data);
};

// 各模块独立接口
export const fetchChinaCore = () => {
  if (!API_BASE) return Promise.reject(new Error('No API configured'));
  return axios.get(`${API_BASE}/api/v1/china-core`).then(r => r.data);
};

export const fetchGlobalMacro = () => {
  if (!API_BASE) return Promise.reject(new Error('No API configured'));
  return axios.get(`${API_BASE}/api/v1/global-macro`).then(r => r.data);
};

export const fetchFxLiquidity = () => {
  if (!API_BASE) return Promise.reject(new Error('No API configured'));
  return axios.get(`${API_BASE}/api/v1/fx-liquidity`).then(r => r.data);
};

export const fetchAssets = () => {
  if (!API_BASE) return Promise.reject(new Error('No API configured'));
  return axios.get(`${API_BASE}/api/v1/assets`).then(r => r.data);
};

export const fetchRisk = () => {
  if (!API_BASE) return Promise.reject(new Error('No API configured'));
  return axios.get(`${API_BASE}/api/v1/risk`).then(r => r.data);
};

export const fetchVixHistory = (days = 30) => {
  if (!API_BASE) return Promise.reject(new Error('No API configured'));
  return axios.get(`${API_BASE}/api/v1/vix-history`, { params: { days } });
};

// 兼容层：将新 API 结构映射回旧字段名（Dashboard.jsx 使用）
export const fetchAllData = async () => {
  const raw = await fetchDashboard();
  const { meta, overview, china_core, global_macro, fx_liquidity, assets: newAssets, risk_monitor } = raw;
  
  const china = {
    pmi: china_core?.cn_pmi_official,
    cpi: china_core?.cn_cpi_yy,
    ppi: china_core?.cn_ppi_yy,
    m1m2: china_core?.cn_m1_m2_spread,
    social: china_core?.cn_social_financing,
    lpr: china_core?.cn_lpr_1y,
    north_bound: china_core?.north_money_3d,
    a_share_iv: risk_monitor?.cn_vix,
    sentiment: overview?.score != null ? { value: overview.score } : null,
    confidence: overview?.confidence,
  };
  
  const fred = {
    vix: risk_monitor?.vix,
    ism: global_macro?.us_ism_pmi,
    dxy: fx_liquidity?.dxy_idx,
    baml: risk_monitor?.hy_spread_oas,
    move: risk_monitor?.move_idx,
    dgs10: global_macro?.us_10y_yield,
    dgs2: global_macro?.us_2y_yield,
  };
  
  const assets = {
    sp500: newAssets?.spx,
    hs300: newAssets?.hs300,
    gold: newAssets?.gold_spot,
    crude: newAssets?.wti_oil,
    usd_cnh: fx_liquidity?.usd_cnh,
  };
  
  return {
    overview,
    china,
    fred,
    assets,
    updated_at: meta?.updated_at,
  };
};
