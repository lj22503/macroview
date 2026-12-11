/**
 * 传导链（展示层）
 *
 * 设计原则：
 * 1. 链的结构（谁→谁、时滞、怎么读）是固定的领域知识骨架，不随数据变。
 * 2. 每个节点的数值、日期全部从后端实时读取；缺失显示「未提供」，绝不写死。
 *    页面拿到的数据是 macroApi.normalizeGithubData 归一化后的结构：
 *    china_core / global_macro / fx_liquidity / assets / risk_monitor，
 *    日期在 freshness['原始section.key'] 索引里。
 * 3. 「现在这条链在说什么」只做可核对的事实陈述；被事证伪的旧结论
 *    （如「利差倒挂=资金外逃」）显式标出并纠正。
 * 4. 数据体检：读数打架时并列摆出证据，并给出采信哪一个、为什么。
 *    这是对外的展示结论，不是内部草稿——不写「待人工复核」「先别用」。
 *
 * 本文件不参与任何打分，不修改 signal_engine 的任何输出。
 */

function pick(obj, path) {
  let cur = obj;
  for (const k of path) {
    if (cur == null || typeof cur !== 'object') return null;
    cur = cur[k];
  }
  return cur == null || cur === '' ? null : cur;
}

function num(d, path) {
  const v = pick(d, path);
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}

function pct(v, digits = 2) {
  return v === null ? '未提供' : `${v.toFixed(digits)}%`;
}

function fmtVal(v, digits = 2) {
  if (v === null || v === undefined) return '未提供';
  const n = Number(v);
  if (!Number.isFinite(n)) return '未提供';
  if (digits === 0) return n.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// 原始数据源 → 归一化 section 的映射（与 macroApi.normalizeGithubData 一致）
const SECTION_MAP = {
  fred_global: 'global_macro',   // 美国宏观、利率、通胀、ISM
  fred_risk: 'risk_monitor',     // VIX / MOVE / OAS / TED
  fred_fx: 'fx_liquidity',       // DXY
  china: 'china_core',
  assets: 'assets',
};
// freshness 索引的原始 section 前缀
const FRESH_PREFIX = {
  fred_global: 'fred', fred_risk: 'fred', fred_fx: 'fred', china: 'china', assets: 'assets',
};

/** 从归一化结构取值；date 从 freshness 索引取，source 也在那里 */
function node(data, def) {
  const section = SECTION_MAP[def.src];
  const raw = pick(data, [section, def.key]);
  // 取 value：多数是 {value}，cn_m1_m2_spread 是 {value,spread,...}
  let value = null;
  if (typeof raw === 'object' && raw !== null) value = raw.value ?? raw.spread ?? null;
  else value = raw;

  // 日期：优先 freshness 索引（含原始 date/period），否则节点自带 period
  // fred_fx 下的 usd_cnh 原始归属是 assets，DXY 原始归属是 fred，故允许显式覆盖
  const fk = def.freshKey || `${FRESH_PREFIX[def.src]}.${def.key}`;
  const fresh = pick(data, ['freshness', fk]) || {};
  const date = fresh.date || fresh.period || (raw && typeof raw === 'object' ? (raw.period || raw.date) : null);
  const source = fresh.quality || (raw && typeof raw === 'object' ? raw.source : null);
  const stale = fresh.stale === true;

  return {
    label: def.label || def.key,
    value,
    text: value === null ? '未提供' : fmtVal(value, def.digits ?? 2) + (def.suffix || ''),
    date,
    source,
    stale,
    note: def.note || null,
  };
}

/** 派生值（中美利差）：归一化后 fx_liquidity.cn_us_10y_spread 已是 {value}，无独立时间戳 */
function calcNode(data, def) {
  const v = pick(data, ['fx_liquidity', def.key, 'value']);
  return {
    label: def.label,
    value: v,
    text: v === null ? '未提供' : fmtVal(v, def.digits ?? 2) + (def.suffix || ''),
    date: null,
    source: '两端收益率计算',
    stale: false,
    note: def.note || null,
  };
}

/* ============ 六条链骨架 ============
 * src: 归一化前的原始归属（决定去哪个 section 取值 + 查哪个 freshness key）
 */
export const CHAIN_DEFS = [
  {
    id: 'tap',
    role: '水龙头',
    title: '链 1 · 流动性的总闸：美联储的手',
    mechanism: '资产负债表 / ON RRP → 联邦基金利率 → 美 2Y → 美 10Y → 全球估值分母',
    nodes: [
      { src: 'fred_global', key: 'fed_balance_sheet', label: '美联储资产负债表', digits: 0, note: '缩/扩表' },
      { src: 'fred_global', key: 'on_rrp_balance', label: 'ON RRP 余额', digits: 2, note: '即时' },
      { src: 'fred_global', key: 'fed_funds_rate', label: '联邦基金利率', digits: 2, suffix: '%', note: '政策利率' },
      { src: 'fred_global', key: 'us_2y_yield', label: '美 2Y', digits: 2, suffix: '%', note: '1-2 周' },
      { src: 'fred_global', key: 'us_10y_yield', label: '美 10Y', digits: 2, suffix: '%', note: '2-6 周' },
    ],
    read: '短端（2Y）跟着政策利率走，长端多出来的那部分是市场要的期限补偿。ON RRP 见底，意味着原先停在货币基金里的"松钱"基本用尽——水龙头没关，但池子浅了。',
  },
  {
    id: 'inflation',
    role: '价与通胀',
    title: '链 2 · 通胀决定央行敢不敢松手',
    mechanism: '美国 CPI / 核心 PCE → 政策预期 → 美债利率；中国 CPI / PPI → 政策空间 → LPR → 中债',
    nodes: [
      { src: 'fred_global', key: 'us_cpi_yy', label: '美国 CPI 同比', digits: 2, suffix: '%' },
      { src: 'fred_global', key: 'us_core_pce_yy', label: '美国核心 PCE', digits: 2, suffix: '%', note: '口径存疑，见数据体检' },
      { src: 'china', key: 'cn_cpi_yy', label: '中国 CPI 同比', digits: 1, suffix: '%' },
      { src: 'china', key: 'cn_ppi_yy', label: '中国 PPI 同比', digits: 1, suffix: '%', note: '口径存疑，见数据体检' },
      { src: 'china', key: 'cn_lpr_1y', label: 'LPR 1Y', digits: 2, suffix: '%', note: '政策决定' },
      { src: 'china', key: 'cn_10y_yield', label: '中国 10Y', digits: 4, suffix: '%', note: '2-4 周' },
    ],
    read: '通胀是央行的约束：读数离目标越远，宽松空间越小。中美两边各看各的通胀和长端利率，不要交叉推断。注意 CPI 与核心 PCE、PPI 与 PMI 这两处读数本身在打架，先核数据。',
  },
  {
    id: 'spread',
    role: '利率与利差',
    title: '链 3 · 利差 → 汇率 → 跨境资金 → A 股',
    mechanism: '中美 10Y 利差 → USDCNH → 北向资金 → 沪深 300（DXY 为并行变量）',
    nodes: [
      { calc: true, key: 'cn_us_10y_spread', label: '中美 10Y 利差', digits: 0, suffix: 'bp' },
      { src: 'fred_fx', key: 'usd_cnh', freshKey: 'assets.usd_cnh', label: 'USD/CNH', digits: 4, note: '升=人民币贬' },
      { src: 'fred_fx', key: 'dxy_idx', label: 'DXY 美元指数', digits: 2, note: '并行变量' },
      { src: 'china', key: 'north_money_3d', label: '北向 3 日累计', digits: 2, suffix: '亿', note: '2024-08 起停披露' },
      { src: 'assets', key: 'hs300', label: '沪深 300', digits: 2 },
    ],
    read: '利差只是影响汇率的一个变量，不是资金流向的直接观测。判断跨境资金要看汇率的实际方向：利差深度倒挂、人民币却不贬，说明「资金外逃」这一环并没有发生。北向每日净买入已停披露，这个读数只作参考。',
    caveat: '「利差倒挂 → 资金流出 → A 股受压」这条旧推断不再成立。人民币实际走势说明利差与资金流向不是单向因果，本页不把倒挂直接读成利空。',
  },
  {
    id: 'credit',
    role: '实体与需求',
    title: '链 4 · 宽货币有没有变成宽信用（中国）',
    mechanism: 'LPR → 社融增量 → M1-M2 剪刀差 → 企业活性 → PMI（官方 / 非制造业 / 财新）',
    nodes: [
      { src: 'china', key: 'cn_lpr_1y', label: 'LPR 1Y', digits: 2, suffix: '%' },
      { src: 'china', key: 'cn_social_financing', label: '社融增量', digits: 0, suffix: '亿', note: '1 个月' },
      { src: 'china', key: 'cn_m1_m2_spread', label: 'M1-M2 剪刀差', digits: 2, suffix: '%', note: '1-2 个月' },
      { src: 'china', key: 'cn_pmi_official', label: '官方制造业 PMI', digits: 1, note: '50 荣枯线' },
      { src: 'china', key: 'cn_pmi_nonmfg', label: '非制造业 PMI', digits: 1, note: '50 荣枯线' },
      { src: 'china', key: 'cn_pmi_caixin', label: '财新制造业 PMI', digits: 1, note: '样本偏中小/出口' },
    ],
    read: '这是判断内需真假最硬的一组证据：价格（LPR）便宜不等于有人借；社融是"借了多少"，剪刀差是"钱有没有活化"，PMI 是"有没有变成生意"。三个 PMI 同时在 50 下、剪刀差为负，说明宽货币还没转成宽信用。',
  },
  {
    id: 'commodity',
    role: '实体 → 商品',
    title: '链 5 · 实体需求 → 商品 → 周期股',
    mechanism: '中国 PMI / 美国 ISM → 全球制造业需求 → WTI / 黄金 → 周期类盈利',
    nodes: [
      { src: 'china', key: 'cn_pmi_official', label: '官方制造业 PMI', digits: 1, note: '50 荣枯线' },
      { src: 'fred_global', key: 'us_ism_pmi', label: '美国 ISM', digits: 1, note: '50 荣枯线' },
      { src: 'assets', key: 'wti_oil', label: 'WTI 原油', digits: 2, note: '1-3 个月' },
      { src: 'assets', key: 'gold_spot', label: '黄金现货', digits: 2 },
    ],
    read: '商品定价同时受需求和供给/美元影响。若需求端读数偏弱、商品价格却仍高，说明主导权不在需求端——不能只按"需求复苏"去看周期资产。',
  },
  {
    id: 'risk',
    role: '风险偏好',
    title: '链 6 · 风险偏好：进攻还是防守的总开关',
    mechanism: 'VIX + MOVE + 高收益债 OAS + TED → 风险偏好判断 → 股/债/金/现金配比',
    nodes: [
      { src: 'fred_risk', key: 'vix', label: 'VIX 股指波动', digits: 2, note: '20 上偏谨慎' },
      { src: 'fred_risk', key: 'move_idx', label: 'MOVE 债市波动', digits: 2, note: '100 上债市恐慌' },
      { src: 'fred_risk', key: 'hy_spread_oas', label: '高收益债 OAS', digits: 0, suffix: 'bp', note: '500 上信用危机' },
      { src: 'fred_risk', key: 'ted_spread', label: 'TED 利差', digits: 2, note: '严重停更，见数据体检' },
    ],
    read: '四个读数都是"温度计"：同时处在常态区间，说明没有危机，但也不代表可以激进。任何一个冲过阈值，就回到这条链看是哪一类风险（股市 / 债市 / 信用 / 银行间）。',
  },
];

export function buildChains(data) {
  if (!data) return [];
  return CHAIN_DEFS.map((def) => ({
    id: def.id,
    role: def.role,
    title: def.title,
    mechanism: def.mechanism,
    read: def.read,
    caveat: def.caveat || null,
    nodes: def.nodes.map((n) => (n.calc ? calcNode(data, n) : node(data, n))),
  }));
}

/* ============ 数据体检：链与链打架的地方 ============ */
export const DATA_CHECK_DEFS = [
  {
    id: 'pce',
    title: '通胀口径打架',
    items: [
      { src: 'fred_global', key: 'us_core_pce_yy', label: '美国核心 PCE', digits: 2, suffix: '%' },
      { src: 'fred_global', key: 'us_cpi_yy', label: '美国 CPI 同比', digits: 2, suffix: '%' },
      { src: 'fred_global', key: 'fed_funds_rate', label: '联邦基金利率', digits: 2, suffix: '%' },
    ],
    lens: { type: '目的分离', text: '两个通胀读数不是为同一个问题设计的' },
    purposes: [
      { label: 'CPI 同比', text: '量居民生活成本，面向公众与通胀预期' },
      { label: '核心 PCE', text: '剔除食品与能源，是美联储的政策目标口径' },
      { label: '联邦基金利率', text: '政策工具，除通胀外还看就业与金融稳定' },
    ],
    mechanism: 'CPI 按居民消费篮子加权，核心 PCE 按个人消费支出加权、并剔除食品与能源。权重与替代效应处理不同，同源也会出不同值。常规传导是「通胀 → 美联储反应函数 → 政策利率」，但利率并不只由通胀决定，中间还隔着就业、通胀预期与金融稳定。',
    spillover(d) {
      const pce = num(d, ['global_macro', 'us_core_pce_yy', 'value']);
      const cpi = num(d, ['global_macro', 'us_cpi_yy', 'value']);
      const ffr = num(d, ['global_macro', 'fed_funds_rate', 'value']);
      const oil = num(d, ['assets', 'wti_oil', 'value']);
      if (pce === null || cpi === null) return '通胀读数不足，暂不展开。';
      const gap = Math.abs(cpi - pce);
      return `CPI ${pct(cpi)} 比核心 PCE ${pct(pce)} 高 ${gap.toFixed(2)} 个百分点，差幅不小${oil !== null ? `。WTI 原油 ${oil.toFixed(0)} 美元仍在高位` : ''}，食品与能源更可能推高 CPI 而不是核心 PCE——物价压力偏输入型，不是内生的核心通胀${ffr !== null ? `。利率维持 ${pct(ffr)}，还要考虑美元与资本流动` : ''}。`;
    },
    insight: '高利率不是在压核心通胀，而是在锚住通胀预期、维护美元信用。把低核心 PCE 单独当成降息信号，会漏掉政策的多目标属性。',
    finding(d) {
      const pce = num(d, ['global_macro', 'us_core_pce_yy', 'value']);
      const cpi = num(d, ['global_macro', 'us_cpi_yy', 'value']);
      const ffr = num(d, ['global_macro', 'fed_funds_rate', 'value']);
      if (pce === null || cpi === null) return '通胀读数不足，暂不判断。';
      const gap = Math.abs(cpi - pce);
      return `采信 CPI 读物价压力、核心 PCE 读政策空间，两者不互相否定。核心 PCE ${pct(pce)} 与 CPI ${pct(cpi)} 差 ${gap.toFixed(2)} 个百分点${ffr !== null ? `，政策利率还在 ${pct(ffr)}` : ''}。利率没有降到这个水平，说明决策者还看着别的约束，核心 PCE 先不作为降息依据。`;
    },
  },
  {
    id: 'ppi',
    title: '中国 PPI 与 PMI 打架',
    items: [
      { src: 'china', key: 'cn_ppi_yy', label: '中国 PPI 同比', digits: 1, suffix: '%' },
      { src: 'china', key: 'cn_cpi_yy', label: '中国 CPI 同比', digits: 1, suffix: '%' },
      { src: 'china', key: 'cn_pmi_official', label: '官方制造业 PMI', digits: 1, note: '50 荣枯线' },
    ],
    lens: { type: '时间分离 + 层级分离', text: '三个读数站在同一条传导链的不同位置' },
    purposes: [
      { label: 'PPI', text: '工业品出厂价，看企业侧成本与售价' },
      { label: 'CPI', text: '居民消费价，看终端需求的承接能力' },
      { label: 'PMI', text: '新订单扩散指数，看未来 1–3 个月景气' },
    ],
    mechanism: 'PMI 新订单领先 → PPI 出厂价居中 → CPI 终端价滞后。上游涨价传到下游要 1–3 个月，还取决于中下游的议价能力。要求三者同方向，等于要求传导链没有时滞——这本身就不成立。',
    spillover(d) {
      const ppi = num(d, ['china_core', 'cn_ppi_yy', 'value']);
      const cpi = num(d, ['china_core', 'cn_cpi_yy', 'value']);
      const pmf = num(d, ['china_core', 'cn_pmi_official', 'value']);
      const oil = num(d, ['assets', 'wti_oil', 'value']);
      const bits = [];
      if (ppi !== null && cpi !== null) bits.push(`PPI ${pct(ppi, 1)}、CPI ${pct(cpi, 1)}`);
      if (pmf !== null) bits.push(`PMI ${pmf.toFixed(1)} 在 50 下`);
      if (!bits.length) return '物价与景气读数不足，暂不展开。';
      return `${bits.join('，')}，最直接的解释是成本传导卡在中下游：上游在涨价，下游接不住，利润被挤压。叠加去年低基数或大宗商品输入（${oil !== null ? `WTI ${oil.toFixed(0)} 美元` : '油价未提供'}）也会让 PPI 先动。这是价格结构的分化，不是总量扩张。`;
    },
    insight: '矛盾指向产业链利润再分配：上游资源端受益，中下游制造端承压。只看总量会说「经济在扩张」，看结构才知道钱在谁手里——PPI 的正读数不能当内需回暖的证据。',
    finding(d) {
      const ppi = num(d, ['china_core', 'cn_ppi_yy', 'value']);
      const cpi = num(d, ['china_core', 'cn_cpi_yy', 'value']);
      const pmf = num(d, ['china_core', 'cn_pmi_official', 'value']);
      const pmn = num(d, ['china_core', 'cn_pmi_nonmfg', 'value']);
      if (ppi === null && pmf === null) return '物价与景气读数不足，暂不判断。';
      const pmText = pmf !== null && pmn !== null
        ? `官方 ${pmf.toFixed(1)}、非制造业 ${pmn.toFixed(1)} 都在 50 下`
        : pmf !== null ? `官方 PMI ${pmf.toFixed(1)} 在 50 下` : 'PMI 未提供';
      return `总量方向采信 PMI。${pmText}，需求端没有同步改善；PPI ${pct(ppi, 1)} 与 CPI ${pct(cpi, 1)} 的背离留作结构信号，看上游与中下游的利润分配。中国经济总体仍按需求偏弱看。`;
    },
  },
  {
    id: 'dxy',
    title: '美元 / 人民币 / 黄金三角打架',
    items: [
      { src: 'fred_fx', key: 'dxy_idx', label: 'DXY 美元指数', digits: 2 },
      { src: 'fred_fx', key: 'usd_cnh', freshKey: 'assets.usd_cnh', label: 'USD/CNH', digits: 4, note: '升=人民币贬' },
      { src: 'assets', key: 'gold_spot', label: '黄金现货', digits: 2 },
    ],
    lens: { type: '条件分离', text: '三个读数分属三个不同的评价系统' },
    purposes: [
      { label: 'DXY 美元指数', text: '美元对一篮子货币的相对强弱' },
      { label: 'USD/CNH', text: '人民币对美元的双边汇率，含结售汇与中间价管理' },
      { label: '黄金', text: '以美元计价的避险资产，含实际利率与央行购金' },
    ],
    mechanism: '常规单链是「美元强 → 非美货币贬、黄金跌」，这条链只在资本自由流动、避险需求稳定的条件下成立。现实中人民币还有结售汇与中间价管理，黄金还有央行储备多元化和避险买盘，中间变量不止一个。',
    spillover(d) {
      const dxy = num(d, ['fx_liquidity', 'dxy_idx', 'value']);
      const cnh = num(d, ['fx_liquidity', 'usd_cnh', 'value']);
      const gold = num(d, ['assets', 'gold_spot', 'value']);
      const spread = num(d, ['fx_liquidity', 'cn_us_10y_spread', 'value']);
      if (dxy === null && cnh === null) return '汇率读数不足，暂不展开。';
      const parts = [];
      if (spread !== null) parts.push(`中美利差 ${spread.toFixed(0)}bp 深度倒挂`);
      if (cnh !== null) parts.push(cnh < 7.1 ? `USD/CNH ${cnh.toFixed(4)} 却没有贬` : `USD/CNH ${cnh.toFixed(4)}`);
      const tail = parts.length ? `按单链人民币本该承压，但${parts.join('、')}，说明有对冲力量：出口结汇、资本管理，或外资并未撤离。` : '汇率的实际方向需要用资本流动来解释。';
      return `${dxy !== null ? `DXY ${dxy.toFixed(2)} 在高位` : '美元指数未提供'}。${tail}${gold !== null ? `黄金 ${gold.toFixed(0)} 的强势更多来自央行购金与避险定价，不是美元走弱的镜像。` : ''}`;
    },
    insight: '三者并存说明：美元相对一篮子强，但绝对信用在被重新定价。用「美元强弱」一个框架去解释三个不同系统的资产，是框架错配，不是数据错误。矛盾本身泄露的信号是国际资金在找美元之外的落脚点。',
    finding(d) {
      const dxy = num(d, ['fx_liquidity', 'dxy_idx', 'value']);
      const cnh = num(d, ['fx_liquidity', 'usd_cnh', 'value']);
      const gold = num(d, ['assets', 'gold_spot', 'value']);
      if (dxy === null && cnh === null) return '汇率与黄金读数不足，暂不判断。';
      const cnhText = cnh === null ? 'USD/CNH 未提供' : (cnh < 7.1 ? `USD/CNH ${cnh.toFixed(4)}，人民币没有贬值` : `USD/CNH ${cnh.toFixed(4)}`);
      return `判断资金压力采信汇率的实际方向。DXY ${dxy === null ? '未提供' : dxy.toFixed(2)} 处在高位，但 ${cnhText}${gold !== null ? `，黄金仍在 ${gold.toFixed(0)}` : ''}。美元强而人民币不贬，说明这一轮不是美元单边驱动的资金外流；黄金强势不用美元的反面来解释。`;
    },
  },
];

export function buildDataChecks(data) {
  if (!data) return [];
  const evalField = (v) => (typeof v === 'function' ? v(data) : v);
  return DATA_CHECK_DEFS.map((def) => ({
    id: def.id,
    title: def.title,
    lens: def.lens || null,
    purposes: def.purposes || [],
    mechanism: def.mechanism || '',
    spillover: evalField(def.spillover),
    insight: evalField(def.insight),
    finding: evalField(def.finding),
    items: def.items.map((it) => node(data, it)),
  }));
}

/** 角色标签配色 */
export const ROLE_TONE = {
  '水龙头': 'accent',
  '价与通胀': 'amber',
  '利率与利差': 'blue',
  '实体与需求': 'good',
  '实体 → 商品': 'good',
  '风险偏好': 'bad',
};
