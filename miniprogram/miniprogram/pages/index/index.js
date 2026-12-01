// 首页：总览 / 份额 / 成本线 / 口径 四个视图。逻辑和网页版 public/index.html 一致，
// 区别只在于渲染方式：这里先把文字和颜色算成视图模型，再交给 setData，由 WXML 绑定。

const fmt = require('../../utils/format.js');
const chart = require('../../utils/chart.js');
const config = require('../../config.js');

const { nf, signed, pctS, tone, colored, coloredPct, plain, md, table, cell } = fmt;

const RANGES = { '5d': '5天', '1m': '1月', '3m': '3月', '6m': '6月', '1y': '1年', all: '全部' };
const WINDOWS = { d1: ['今日', 1], d5: ['5日', 5], d20: ['20日', 20], ytd: ['今年', 'ytd'] };
const KIND = { anchor: '官方锚点', signal: '信号日', calibration: '校准' };
const CACHE_KEY = 'datasetCache';
const TABS = [['overview', '总览'], ['shares', '份额'], ['cost', '成本线'], ['method', '口径']];

// 数据集不放进 data（有几百 KB），放在页面实例上
let D = null;

// ---------- 区间、视角 ----------
function rangeBounds(range) {
  const n = D.dates.length;
  if (range === 'all') return [0, n - 1];
  if (range === '5d') return [Math.max(0, n - 5), n - 1];
  const t = new Date(`${D.asOf}T00:00:00Z`);
  t.setUTCMonth(t.getUTCMonth() - { '1m': 1, '3m': 3, '6m': 6, '1y': 12 }[range]);
  const from = D.dates.findIndex((d) => d >= t.toISOString().slice(0, 10));
  return [Math.max(from, 0), n - 1];
}
function idxOf(date) {
  if (!date) return -1;
  let lo = 0;
  let hi = D.dates.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (D.dates[m] <= date) {
      ans = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return ans;
}
const rangeList = (current) => Object.entries(RANGES).map(([k, label]) => ({ k, label, on: k === current }));

// 取某个视角的数据：'TOTAL' 全部标的、'IDX:沪深300' 同指数分组合计、或单只代码
function scopeData(scope) {
  if (scope === 'TOTAL') {
    return {
      total: D.total, est: D.inferred.total, capped: D.inferred.capped, ref: D.reference.total, start: idxOf(D.inferred.start),
      anchors: D.inferred.anchors.map((a) => ({ ...a, t: idxOf(a.date) })), signals: D.inferred.signals, delta: D.delta,
      name: `${D.etfs.length}只合计`,
    };
  }
  const codes = scope.indexOf('IDX:') === 0 ? D.etfs.filter((e) => e.index === scope.slice(4)).map((e) => e.code) : [scope];
  const parts = codes.map((code) => {
    const etf = D.etfs.find((e) => e.code === code);
    const b = D.inferred.byCode[code];
    return {
      total: etf.shares, est: b.series, capped: b.atCapSeries, ref: D.reference.byCode[code], start: idxOf(b.start),
      anchors: b.anchors, signals: b.signals, delta: etf.shares.map((v, i) => (i ? v - etf.shares[i - 1] : 0)), name: etf.short,
    };
  });
  if (parts.length === 1) return parts[0];
  const sum = (key) => parts[0][key].map((_, i) => parts.reduce((a, p) => a + (p[key][i] || 0), 0));
  const byDate = {};
  for (const p of parts) for (const a of p.anchors) byDate[a.date] = { ...a, shares: (byDate[a.date] ? byDate[a.date].shares : 0) + a.shares };
  const byT = {};
  for (const p of parts) for (const s of p.signals) byT[s.t] = { t: s.t, dir: s.dir, flow: (byT[s.t] ? byT[s.t].flow : 0) + s.flow };
  return {
    total: sum('total'), est: sum('est'), ref: sum('ref'),
    capped: parts[0].capped.map((_, i) => parts.some((p) => p.capped[i])),
    start: Math.min(...parts.map((p) => p.start)),
    anchors: Object.keys(byDate).map((k) => byDate[k]).sort((a, b) => a.t - b.t),
    signals: Object.keys(byT).map((k) => byT[k]).sort((a, b) => a.t - b.t),
    delta: sum('delta'), name: `${scope.slice(4)}合计`,
  };
}
function scopeChoices() {
  const indexes = [];
  for (const e of D.etfs) if (indexes.indexOf(e.index) < 0) indexes.push(e.index);
  const groups = indexes.filter((ix) => D.etfs.filter((e) => e.index === ix).length > 1).map((ix) => [`IDX:${ix}`, `${ix}合计`]);
  return [['TOTAL', `${D.etfs.length}只合计`], ...groups, ...D.etfs.map((e) => [e.code, e.short])];
}
function indexChoices() {
  return [['none', '无'], ...D.indexes.map((x) => [x.code, x.name])];
}

// 走势图的数据
function trendModel({ range, scope, index, showTotal = true, showRef = true, showBars = true }) {
  const [from, to] = rangeBounds(range);
  const sc = scopeData(scope);
  const cut = (arr) => arr.slice(from, to + 1);
  const ix = D.indexes.find((x) => x.code === index);
  return {
    range, dates: cut(D.dates), total: showTotal ? cut(sc.total) : [], est: cut(sc.est), capped: sc.capped ? cut(sc.capped) : null,
    ref: showRef ? cut(sc.ref) : [], delta: showBars ? cut(sc.delta) : [],
    start: sc.start - from, index: ix ? { name: ix.name, values: cut(ix.close), full: ix.close } : null,
    anchors: sc.anchors.filter((a) => a.t >= from && a.t <= to).map((a) => ({ i: a.t - from, shares: a.shares, label: a.label })),
    signals: sc.signals.filter((s) => s.t >= from && s.t <= to).map((s) => ({ i: s.t - from, dir: s.dir })),
    pendingLast: !!D.pending && to === D.dates.length - 1, // 最后一个点是盘中价格点
    full: sc, from,
  };
}
// 图例读数：i 为 -1 时显示最新值
function trendLegend(m, i) {
  const n = m.dates.length;
  const k = i < 0 ? n - 1 : i;
  const f = m.full;
  const g = m.from + k;
  const chg = (arr) => (g > 0 && arr[g] != null && arr[g - 1] != null ? arr[g] - arr[g - 1] : null);
  const items = [];
  if (m.total.length) items.push({ sw: 'tot', name: '总份额', value: nf(m.total[k], 1), chg: colored(chg(f.total), 1) });
  items.push({ sw: 'est', name: '国家队估算', value: nf(m.est[k], 1), chg: colored(chg(f.est), 1) });
  if (m.index) {
    const c = g > 0 ? chg(m.index.full) / m.index.full[g - 1] : 0;
    items.push({ sw: 'idx', name: m.index.name, value: nf(m.index.values[k], 2), chg: coloredPct(c) });
  }
  if (m.ref.length) items.push({ sw: 'ref', name: '份额参照', value: nf(m.ref[k], 1), chg: colored(chg(f.ref), 1) });
  if (m.delta.length) items.push({ sw: 'bar', name: '日增减', value: signed(f.delta[g], 1), chg: null, tone: tone(f.delta[g]) });
  return { date: m.dates[k] + (m.pendingLast && k === n - 1 ? ' 盘中' : ''), items };
}

function windowChange(etf, win) {
  const n = D.dates.length;
  const last = n - 1;
  if (win === 'ytd') return etf.shares[last] - etf.shares[idxOf(D.stats.ytdBase)];
  return etf.shares[last] - etf.shares[last - WINDOWS[win][1]];
}

Page({
  data: {
    loading: true, error: '', statusText: '加载中…', syncing: false,
    tab: 'overview', tabs: TABS.map(([k, label]) => ({ k, label, on: k === 'overview' })),
    hero: null, off: null, pnl: null, tot: null, ov: null, sh: null, cost: null, method: null,
  },

  onLoad() {
    this.S = {
      tab: 'overview', range: '3m', scope: 'TOTAL', showTotal: true, showRef: true, showBars: true, index: '399006',
      shRange: '3m', shScope: 'TOTAL', shIndex: '399006', shWindow: 'd1', costCode: '510300', costRange: '3m',
    };
    this.charts = {
      ov: chart.createChart(this, '#ovChart', (i) => this.setData({ 'ov.legend': trendLegend(this.ovModel, i) })),
      sh: chart.createChart(this, '#shChart', (i) => this.setData({ 'sh.legend': trendLegend(this.shModel, i) })),
      cost: chart.createChart(this, '#costChart', (i) => this.setData({ 'cost.legend': costLegend(this.costModel, i) })),
    };
    if (wx.onWindowResize) wx.onWindowResize(() => Object.values(this.charts).forEach((c) => c.render()));
    this.load();
  },
  onPullDownRefresh() {
    this.load(true).then(() => wx.stopPullDownRefresh(), () => wx.stopPullDownRefresh());
  },

  // ---------- 数据 ----------
  // 打开时先把本机缓存摆出来，再在后台刷新；拉不到就继续显示缓存，只在状态行里说明。
  // 从没加载成功过（没有任何缓存）才整页报错。下拉刷新不先摆缓存，直接重新拉
  async load(force) {
    const haveData = !!(D && D.dates && D.dates.length);
    if (force || haveData) {
      this.setData({ syncing: true });
    } else {
      const cached = readCache();
      this.setData(cached ? { loading: false, syncing: true, error: '' } : { loading: true, error: '' });
      if (cached) {
        D = cached.dataset;
        this.syncedAt = cached.syncedAt;
        this.setData({ statusText: cacheStatus(cachedStatusRefreshing, this.syncedAt) });
        this.renderAll();
      }
    }
    try {
      const { dataset, syncedAt } = await fetchDataset(force);
      D = dataset;
      if (!D.dates || !D.dates.length) throw new Error('云端还没有数据');
      this.syncedAt = syncedAt;
      const t = syncedAt ? formatTime(syncedAt) : '';
      this.setData({ loading: false, syncing: false, statusText: `截至 ${md(D.asOf)}${t ? ` · ${t}` : ''}` });
      this.renderAll();
    } catch (err) {
      this.setData({ loading: false, syncing: false });
      if (D && D.dates && D.dates.length) {
        this.setData({ statusText: cacheStatus(cachedStatusFailed, this.syncedAt) });
        if (force) wx.showToast({ title: '刷新失败，继续显示之前的数据', icon: 'none', duration: 2500 });
      } else {
        this.setData({ error: `加载失败：${errorHint(err)}` });
      }
    }
  },
  onRefresh() { this.load(true); },
  onRetry() { this.load(); },

  // ---------- 视图切换 ----------
  onTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (!tab || tab === this.S.tab) return;
    this.S.tab = tab;
    this.setData({
      tab,
      tabs: TABS.map(([k, label]) => ({ k, label, on: k === tab })),
    }, () => {
      if (tab === 'overview') this.charts.ov.set(chart.drawTrend(this.ovModel));
      if (tab === 'shares') this.charts.sh.set(chart.drawTrend(this.shModel));
      if (tab === 'cost') this.charts.cost.set(chart.drawCandles(this.costModel));
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    });
  },

  // ---------- 图表触摸 ----------
  onTouch(e) {
    const c = this.charts[e.currentTarget.dataset.chart];
    if (!c) return;
    const t = e.touches && e.touches[0];
    if (e.type === 'touchstart') c.touchStart(t);
    else if (e.type === 'touchmove') c.touchMove(t);
    else c.touchEnd();
  },

  // ---------- 总览 ----------
  onOvRange(e) { this.S.range = e.currentTarget.dataset.k; this.renderOverview(); },
  onOvScope(e) { this.S.scope = e.currentTarget.dataset.k; this.renderOverview(); },
  onOvLayer(e) {
    const k = e.currentTarget.dataset.k;
    if (k === 'total') this.S.showTotal = !this.S.showTotal;
    if (k === 'ref') this.S.showRef = !this.S.showRef;
    if (k === 'bars') this.S.showBars = !this.S.showBars;
    this.renderOverview();
  },
  onOvIndex(e) { this.S.index = e.currentTarget.dataset.k; this.renderOverview(); },

  renderOverview() {
    const S = this.S;
    const inf = D.inferred;
    const st = D.stats;
    const last = D.dates.length - 1;
    const count = D.etfs.length;
    const sa = inf.sinceAnchor || { date: '—', label: '暂无', officialShares: null, officialValue: null, change: null };
    const tc = inf.todayCheck || { flagged: 0, needed: inf.params.minCount, total: count };
    const ref = D.reference.total[last];
    // 当日判定：是信号日就说估算变动；否则说份额变了多少、有几只没达标
    const today = inf.today
      ? { text: `今日是信号日，估算变动 ${signed(inf.today.inferred, 1)} 亿份。`, tone: tone(inf.today.inferred) }
      : { text: `最新发布日 ${md(D.asOf)}：${count} 只合计 ${signed(st.today.shares, 2)} 亿份（${pctS(st.today.pct)}），${tc.flagged}/${tc.total} 只超过阈值（需同向不少于 ${tc.needed} 只），不算信号日。`, tone: '' };
    const hero = {
      qty: nf(inf.qty, 1), value: nf(inf.value, 0), price: priceLabel(),
      since: colored(sa.change, 1), d20: colored(inf.d20, 1), d5: colored(inf.d5, 1),
      note: `官方锚点 ${sa.date} ${sa.label}：${nf(sa.officialShares, 2)} 亿份（市值 ${nf(sa.officialValue, 0)} 亿元）。` +
        (inf.lastSignal ? `最近信号日 ${md(inf.lastSignal.date)} ${signed(inf.lastSignal.inferred, 1)} 亿份。` : ''),
      today,
      ref: nf(ref, 1), refChange: colored(ref != null && sa.officialShares != null ? ref - sa.officialShares : null, 1),
    };
    const off = { qty: nf(sa.officialShares, 2), note: `${sa.date} ${sa.label}披露 · 市值 ${nf(sa.officialValue, 0)} 亿元 · 下一次具名披露：2026 年报（2027-03-31 前）` };
    const pnl = { text: signed(inf.pnl, 0), tone: tone(inf.pnl), note: `${pctS(inf.pnlPct)} · 估算成本 ${nf(inf.cost, 0)} 亿元` };
    const tot = {
      title: `${count} 只 ETF 总份额`, qty: nf(D.total[last], 2),
      today: [plain(`${md(D.asOf)} `), colored(st.today.shares, 2, ' 亿份 '), coloredPct(st.today.pct), plain(` · 约 ${signed(st.today.amount, 0)} 亿元`)],
      row: [['近5日', st.d5], ['近20日', st.d20], ['较年初', st.ytd]].map(([k, v]) => ({ k, v: colored(v, 1) }))
        .concat([{ k: '为年初', v: plain(nf(st.ytdRatio * 100, 1) + '%') }]),
    };
    const sc = scopeData(S.scope);
    const ov = {
      scopeName: S.scope === 'TOTAL' ? '' : sc.name,
      ranges: rangeList(S.range),
      scopes: scopeChoices().map(([k, label]) => ({ k, label, on: k === S.scope })),
      layers: [['total', '总份额', S.showTotal], ['ref', '份额参照', S.showRef], ['bars', '日增减', S.showBars]].map(([k, label, on]) => ({ k, label, on })),
      indexes: indexChoices().map(([k, label]) => ({ k, label, on: k === S.index })),
      signals: sc.signals.slice(-12).reverse().map((s) => ({ text: `${md(D.dates[s.t])} ${signed(s.flow, 1)}`, tone: s.dir > 0 ? 'up' : 'down' })),
    };
    this.ovModel = trendModel({ range: S.range, scope: S.scope, index: S.index, showTotal: S.showTotal, showRef: S.showRef, showBars: S.showBars });
    ov.legend = trendLegend(this.ovModel, -1); // 图例和视图模型一起生成，免得切换时先空一下
    this.setData({ hero, off, pnl, tot, ov }, () => this.charts.ov.set(chart.drawTrend(this.ovModel)));
  },

  // ---------- 份额 ----------
  onShRange(e) { this.S.shRange = e.currentTarget.dataset.k; this.renderShares(); },
  onShIndex(e) { this.S.shIndex = e.currentTarget.dataset.k; this.renderShares(); },
  onShWindow(e) { this.S.shWindow = e.currentTarget.dataset.k; this.renderShares(); },
  onShScope(e) { this.S.shScope = e.currentTarget.dataset.k; this.renderShares(); },

  renderShares() {
    const S = this.S;
    const last = D.dates.length - 1;
    const count = D.etfs.length;
    const winName = WINDOWS[S.shWindow][0];
    const rows = D.etfs.map((e) => ({ e, v: windowChange(e, S.shWindow) }));
    const max = Math.max(...rows.map((r) => Math.abs(r.v)), 1e-9);
    const bars = rows.map(({ e, v }) => ({ name: e.short, tone: tone(v), width: (Math.abs(v) / max) * 50, val: colored(v, 1) }));
    const items = [{ code: 'TOTAL', short: `${count}只合计`, sub: '全部标的 · 全体持有人的合计', shares: D.total }]
      .concat(D.etfs.map((e) => ({ ...e, sub: `${e.code} · ${e.company} ${e.name}` })));
    const list = items.map((e) => {
      const v = windowChange(e, S.shWindow);
      return { code: e.code, short: e.short, sub: e.sub, on: S.shScope === e.code, val: nf(e.shares[last], 1), chg: colored(v, 1) };
    });
    const sh = {
      compareSub: `${winName} · 亿份`, bars, list,
      window: Object.entries(WINDOWS).map(([k, [label]]) => ({ k, label, on: k === S.shWindow })),
      detailTitle: `${scopeData(S.shScope).name} · 份额走势`,
      ranges: rangeList(S.shRange),
      indexes: indexChoices().map(([k, label]) => ({ k, label, on: k === S.shIndex })),
    };
    this.shModel = trendModel({ range: S.shRange, scope: S.shScope, index: S.shIndex });
    sh.legend = trendLegend(this.shModel, -1);
    this.setData({ sh }, () => {
      this.charts.sh.set(chart.drawTrend(this.shModel));
      this.drawSparks();
    });
  },
  // 列表里的迷你走势：每行一个 canvas
  drawSparks() {
    wx.createSelectorQuery().in(this).selectAll('.spark').fields({ node: true, size: true, dataset: true }).exec((res) => {
      const dpr = wx.getSystemInfoSync().pixelRatio || 1;
      (res && res[0] ? res[0] : []).forEach((item) => {
        const values = scopeData(item.dataset.code).total.slice(-20);
        const canvas = item.node;
        if (!canvas) return;
        canvas.width = item.width * dpr;
        canvas.height = item.height * dpr;
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        chart.sparkline(canvas, ctx, item.width, item.height, values);
      });
    });
  },

  // ---------- 成本线 ----------
  onCostCode(e) { this.S.costCode = e.currentTarget.dataset.k; this.renderCost(); },
  onCostRange(e) { this.S.costRange = e.currentTarget.dataset.k; this.renderCost(); },

  buildCostModel() {
    const S = this.S;
    const etf = D.etfs.find((e) => e.code === S.costCode);
    const b = D.inferred.byCode[S.costCode];
    const [from, to] = rangeBounds(S.costRange);
    const cut = (arr) => arr.slice(from, to + 1);
    const closes = cut(etf.ohlc.c);
    return {
      range: S.costRange, code: S.costCode, dates: cut(D.dates), o: cut(etf.ohlc.o), h: cut(etf.ohlc.h), l: cut(etf.ohlc.l), c: closes,
      ma: { ma5: chart.sma(closes, 5), ma10: chart.sma(closes, 10), ma20: chart.sma(closes, 20) }, cost: b.avgCost, from,
      anchors: b.anchors.filter((a) => a.t >= from && a.t <= to).map((a) => ({ i: a.t - from, label: a.label })),
    };
  },
  renderCost() {
    const S = this.S;
    const etf = D.etfs.find((e) => e.code === S.costCode);
    const b = D.inferred.byCode[S.costCode];
    const lots = b.lots.slice().reverse();
    const lotRows = lots.map((l) => [cell(l.date), cell(KIND[l.kind] || l.kind), cell(nf(l.shares, 2)), cell(nf(l.price, 3)), cell(nf(l.shares * l.price, 1))]);
    const lotTable = table(['日期', '类型', '份额(亿份)', '价格', '金额(亿元)'], lotRows.length ? lotRows : [[cell('当前没有持仓批次', '', ''), cell(''), cell(''), cell(''), cell('')]],
      [cell('合计'), cell(''), cell(nf(b.qty, 2)), cell(nf(b.avgCost, 3)), cell(nf(b.cost, 1))]);
    const allRows = D.etfs.map((e) => {
      const x = D.inferred.byCode[e.code];
      return [cell(e.short), cell(nf(x.qty, 1)), cell(nf(x.pctOfFund * 100, 1) + '%'), cell(nf(x.avgCost, 3)), cell(nf(x.price, 3)), cell(signed(x.pnl, 0), tone(x.pnl))];
    });
    const allTable = table(['标的', '持仓', '占比', '成本', '现价', '盈亏'], allRows,
      [cell('合计'), cell(nf(D.inferred.qty, 1)), cell(''), cell(''), cell(''), cell(signed(D.inferred.pnl, 0), tone(D.inferred.pnl))]);
    const cost = {
      name: etf.name, code: `${etf.code} · ${etf.company}`,
      codes: D.etfs.map((e) => ({ k: e.code, label: e.short, on: e.code === S.costCode })),
      kv: [
        { k: '估算持仓', v: nf(b.qty, 1), sub: `亿份 · ${nf(b.pctOfFund * 100, 1)}%` },
        { k: '成本价', v: nf(b.avgCost, 3), sub: '' }, { k: '现价', v: nf(b.price, 3), sub: '' },
        { k: '浮盈亏', v: signed(b.pnl, 0), sub: '亿元', tone: tone(b.pnl) },
        { k: '幅度', v: b.avgCost ? pctS(b.price / b.avgCost - 1) : '—', sub: '', tone: tone(b.pnl) },
        { k: '状态', v: b.atCap ? '贴季报上限' : '未触约束', sub: '', tag: true },
      ],
      note: '持仓来自锚定推断：官方持仓定水平，信号日增减，季报约束压上限。锚点批次的买入价按锚点日收盘价计（假设）。',
      lots: lotTable, all: allTable,
      ranges: rangeList(S.costRange),
    };
    this.costModel = this.buildCostModel();
    cost.legend = costLegend(this.costModel, -1);
    this.setData({ cost }, () => this.charts.cost.set(chart.drawCandles(this.costModel)));
  },

  // ---------- 口径 ----------
  renderMethod() {
    const inf = D.inferred;
    const p = inf.params;
    const sa = inf.sinceAnchor;
    const count = D.etfs.length;
    const lastAnchor = inf.anchors[inf.anchors.length - 1];
    const universe = table(['标的', '汇金系份额', '占基金', '约束'], D.etfs.map((e) => {
      const b = inf.byCode[e.code];
      const a = b.anchors[b.anchors.length - 1];
      const cap = inf.caps.filter((c) => c.code === e.code).pop();
      const capText = cap ? `${cap.quarter}${cap.inferred ? ' 推定' : ''}` : '无';
      return [cell(e.short, '', `${e.code} · ${e.company}`), cell(nf(a ? a.shares : null, 2)),
        cell(a && e.shares[a.t] ? nf((a.shares / e.shares[a.t]) * 100, 1) + '%' : '—'),
        cell(capText, '', cap && cap.to < D.asOf ? '待新季报' : '')];
    }), [cell('合计'), cell(nf(lastAnchor ? lastAnchor.shares : null, 2)), cell(''), cell('')]);
    const anchors = table(['报告期', '份额(亿份)', '市值(亿元)'], inf.anchors.map((a) => [cell(`${a.date.slice(2)} ${a.label}`, '', `披露 ${a.publishedAt}`), cell(nf(a.shares, 2)), cell(nf(a.value, 0))]));
    const calib = table(['锚点日', '推断值', '官方值', '误差'], inf.calibrations.map((c) => [cell(c.date), cell(nf(c.inferred, 1)), cell(nf(c.official, 1)), cell(signed(c.error, 1), tone(c.error))]));
    const adjustments = inf.adjustments.map((a) => ({
      head: `${a.date} · ${a.code} · ${nf(a.from, 1)} → ${nf(a.to, 1)} 亿份`, inferred: !!a.inferred, why: a.reason,
    }));
    const method = {
      status: [
        ['份额数据截至', `${D.asOf}（已发布 ${D.dates.length - (D.pending ? 1 : 0)} 个交易日）`],
        ['价格截至', `${D.priceDate}${D.pending ? '（盘中价格点）' : ''}`], ['标的池', `${count} 只 ETF`],
        ['推断起点', `${inf.start}（首个官方锚点）`], ['最新官方锚点', `${sa.date} ${sa.label} · ${nf(sa.officialShares, 2)} 亿份`],
        ['最近信号日', inf.lastSignal ? `${inf.lastSignal.date} ${signed(inf.lastSignal.inferred, 1)} 亿份` : '无'],
        ['参数', `窗口 ${p.window} 日 · k=${p.k} · 同向≥${p.minCount} 只`],
      ].map(([k, v]) => ({ k, v })),
      params: p,
      universe, anchors, calib, adjustments,
      universeNote: `汇金系份额取最新一份有持有人表的报告（${lastAnchor ? lastAnchor.date : '—'}）。前 6 只是原帖的标的；另外 3 只沪深300ETF 是后加的，汇金对四只沪深300ETF 的持股都在 83%~89%，它们的份额变化最能看出汇金的进出。`,
      compare: [
        ['份额参照（上限）', `${nf(D.reference.total[D.dates.length - 1], 1)} 亿份`], ['国家队估算（本口径）', `${nf(inf.qty, 1)} 亿份`],
        ['浮盈亏（本口径）', { text: signed(inf.pnl, 0) + ' 亿元', tone: tone(inf.pnl) }],
        ['全份额归因（原帖，6 只）', `${nf(D.legacy.qty, 1)} 亿份`],
        ['浮盈亏（原帖，6 只）', { text: signed(D.legacy.pnl, 0) + ' 亿元', tone: tone(D.legacy.pnl) }],
      ].map(([k, v]) => ({ k, v: typeof v === 'string' ? { text: v, tone: '' } : v })),
    };
    this.setData({ method });
  },

  renderAll() {
    this.renderOverview();
    this.renderShares();
    this.renderCost();
    this.renderMethod();
  },
});

// 时刻 → "21:26"。接受时间戳（数字或数字串）或 ISO 字符串（meta.json 里的 syncedAt 就是 ISO 字符串）；无效时返回空串
function formatTime(value) {
  const d = new Date(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);
  if (!value || Number.isNaN(d.getTime())) return '';
  const pad = (n) => (n < 10 ? '0' : '') + n;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 读静态数据。先取很小的 meta.json 看各地址上的数据新旧，和本机缓存一致就不下载；
// 不一致（或下拉刷新）再从最新的那个地址取 dataset.json（压缩后约 160 KB），它下不了再按新旧顺序换下一个。
//
// 数据地址有多个候选（config.js）。国内到各条线路都是时通时断、快慢不定（2026-11-30 实测见 config.js），
// 而且几个地址上的版本不一定同步：GitHub Pages 每次运行都发布，jsDelivr 只有提交过的版本。
// 所以不能“谁先应答用谁”——旧版本答得快就会赢，而它和本机缓存是同一版，程序会以为没有更新
//（2026-12-01 真机上就是这样停在旧版本上的）。做法：meta.json 四个地址一起拿，第一个应答之后再等
// config.metaGraceMs 毫秒收齐其余的，选同步时间最新的那个。
async function fetchMeta() {
  const answers = await gatherJson(config.dataUrls.map((base) => `${base}/meta.json`), 8000, config.metaHeadStartMs || 0, config.metaGraceMs || 0);
  const good = answers.filter((item) => item.data && item.data.asOf).sort((x, y) => timeValue(y.data.syncedAt) - timeValue(x.data.syncedAt));
  if (!good.length) throw new Error('数据地址没有返回有效内容，检查 miniprogram/config.js 的 dataUrls');
  // 下载顺序：应答了的按新旧排（一样新的按快慢），没应答的排在最后兜底
  const fresh = good.map((item) => config.dataUrls[item.index]);
  return { meta: good[0].data, bases: [...fresh, ...config.dataUrls.filter((base) => fresh.indexOf(base) === -1)] };
}

// 同步时间 → 可比较的数字（meta.json 里是 ISO 字符串；时间戳也认）
function timeValue(value) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isNaN(n) ? 0 : n;
}

// 本机缓存的数据集。拉不到的时候靠它
function readCache() {
  try {
    const cached = wx.getStorageSync(CACHE_KEY);
    if (cached && cached.key && cached.text) {
      const dataset = JSON.parse(cached.text);
      if (dataset && dataset.dates && dataset.dates.length) return { key: cached.key, dataset, syncedAt: cached.key.split('|')[1] || 0 };
    }
  } catch (err) {
    // 缓存坏了就当没有
  }
  return null;
}

const cachedStatusRefreshing = 0; // 正在刷新，显示的是缓存
const cachedStatusFailed = 1;     // 刷新失败，继续显示缓存

// 状态行：显示的是哪一刻的数据
function cacheStatus(state, syncedAt) {
  const time = syncedAt ? formatTime(syncedAt) : '';
  const asOf = D && D.asOf ? md(D.asOf) : '';
  const head = asOf ? `截至 ${asOf} · ` : '';
  if (state === cachedStatusFailed) return `${head}刷新失败，显示的是${time ? ` ${time}` : ''}的数据`;
  return `${head}${time ? `${time} 的数据，` : ''}正在刷新…`;
}

async function fetchDataset(force) {
  const { meta, bases } = await fetchMeta();
  const cached = force ? null : readCache();
  if (cached && cached.key === `${meta.asOf}|${meta.syncedAt}`) return { dataset: cached.dataset, syncedAt: meta.syncedAt };
  const save = (dataset, base) => {
    if (!dataset || !dataset.dates || !dataset.dates.length) throw new Error('数据集下载失败');
    // 同步时间写在数据集里，按实际下到的这份标（旧的数据集没有，就按 meta 的）
    const syncedAt = dataset.syncedAt || meta.syncedAt;
    // 兜底地址上的版本可能比手里缓存的还旧：那就留着缓存的，不用旧的盖新的
    if (cached && !force && timeValue(cached.syncedAt) > timeValue(syncedAt)) return { dataset: cached.dataset, syncedAt: cached.syncedAt };
    try {
      wx.setStorageSync(CACHE_KEY, { key: `${dataset.asOf}|${syncedAt}`, text: JSON.stringify(dataset) });
    } catch (err) {
      // 超出本机缓存上限就不缓存
    }
    return { dataset, syncedAt };
  };
  let lastErr;
  for (const base of bases) {
    try {
      return save(await requestJson(`${base}/dataset.json`, bases.length > 1 ? 0 : 1), base);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('数据集下载失败');
}

function requestJson(url, retries = 1, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => wx.request({
      url, method: 'GET', timeout, dataType: 'json',
      success: (res) => (res.statusCode === 200 ? resolve(res.data) : reject(new Error(`HTTP ${res.statusCode}`))),
      fail: (err) => {
        if (left > 0) attempt(left - 1);
        else reject(new Error((err && err.errMsg) || '请求失败'));
      },
    });
    attempt(retries);
  });
}

// 同时向几个地址发同一个请求，把应答都收回来：全部应答了、或第一个成功之后再过 graceMs 毫秒，就结束（其余的取消）。
// 第一个地址有 headStartMs 毫秒的先发权：其余的等这么久再发；但第一个一失败，其余的立刻发出。
// 结果是 [{ index, data }]，按应答先后；一个都没成功才报错，报最后一个的错
function gatherJson(urls, timeout, headStartMs, graceMs) {
  return new Promise((resolve, reject) => {
    const tasks = urls.map(() => null);
    const answered = urls.map(() => false);
    let pending = urls.length;
    let lastErr;
    let graceTimer = null;
    let finished = false;
    const ok = [];
    const finish = () => {
      if (finished) return;
      finished = true;
      if (graceTimer) clearTimeout(graceTimer);
      tasks.forEach((t) => t && t.abort && t.abort());
      if (ok.length) resolve(ok);
      else reject(lastErr || new Error('请求失败'));
    };
    const settle = (i, err, res) => {
      if (finished || answered[i]) return;
      answered[i] = true;
      pending--;
      if (err || !res || res.statusCode !== 200) {
        // 失败对象（{ errMsg }）统一包成带 message 的 Error，后面翻译提示时只看 message
        lastErr = err ? new Error(err.message || err.errMsg || '请求失败') : new Error(`HTTP ${res && res.statusCode}`);
        if (i === 0) releaseOthers();
      } else {
        ok.push({ index: i, data: res.data });
        if (!graceTimer) graceTimer = setTimeout(finish, graceMs); // 第一个成功的到了，再给其余的 graceMs 毫秒
      }
      if (pending === 0) finish();
    };
    const send = (i) => {
      if (finished || answered[i] || tasks[i]) return;
      tasks[i] = wx.request({
        url: urls[i], method: 'GET', timeout, dataType: 'json',
        success: (res) => settle(i, null, res),
        fail: (err) => settle(i, err),
      });
    };
    const releaseOthers = () => urls.forEach((_, i) => i > 0 && send(i));
    send(0);
    if (headStartMs > 0) setTimeout(releaseOthers, headStartMs);
    else releaseOthers();
  });
}

// 把加载失败翻译成能照着做的提示。最常见的一种：小程序默认只允许请求后台配过的合法域名（要备案），
// 测试阶段的数据地址不在其中，要在手机上打开“开发调试”才会跳过这项检查
function errorHint(err) {
  const msg = String((err && err.message) || err || '');
  if (/url not in domain list/i.test(msg)) {
    return '数据地址不在小程序的合法域名里。请点右上角「···」→「开发调试」，打开后小程序会自动重启，然后再试。';
  }
  if (/timeout/i.test(msg)) return '连接数据地址超时。换一个网络（Wi-Fi 和流量互换）后再试。';
  if (/^request:fail/i.test(msg)) return `连不上数据地址（${msg.replace(/^request:fail\s*/, '')}）。换一个网络后再试。`;
  if (/^HTTP \d+/i.test(msg)) return `数据地址返回了 ${msg}。数据可能还没部署，或者 config.js 里的 dataUrl 不对。`;
  return msg;
}

// 价格的时点：交易日盘中数据集末尾带着“盘中价格点”，要和份额截至日分开说
function priceLabel() {
  if (!D.pending) return '按最新收盘价';
  const now = new Date(Date.now() + 8 * 3600e3); // 北京时间
  const intraday = now.toISOString().slice(0, 10) === D.priceDate && now.getUTCHours() * 60 + now.getUTCMinutes() < 15 * 60 + 5;
  return `按 ${md(D.priceDate)} ${intraday ? '盘中价' : '收盘价'}`;
}

function costLegend(m, i) {
  if (!m) return null;
  const k = i < 0 ? m.dates.length - 1 : i;
  const etf = D.etfs.find((e) => e.code === m.code);
  const prev = m.from + k > 0 ? etf.ohlc.c[m.from + k - 1] : null;
  const chg = prev ? m.c[k] / prev - 1 : 0;
  return {
    date: m.dates[k], o: nf(m.o[k], 3), h: nf(m.h[k], 3), l: nf(m.l[k], 3), c: nf(m.c[k], 3),
    chg: coloredPct(chg), ma5: nf(m.ma.ma5[k], 3), ma10: nf(m.ma.ma10[k], 3), ma20: nf(m.ma.ma20[k], 3),
  };
}
