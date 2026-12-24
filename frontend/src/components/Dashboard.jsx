import { useState, useEffect, useMemo } from 'react';
import { fetchDashboard } from '../api/macroApi';
import { buildViewModel } from '../lib/decisionModel';
import { ROLE_TONE } from '../lib/chains';
import '../styles/dashboard.css';

// 指标词典：定义与口径说明（只说明读数含义，不做因果推断）
const FIELD_EXPLANATIONS = {
  '官方制造业PMI': '国家统计局按月公布的制造业采购经理调查扩散指数，50 为荣枯线：高于 50 表示受访企业景气度环比扩张，低于 50 表示收缩。',
  '财新制造业PMI': '财新公布的制造业 PMI，样本偏中小与出口型企业，与官方 PMI 的样本范围不同，两者背离时反映的是样本差异。',
  'M1-M2剪刀差': 'M1 同比增速减 M2 同比增速。M1 主要是企业活期存款与流通中现金，M2 在此基础上还包含定期存款与居民储蓄。数值为负表示活期资金增速慢于广义货币，读数本身不说明资金的具体用途。',
  'CPI同比': '居民消费价格指数同比涨幅，衡量居民消费端的价格变化。',
  'PPI同比': '工业生产者出厂价格指数同比涨幅，衡量工业品出厂端的价格变化。',
  'LPR (1年)': '贷款市场报价利率（1 年期），由报价行报价形成，是贷款定价的参考基准。',
  '社融增量': '社会融资规模增量，统计实体经济从金融体系获得的资金合计。该指标按月公布，期次滞后期通常为 1 至 2 个月。',
  '北向资金': '沪深港通北向渠道的成交净额。2024 年 8 月起交易所已停止披露每日实时净买入金额，本页的 3 日累计按可得口径与有效交易日样本计算。',
  '美国ISM PMI': '美国供应管理协会制造业 PMI，50 为荣枯线。',
  '核心PCE': '美国个人消费支出价格指数（剔除食品与能源）同比，是美联储关注的通胀口径之一。',
  '美国CPI同比': '美国居民消费价格指数同比。',
  '联邦基金利率': '美国联邦基金利率目标区间。',
  '美联储资产负债表': '美联储持有资产的总规模，扩表与缩表会改变银行体系的准备金水平。',
  '隔夜逆回购': '美联储隔夜逆回购（ON RRP）余额，反映货币市场基金等机构的资金停放规模。',
  'DXY美元指数': '美元对一篮子主要货币的汇率指数，数值上升表示美元相对走强。',
  '中美利差': '中国 10 年期国债收益率减美国 10 年期国债收益率，单位 bp。为负即通常所说的倒挂，表示中国长端收益率低于美国。跨境资金的实际流向还同时受汇率预期、结售汇管理、套保成本等因素影响，单看利差不足以判断资金流向。',
  'USD/CNH': '美元兑离岸人民币汇率，数值上升表示人民币相对美元贬值。',
  'USD/JPY': '美元兑日元汇率，数值上升表示日元相对美元贬值。',
  '标普500': '美国标普 500 指数。',
  '沪深300': '沪深 300 指数，由沪深两市规模与流动性靠前的 300 只股票构成。',
  '恒生指数': '香港恒生指数。',
  '日经225': '日本日经 225 指数。',
  '黄金': '伦敦金现货价格，单位美元/盎司。',
  'WTI原油': 'WTI 原油期货价格，单位美元/桶。',
  '比特币': '比特币兑美元价格。',
  '10Y美债收益率': '美国 10 年期国债收益率，是全球资产定价常用的无风险利率参考。',
  '10Y中债收益率': '中国 10 年期国债收益率，是国内长端利率的参考。',
  'VIX恐慌指数': '芝加哥期权交易所波动率指数，由标普 500 期权隐含波动率计算，反映市场对未来 30 天波动的定价水平。',
  'MOVE指数': 'ICE BofA 美债期权隐含波动率指数，衡量对象是国债市场而非股市。',
  '高收益债利差': '美国高收益公司债相对同期限国债的利差（OAS），单位 bp，反映信用债的风险补偿水平。',
  'A股VIX': 'A 股波动率指数，由对应期权隐含波动率计算。',
  '全球风险偏好': '模型按各因子加权汇总得到的整体标签（RISK_ON / NEUTRAL / RISK_OFF），只表示当前因子综合方向，不含对后市的预测。',
  '置信度': '模型给出的信号一致性程度：可用因子越多、方向越一致，数值越高。数值高只说明内部一致，不代表判断正确。',
  '权益仓位建议': '按风险偏好标签给出的配置比例参考，由规则计算得出，不构成投资建议。',
  '主要驱动因素': '本次评分中贡献绝对值较大的因子。',
};

// 与 dashboard.css 的 .dc-alloc-1..4 对应；此前写成 alloc-1..4 导致仓位条四段与图例色块全部透明
const ALLOC_CLASS = { equity: 'dc-alloc-1', bond: 'dc-alloc-2', gold: 'dc-alloc-3', cash: 'dc-alloc-4' };

function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ============ 顶栏 ============ */
function TopBar({ dataDate, updatedAt, onRefresh, loading, theme, onToggleTheme }) {
  return (
    <header className="mf-gh" data-mf-gh="v4">
      <div className="mf-gh-row1">
        <a
          className="mf-gh-home"
          href="https://mangofolio.com/?utm_source=scope&utm_medium=brand"
          aria-label="mangofolio 主站"
        >
          <img src="/favicon.svg" width="24" height="24" alt="" />
          <span>mangofolio</span>
        </a>
        <span className="mf-gh-hair" aria-hidden="true" />
        <a className="mf-gh-name" href="/">
          宏观仪表盘<em>· 看清世界</em>
        </a>
        <button
          className="mf-gh-burger"
          type="button"
          aria-label="展开本站菜单"
          onClick={(e) => e.currentTarget.closest('.mf-gh').classList.toggle('is-open')}
        >
          ☰
        </button>
      </div>
      <div className="mf-gh-row2">
        <nav className="mf-gh-nav" aria-label="本站导航">
          <span>中国宏观</span>
          <span>美联储</span>
          <span>主要资产</span>
          <span>情绪信号</span>
        </nav>
        <div className="mf-gh-utils dc-topbar-right">
          <span className="dc-date">数据截至 {dataDate || '—'}</span>
          <span className="dc-date dc-date-dim">更新 {fmtTime(updatedAt)}</span>
          <button
            className="dc-theme-toggle"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'}
            title={theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'}
          >
            <span className="dc-theme-icon" aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
            <span>{theme === 'dark' ? '亮色' : '暗色'}</span>
          </button>
          <button className="dc-refresh" onClick={onRefresh} disabled={loading}>
            {loading ? '刷新中' : '刷新'}
          </button>
        </div>
      </div>
    </header>
  );
}

/* ============ 第一层：仪表盘 ============ */
function Hero({ hero }) {
  if (!hero) return null;
  const allocText = Array.isArray(hero.alloc) && hero.alloc.length > 0
    ? hero.alloc.map((a) => `${a.name} ${a.pct}%`).join(' / ')
    : '本次未给出仓位参考（数据覆盖不足）';
  const changeTexts = Array.isArray(hero.change?.items) ? hero.change.items : [];

  return (
    <section className="dc-hero">
      <div className="dc-hero-topline">
        <span>数据截至 {hero.dataDate || '—'}</span>
        <span>覆盖 {hero.coverage || '—'}</span>
        <span>{hero.staleCount || 0} 项标注停更</span>
        <span className="dc-hero-boundary">不荐股 · 不预测涨跌 · 不承诺收益</span>
      </div>

      <div className="dc-hero-head">
        <div className="dc-hero-kicker">
          <span className={`dc-dot dc-dot-${hero.biasTone}`} />
          当前判断
        </div>
        <h1 className="dc-hero-title">{hero.focus || '本次没有生成整体说明。'}</h1>
        <p className="dc-hero-sub">当前状态：{hero.label || '—'} · {hero.biasText}</p>
      </div>

      <div className="dc-hero-grid">
        <article className="dc-hero-cell">
          <span className="dc-hero-cell-k">最该注意</span>
          <p className="dc-hero-cell-title">{hero.alert?.title || '本次没有发现明显读数打架'}</p>
          <p className="dc-hero-cell-v">{hero.alert?.finding || '四组读数方向一致，按证据往下读即可。'}</p>
        </article>
        <article className="dc-hero-cell">
          <span className="dc-hero-cell-k">较上次{hero.change?.date ? `（${hero.change.date}）` : ''}</span>
          {changeTexts.length
            ? changeTexts.map((line, i) => <p className="dc-hero-cell-v" key={i}>{line}</p>)
            : <p className="dc-hero-cell-v">本次尚无对比快照，下一次更新后显示。</p>}
        </article>
        <article className="dc-hero-cell">
          <span className="dc-hero-cell-k">怎么读这份报告</span>
          <p className="dc-hero-cell-v">体检报告看四个问题的结论；传导链看指标如何互相影响；仪表舱看原始数值与时间。</p>
        </article>
      </div>

      <div className="dc-hero-foot">
        规则输出仓位 {allocText} · 风险评分 {hero.score ?? '—'} · 内部一致性 {hero.confidence == null ? '—' : `${hero.confidence}%`}。仅为环境映射，不是投资建议。
      </div>
    </section>
  );
}


/* ============ 第二层：体检报告卡 ============ */
function Thermo({ position, tone, scale }) {
  return (
    <div className="dc-thermo">
      <div className="dc-track">
        <span className="dc-track-zone dc-zone-bad" />
        <span className="dc-track-zone dc-zone-flat" />
        <span className="dc-track-zone dc-zone-good" />
        {position !== null && (
          <span
            className={`dc-knob dc-knob-${tone}`}
            style={{ left: `${position}%` }}
          />
        )}
      </div>
      <div className="dc-scale">
        <span>{scale[0]}</span>
        <span>{scale[1]}</span>
        <span>{scale[2]}</span>
      </div>
    </div>
  );
}

function HealthCard({ card }) {
  const [open, setOpen] = useState(false);
  const verdict = card.verdict;
  const evidence = verdict?.evidence || [];
  const conflict = verdict?.conflict || null;

  return (
    <article className={`dc-card dc-card-${card.tone}`}>
      <h2 className="dc-card-q">{card.question}</h2>
      <p className={`dc-card-headline dc-val-${card.tone}`}>{card.headline}</p>

      <Thermo position={card.position} tone={card.tone} scale={card.scale} />

      {evidence.length > 0 && (
        <div className="dc-evidence">
          <h3 className="dc-evidence-head">支撑这个判断的读数</h3>
          <ul className="dc-evidence-list">
            {evidence.map((e) => (
              <li className="dc-evidence-item" key={e.label}>
                <span className="dc-evidence-label">{e.label}</span>
                <span className="dc-evidence-value">{e.text}</span>
                {e.note && <span className="dc-evidence-note">{e.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {conflict && (
        <div className="dc-conflict">
          <div className="dc-conflict-head">
            <span className="dc-conflict-tag">读数打架</span>
            <h3>{conflict.title}</h3>
          </div>
          <div className="dc-conflict-items">
            {conflict.items.map((it) => (
              <span className="dc-conflict-item" key={it.label}>
                <span className="dc-conflict-item-k">{it.label}</span>
                <span className="dc-conflict-item-v">{it.text}</span>
              </span>
            ))}
          </div>
          <p className="dc-conflict-finding">{conflict.finding}</p>
        </div>
      )}

      <div className="dc-card-foot">
        <button className="dc-more" onClick={() => setOpen((v) => !v)}>
          {open ? '收起' : '判断依据 / 数据说明'}
        </button>
        {open && (
          <div className="dc-narrative">
            {verdict?.method && (
              <p className="dc-narrative-row">
                <span className="dc-narrative-k">怎么得出的</span>
                <span>{verdict.method}</span>
              </p>
            )}
            <p className="dc-narrative-row">
              <span className="dc-narrative-k">主读数</span>
              <span>{card.metricLabel} {card.metricText}（模型单因子信号，不代表整卡结论）</span>
            </p>
            {card.stateRaw && card.stateRaw !== card.state && (
              <p className="dc-narrative-row">
                <span className="dc-narrative-k">模型标签</span>
                <span>{card.stateRaw}</span>
              </p>
            )}
            <p className="dc-narrative-row">
              <span className="dc-narrative-k">模型说明</span>
              <span>{card.narrative || '本次没有提供该因子的说明。'}</span>
            </p>
          </div>
        )}
      </div>
    </article>
  );
}

function HealthGrid({ cards }) {
  return (
    <section className="dc-section">
      <div className="dc-section-head">
        <h2 className="dc-section-title">体检报告</h2>
        <span className="dc-section-sub">四个用户最关心的问题，每个都有明确结论和支撑证据</span>
      </div>
      <div className="dc-cards">
        {cards.map((c) => (
          <HealthCard key={c.key} card={c} />
        ))}
      </div>
    </section>
  );
}


/* ============ 传导链：把散点读数串成因果链 ============ */
function ChainNode({ node }) {
  return (
    <span className={`dc-chain-node${node.stale ? ' is-stale' : ''}`} title={node.source ? `来源：${node.source}` : undefined}>
      <span className="dc-chain-node-label">
        {node.label}
        {node.note && <em className="dc-chain-node-note">{node.note}</em>}
      </span>
      <span className={`dc-chain-node-val${node.value === null ? ' dc-missing' : ''}`}>{node.text}</span>
      <span className="dc-chain-node-date">{node.date ? `截至 ${node.date}` : (node.source === '派生计算' ? '由两端收益率计算' : '未提供时间')}</span>
    </span>
  );
}

function ChainCard({ chain }) {
  return (
    <article className="dc-chain-card">
      <div className="dc-chain-card-head">
        <span className={`dc-role dc-role-${ROLE_TONE[chain.role] || 'accent'}`}>{chain.role}</span>
        <h3 className="dc-chain-title">{chain.title}</h3>
      </div>
      <p className="dc-chain-mechanism">{chain.mechanism}</p>
      <div className="dc-chain-flow">
        {chain.nodes.map((n, i) => (
          <span className="dc-chain-flow-item" key={`${chain.id}-${n.label}`}>
            {i > 0 && <span className="dc-chain-arrow" aria-hidden="true">→</span>}
            <ChainNode node={n} />
          </span>
        ))}
      </div>
      <div className="dc-chain-read">
        <span className="dc-chain-read-k">怎么读</span>
        <p>{chain.read}</p>
      </div>
      {chain.caveat && (
        <div className="dc-chain-caveat">
          <span className="dc-chain-caveat-k">口径纠正</span>
          <p>{chain.caveat}</p>
        </div>
      )}
    </article>
  );
}

function DataCheckCard({ check }) {
  return (
    <article className="dc-check-card">
      <div className="dc-check-top">
        <h3 className="dc-check-title">{check.title}</h3>
        {check.lens && (
          <span className="dc-check-lens">
            <b>{check.lens.type}</b>
            <em>{check.lens.text}</em>
          </span>
        )}
      </div>
      <div className="dc-check-items">
        {check.items.map((it) => (
          <div className="dc-check-item" key={it.label}>
            <span className="dc-check-item-label">{it.label}</span>
            <span className={`dc-check-item-val${it.value === null ? ' dc-missing' : ''}`}>{it.text}</span>
          </div>
        ))}
      </div>

      {check.purposes && check.purposes.length > 0 && (
        <div className="dc-check-row">
          <span className="dc-check-row-k">各自的目的</span>
          <ul className="dc-check-purposes">
            {check.purposes.map((p) => (
              <li key={p.label}><b>{p.label}</b><span>{p.text}</span></li>
            ))}
          </ul>
        </div>
      )}
      {check.mechanism && (
        <div className="dc-check-row">
          <span className="dc-check-row-k">传导机制</span>
          <p className="dc-check-row-v">{check.mechanism}</p>
        </div>
      )}
      {check.spillover && (
        <div className="dc-check-row">
          <span className="dc-check-row-k">还有什么在同时作用</span>
          <p className="dc-check-row-v">{check.spillover}</p>
        </div>
      )}
      {check.insight && (
        <div className="dc-check-insight">
          <span className="dc-check-insight-k">矛盾揭示了什么</span>
          <p>{check.insight}</p>
        </div>
      )}
      <p className="dc-check-finding"><span className="dc-check-finding-k">采信判断</span>{check.finding}</p>
    </article>
  );
}

function Chains({ chains, checks }) {
  if (!chains || chains.length === 0) return null;
  return (
    <section className="dc-section dc-chains-section">
      <div className="dc-section-head">
        <h2 className="dc-section-title">传导链</h2>
        <span className="dc-section-sub">22 个读数怎么互相影响 · 结构是固定的，数值每次读取都更新</span>
      </div>
      <p className="dc-chains-intro">
        单个读数只告诉你「现在多少」，链才告诉你「为什么、接下来动哪个」。
        从下往上追原因：股价 → 风险偏好 → 跨境资金 → 利差 → 通胀 → 水龙头，最多四层。
      </p>
      <div className="dc-chain-list">
        {chains.map((c) => <ChainCard chain={c} key={c.id} />)}
      </div>
      {checks && checks.length > 0 && (
        <div className="dc-check-block">
          <div className="dc-check-head">
            <h3 className="dc-check-head-title">数据体检 · 读数为什么打架</h3>
            <p>矛盾不是数据错误，是系统里的张力。按 TRIZ 的思路拆开看：先问这些读数的目的是否相同，再看传导是否同步，再看还有什么力量在同时作用。矛盾本身会泄露信息，最后才给采信判断。</p>
          </div>
          <div className="dc-check-grid">
            {checks.map((c) => <DataCheckCard check={c} key={c.id} />)}
          </div>
        </div>
      )}
    </section>
  );
}

/* ============ 第三层：仪表舱 ============ */
function Cockpit({ groups }) {
  const [active, setActive] = useState(groups[0]?.key || '');
  const current = groups.find((g) => g.key === active) || groups[0];

  const onKeyDown = (e) => {
    const idx = groups.findIndex((g) => g.key === active);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActive(groups[(idx + 1) % groups.length].key);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActive(groups[(idx - 1 + groups.length) % groups.length].key);
    }
  };

  const hasYtd = current?.rows?.some((r) => r.ytdText !== null && r.ytdText !== undefined);

  return (
    <details className="dc-cabin" open>
      <summary className="dc-cabin-summary">
        <span className="dc-cabin-title">仪表舱</span>
        <span className="dc-cabin-sub">全部指标明细 · 数值与口径对照</span>
      </summary>

      <div className="dc-tabs" role="tablist" onKeyDown={onKeyDown}>
        {groups.map((g) => (
          <button
            key={g.key}
            role="tab"
            aria-selected={g.key === active}
            className={`dc-tab${g.key === active ? ' is-active' : ''}`}
            onClick={() => setActive(g.key)}
          >
            {g.name}
          </button>
        ))}
      </div>

      <div className={`dc-cabin-head${hasYtd ? ' with-ytd' : ''}`}>
        <span>指标</span>
        <span>当前值</span>
        {hasYtd && <span>今年以来</span>}
        <span>数据时间</span>
      </div>

      {current && (
        <div className={`dc-rows${hasYtd ? ' with-ytd' : ''}`}>
          {current.rows.map((r) => (
            <div className="dc-row" key={r.label}>
              <span className="dc-row-label">
                {r.label}
                {r.stale && <em className="dc-stale" title={r.staleText}>停更</em>}
              </span>
              <span className={`dc-row-value${r.text === '—' ? ' dc-missing' : ''}`}>{r.text}</span>
              {hasYtd && (
                <span className={`dc-row-ytd${r.ytdText === '未采集' ? ' dc-missing' : ''}`}>
                  {r.ytdText ?? '—'}
                </span>
              )}
              <span className="dc-row-note">{r.dateText || '—'}</span>
            </div>
          ))}
        </div>
      )}
      <p className="dc-cabin-hint">数值取自原始数据源；年初基准未采集时显示「未采集」，不填估计值。好坏口径见下方指标词典。</p>
    </details>
  );
}

/* ============ 指标词典 ============ */
function Dictionary() {
  const entries = Object.entries(FIELD_EXPLANATIONS);
  return (
    <details className="dc-cabin dc-cabin-plain" open>
      <summary className="dc-cabin-summary">
        <span className="dc-cabin-title">指标词典</span>
        <span className="dc-cabin-sub">定义与口径 · 共 {entries.length} 条</span>
      </summary>
      <div className="dc-dict">
        {entries.map(([k, v]) => (
          <div className="dc-dict-item" key={k}>
            <span className="dc-dict-term">{k}</span>
            <span className="dc-dict-desc">{v}</span>
          </div>
        ))}
      </div>
    </details>
  );
}

/* ============ 页面 ============ */
function getInitialTheme() {
  try {
    const saved = localStorage.getItem('macroview-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch (_) { /* localStorage 不可用时忽略 */ }
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export default function Dashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0);
  const [theme, setTheme] = useState(getInitialTheme);

  useEffect(() => {
    try { localStorage.setItem('macroview-theme', theme); } catch (_) { /* 忽略 */ }
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(false);
    fetchDashboard()
      .then((d) => {
        if (!alive) return;
        if (!d || !d.meta) {
          setError(true);
        } else {
          setData(d);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setError(true);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [tick]);

  const vm = useMemo(() => buildViewModel(data), [data]);

  if (loading && !vm.ready) {
    return (
      <div className="dc-root" data-theme={theme}>
        <div className="dc-loading">
          <div className="dc-spinner" />
          正在读取宏观数据…
        </div>
      </div>
    );
  }

  if (!vm.ready) {
    return (
      <div className="dc-root" data-theme={theme}>
        <div className="dc-error">
          <p>{error ? '数据加载失败，请检查网络或稍后重试。' : '本次未取到可用数据。'}</p>
          <button className="dc-refresh" onClick={() => setTick((v) => v + 1)}>重新加载</button>
        </div>
      </div>
    );
  }

  return (
    <div className="dc-root" data-theme={theme}>
      <TopBar
        dataDate={vm.hero.dataDate}
        updatedAt={vm.hero.updatedAt}
        onRefresh={() => setTick((v) => v + 1)}
        loading={loading}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
      <main className="dc-main">
        <Hero hero={vm.hero} />
        <HealthGrid cards={vm.cards} />
        <Chains chains={vm.chains} checks={vm.dataChecks} />
        <Cockpit groups={vm.cockpit} />
        <Dictionary />
        <footer className="dc-footer">
          数据来源 FRED / AKShare / yfinance · 仓位信号由模型计算，环境结论由多指标交叉解读 · 本页仅做信息整理，不荐股、不预测涨跌、不承诺收益
        </footer>
      </main>
    </div>
  );
}
