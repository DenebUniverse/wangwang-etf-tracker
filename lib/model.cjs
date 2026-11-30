// 计算层：对齐交易日、算指标。所有口径都在这个文件里，本机服务、发布脚本和回测脚本共用。
// 口径说明见 docs/03-国家队识别方案.md：
//   口径 A（原帖口径，全份额归因）  estimateLegacyTeam()
//   口径 B（锚定推断）              inferTeam()
const { BUILD_START, DATA_START, ETFS, INDEXES, INFERENCE, ORIGINAL_SIX } = require('./config.cjs');

const isCompleteDay = (day) => !!day && ETFS.every((e) => Number.isFinite(day[e.code]));

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// 不晚于 date 的最后一个交易日的下标；没有则 -1
function lastIndexOnOrBefore(dates, date) {
  let lo = 0;
  let hi = dates.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (dates[mid] <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

// 某只 ETF 的官方锚点：[{ t, date, label, shares }]
function anchorsOf(dates, official, code) {
  return (official?.anchors ?? [])
    .filter((a) => a.byCode[code])
    .map((a) => ({ t: lastIndexOnOrBefore(dates, a.date), date: a.date, label: a.label, shares: a.byCode[code].shares }))
    .filter((a) => a.t >= 0);
}

// ---------- 信号：哪些日子像国家队的动作 ----------
// 某只 ETF 当日份额增减超过“过去 window 日增减的中位数 ± k×MAD”（窗口不含当期，
// 且不低于前一日份额的 relFloor），记为异常；当天同向异常的 ETF 不少于 minCount 只，才算“信号日”。
function computeSignals(dates, etfs, params = INFERENCE) {
  const n = dates.length;
  const changes = etfs.map((e) => e.shares.map((v, i) => (i ? v - e.shares[i - 1] : 0)));
  const signals = new Array(n).fill(null);
  for (let t = 1; t < n; t++) {
    const flags = changes.map((d, i) => anomalyDirection(d, t, etfs[i].shares[t - 1], params));
    const count = (dir) => flags.filter((f) => f === dir).length;
    const dir = count(1) >= params.minCount ? 1 : count(-1) >= params.minCount ? -1 : 0;
    if (!dir) continue;
    let flow = 0;
    flags.forEach((f, i) => {
      if (f === dir) flow += changes[i][t];
    });
    signals[t] = { dir, flags, flow };
  }
  return { changes, signals };
}

function anomalyDirection(changes, t, prevShares, params) {
  const win = changes.slice(Math.max(0, t - params.window), t);
  if (win.length < 10) return 0;
  const mid = median(win);
  const band = Math.max(mid + params.k * median(win.map((x) => Math.abs(x - mid))), params.relFloor * prevShares);
  return changes[t] > band ? 1 : changes[t] < -band ? -1 : 0;
}

// ---------- 口径 A：原帖口径 ----------
// 把 6 只 ETF 的份额增减全部视作“国家队”的买卖：
// 申购按当日收盘价计入成本（加权平均），赎回按持仓均价出账，持仓清零后重新起算
function estimateLegacyTeam(dates, etfs, start) {
  const first = Math.max(1, dates.findIndex((d) => d >= start));
  let pnl = 0;
  let cost = 0;
  let qtyAll = 0;
  const byCode = {};
  for (const etf of etfs) {
    let qty = 0;
    let basis = 0;
    for (let i = first; i < dates.length; i++) {
      const change = etf.shares[i] - etf.shares[i - 1];
      const price = etf.ohlc.c[i];
      if (change >= 0) {
        basis += change * price;
      } else {
        basis += change * (qty > 0 ? basis / qty : price);
      }
      qty += change;
      if (qty < 0) {
        qty = 0;
        basis = 0;
      }
    }
    const price = etf.ohlc.c[dates.length - 1];
    byCode[etf.code] = { qty, avgCost: qty > 0 ? basis / qty : 0, price, pnl: qty * price - basis };
    pnl += qty * price - basis;
    cost += basis;
    qtyAll += qty;
  }
  return { start: dates[first], qty: qtyAll, cost, pnl, pnlPct: cost > 0 ? pnl / cost : 0, byCode };
}

// ---------- 口径 B：锚定推断 ----------
// 官方持仓定水平，信号日提供增减，季报约束压上限，新锚点到达时校准。
function resolveCaps(constraints, params) {
  const caps = new Map();
  const add = (code, cap) => caps.set(code, [...(caps.get(code) ?? []), cap]);
  const groups = new Map();
  for (const item of constraints) {
    if (item.status === 'none' || item.status === 'feeder_only') {
      const key = `${item.year}${item.quarter}`;
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
  }
  for (const [quarter, items] of groups) {
    const make = (item, inferred) => ({
      quarter,
      from: item.from,
      to: item.to,
      ratio: params.capRatio,
      inferred,
      reason: inferred
        ? `推定：同季 ${items.length}/${ETFS.length} 只季报无 ≥20% 大户，本只季报措辞有歧义`
        : item.status === 'none'
          ? '季报：本季度无单一投资者持有比例达到 20%'
          : '季报：≥20% 名单里只有联接基金',
    });
    for (const item of items) add(item.code, make(item, false));
    // 国家队是作为一个整体通过多只 ETF 进出的；同一季度多数标的有明确约束时，其余标的沿用
    if (items.length >= params.groupMinFirm) {
      const firm = new Set(items.map((item) => item.code));
      const template = items[0];
      for (const etf of ETFS) {
        if (!firm.has(etf.code)) add(etf.code, make(template, true));
      }
    }
  }
  return caps;
}

// shareLast：最后一个份额已发布的交易日的下标。时间轴末尾如果带着“盘中价格点”，
// 那一天份额沿用前一日，份额类指标要以 shareLast 为准；市值、浮盈亏用最新价格，以最后一天为准
function inferTeam(dates, etfs, official, params = INFERENCE, shareLast = dates.length - 1) {
  const n = dates.length;
  const { changes, signals } = computeSignals(dates, etfs, params);
  const caps = resolveCaps(official?.constraints ?? [], params);

  const series = etfs.map(() => new Array(n).fill(null));
  const atCap = etfs.map(() => new Array(n).fill(false));
  const byCode = {};
  const calibrations = new Map();
  const adjustments = [];

  etfs.forEach((etf, i) => {
    const anchors = anchorsOf(dates, official, etf.code);
    const lots = [];
    const clamped = new Set();
    const out = { series: series[i], lots, anchors, start: null };
    byCode[etf.code] = out;
    if (!anchors.length) return;
    const first = anchors[0].t;
    out.start = dates[first];

    // 先进先出减仓
    const take = (amount) => {
      let left = amount;
      while (left > 1e-9 && lots.length) {
        const lot = lots[0];
        const qty = Math.min(lot.shares, left);
        lot.shares -= qty;
        left -= qty;
        if (lot.shares <= 1e-9) lots.shift();
      }
    };
    const capAt = (t) => (caps.get(etf.code) ?? []).find((c) => dates[t] >= c.from && dates[t] <= c.to) ?? null;

    // 锚点日以官方持仓起步。买入价官方没有披露，按锚点日收盘价计（假设，见文档）
    series[i][first] = anchors[0].shares;
    lots.push({ date: dates[first], shares: anchors[0].shares, price: etf.ohlc.c[first], kind: 'anchor' });

    for (let t = first + 1; t < n; t++) {
      let h = series[i][t - 1];
      const sig = signals[t];
      if (sig && sig.flags[i] === sig.dir) {
        const change = changes[i][t];
        if (change > 0) lots.push({ date: dates[t], shares: change, price: etf.ohlc.c[t], kind: 'signal' });
        else take(-change);
        h += change;
      }
      const cap = capAt(t);
      if (cap) {
        const limit = cap.ratio * etf.shares[t];
        if (h > limit) {
          // 贴着上限走的时候，上限每天随总份额变动，零头不用都记：
          // 每个（标的, 季度）记第一次压降，之后只记 5 亿份以上的
          const key = `${etf.code}-${cap.quarter}`;
          const notable = !clamped.has(key) || h - limit >= 5;
          if (notable) {
            clamped.add(key);
            adjustments.push({ date: dates[t], code: etf.code, from: h, to: limit, quarter: cap.quarter, reason: cap.reason, inferred: cap.inferred });
          }
          take(h - limit);
          h = limit;
        }
        atCap[i][t] = h >= limit - 1e-6;
      }
      if (h < 0) {
        h = 0;
        lots.length = 0;
      }
      if (h > etf.shares[t]) {
        take(h - etf.shares[t]);
        h = etf.shares[t];
      }
      series[i][t] = h;

      // 新锚点到达：记下推断误差，再把持仓拉回官方值
      const anchor = anchors.find((a) => a.t === t);
      if (anchor) {
        const entry = calibrations.get(anchor.date) ?? { date: anchor.date, label: anchor.label, byCode: {} };
        entry.byCode[etf.code] = { inferred: h, official: anchor.shares, error: anchor.shares - h };
        calibrations.set(anchor.date, entry);
        const diff = anchor.shares - h;
        if (diff > 0) lots.push({ date: dates[t], shares: diff, price: etf.ohlc.c[t], kind: 'calibration' });
        else take(-diff);
        series[i][t] = anchor.shares;
      }
    }

    // 首个锚点之前没有官方值，用同一规则倒推（只用于画图，不参与成本）
    for (let t = first - 1; t >= 0; t--) {
      const sig = signals[t + 1];
      const change = sig && sig.flags[i] === sig.dir ? changes[i][t + 1] : 0;
      series[i][t] = Math.min(Math.max(series[i][t + 1] - change, 0), etf.shares[t]);
    }

    const price = etf.ohlc.c[n - 1];
    const qty = series[i][n - 1] ?? 0;
    const cost = lots.reduce((s, l) => s + l.shares * l.price, 0);
    Object.assign(out, {
      qty,
      price,
      value: qty * price,
      cost,
      avgCost: qty > 0 ? cost / qty : 0,
      pnl: qty * price - cost,
      pctOfFund: etf.shares[n - 1] > 0 ? qty / etf.shares[n - 1] : 0,
      atCap: atCap[i][n - 1],
      atCapSeries: atCap[i], // 逐日是否贴着季报上限
      signals: signals.reduce((acc, sig, t) => {
        if (sig && sig.flags[i] === sig.dir) acc.push({ t, dir: sig.dir, flow: changes[i][t] });
        return acc;
      }, []),
    });
  });

  const has = (t) => series.some((s) => s[t] != null);
  const total = dates.map((_, t) => (has(t) ? series.reduce((a, s) => a + (s[t] ?? 0), 0) : null));
  const value = dates.map((_, t) => (has(t) ? series.reduce((a, s, i) => a + (s[t] ?? 0) * etfs[i].ohlc.c[t], 0) : null));
  const capped = dates.map((_, t) => has(t) && atCap.some((a) => a[t]));

  const last = n - 1;
  const changeOver = (k) => (total[shareLast] != null && total[shareLast - k] != null ? total[shareLast] - total[shareLast - k] : null);
  const anchors = (official?.anchors ?? []).map((a) => ({ date: a.date, label: a.label, publishedAt: a.publishedAt, shares: a.shares, value: a.value }));
  const latestAnchor = anchors.at(-1);
  const signalList = [];
  signals.forEach((sig, t) => {
    if (!sig || !has(t)) return;
    signalList.push({ t, date: dates[t], dir: sig.dir, flow: sig.flow, inferred: total[t] - total[t - 1] });
  });
  const qty = total[shareLast] ?? 0;
  const cost = Object.values(byCode).reduce((s, v) => s + v.cost, 0);
  const valueNow = value[last] ?? 0;
  // 最后一个份额已发布日的阈值检查：几只超阈值、要求几只。没被判为信号日时，页面用它说明原因
  const lastFlags = shareLast >= 1 ? changes.map((d, i) => anomalyDirection(d, shareLast, etfs[i].shares[shareLast - 1], params)) : [];
  const todayCheck = {
    flagged: lastFlags.filter((f) => f !== 0).length,
    up: lastFlags.filter((f) => f === 1).length,
    down: lastFlags.filter((f) => f === -1).length,
    needed: params.minCount,
    total: etfs.length,
  };

  return {
    params,
    start: Object.values(byCode).map((v) => v.start).filter(Boolean).sort()[0] ?? null,
    total,
    value,
    capped,
    byCode,
    qty,
    cost,
    value: valueNow,
    pnl: valueNow - cost,
    pnlPct: cost > 0 ? (valueNow - cost) / cost : 0,
    sinceAnchor: latestAnchor && total[shareLast] != null
      ? { date: latestAnchor.date, label: latestAnchor.label, officialShares: latestAnchor.shares, officialValue: latestAnchor.value, change: total[shareLast] - latestAnchor.shares }
      : null,
    d5: changeOver(5),
    d20: changeOver(20),
    today: signals[shareLast] ? { dir: signals[shareLast].dir, flow: signals[shareLast].flow, inferred: total[shareLast] - total[shareLast - 1] } : null,
    todayCheck,
    lastSignal: signalList.at(-1) ?? null,
    signals: signalList,
    anchors,
    calibrations: [...calibrations.values()].map((c) => ({
      ...c,
      inferred: Object.values(c.byCode).reduce((s, v) => s + v.inferred, 0),
      official: Object.values(c.byCode).reduce((s, v) => s + v.official, 0),
    })).map((c) => ({ ...c, error: c.official - c.inferred })),
    adjustments,
    caps: [...caps.entries()].flatMap(([code, list]) => list.map((c) => ({ code, ...c }))),
  };
}

// ---------- 份额参照 ----------
// 口径 B 的对照线：同样以官方持仓为起点，但把此后的份额变化全部算作国家队的买卖，
// 不做信号日判定，也不套季报约束。它每天都会动，是国家队净买入的上限；
// 和口径 B 的差距，就是“有申购但没被认定为国家队动作”的部分。
function referenceTeam(dates, etfs, official) {
  const n = dates.length;
  const clamp = (h, shares) => Math.min(Math.max(h, 0), shares);
  const byCode = {};
  const series = etfs.map((etf, i) => {
    const anchors = anchorsOf(dates, official, etf.code);
    const out = new Array(n).fill(null);
    byCode[etf.code] = out;
    if (!anchors.length) return out;
    const first = anchors[0].t;
    let h = anchors[0].shares;
    out[first] = h;
    for (let t = first + 1; t < n; t++) {
      h += etf.shares[t] - etf.shares[t - 1];
      const anchor = anchors.find((a) => a.t === t);
      if (anchor) h = anchor.shares;
      h = clamp(h, etf.shares[t]);
      out[t] = h;
    }
    for (let t = first - 1; t >= 0; t--) { // 首个锚点之前倒推，只用于画图
      out[t] = clamp(out[t + 1] - (etf.shares[t + 1] - etf.shares[t]), etf.shares[t]);
    }
    return out;
  });
  const has = (t) => series.some((s) => s[t] != null);
  const total = dates.map((_, t) => (has(t) ? series.reduce((a, s) => a + (s[t] ?? 0), 0) : null));
  return { total, byCode, qty: total.at(-1) ?? 0 };
}

// ---------- 组装数据集 ----------
function buildDataset({ shares, kline, official }) {
  // 时间轴 = 份额齐全、且所有行情序列都有这一天的交易日。
  // 行情某个代码取不到最新一天时会沿用旧缓存，这一天不能进时间轴，否则各序列会错位
  const series = [...ETFS, ...INDEXES].map((s) => kline[s.secid]?.bars ?? {});
  const quoteDates = Object.keys(kline[ETFS[0].secid].bars)
    .filter((d) => d >= DATA_START && series.every((bars) => Array.isArray(bars[d])))
    .sort();
  const complete = quoteDates.filter((d) => isCompleteDay(shares[d]));
  if (complete.length < 25) throw new Error(`数据不足：只有 ${complete.length} 个交易日，稍后再试`);
  // 盘中价格点：行情已经有最新一天，但那天的份额要等收盘后发布。
  // 把它接在时间轴末尾：份额沿用前一日（当日增减为 0），价格用最新一根 K 线，
  // 这样市值、浮盈亏、K 线、指数叠加能跟着盘中价格走，而份额类指标仍以最后一个已发布日为准
  const pendingDate = quoteDates.at(-1) > complete.at(-1) ? quoteDates.at(-1) : null;
  const dates = pendingDate ? [...complete, pendingDate] : complete;
  // 盘中那天的份额记录可能是空壳（同步时交易所还没出数），只要不完整就沿用最后一个已发布日
  const lastPublished = shares[complete.at(-1)];
  const sharesAt = (d) => (isCompleteDay(shares[d]) ? shares[d] : lastPublished);
  const etfs = ETFS.map((e) => {
    const bars = kline[e.secid].bars;
    const col = (k) => dates.map((d) => bars[d][k]);
    return { ...e, shares: dates.map((d) => sharesAt(d)[e.code]), ohlc: { o: col(0), h: col(2), l: col(3), c: col(1) } };
  });
  const indexes = INDEXES.map((ix) => ({ ...ix, close: dates.map((d) => kline[ix.secid].bars[d][1]) }));
  const total = dates.map((_, i) => etfs.reduce((s, e) => s + e.shares[i], 0));
  const delta = total.map((v, i) => (i ? v - total[i - 1] : 0));

  const n = dates.length;
  const last = n - 1; // 价格的时点
  const shareLast = pendingDate ? last - 1 : last; // 份额的时点
  const year = dates[shareLast].slice(0, 4);
  let yBase = shareLast;
  while (yBase > 0 && dates[yBase] >= `${year}-01-01`) yBase--;

  return {
    asOf: dates[shareLast], // 份额截至
    priceDate: dates[last], // 价格截至
    pending: !!pendingDate, // 末尾是否带着盘中价格点
    dates,
    etfs,
    indexes,
    total,
    delta,
    // 交易所数据的事实指标：全部标的的总份额，以最后一个已发布日为准
    stats: {
      today: {
        shares: delta[shareLast],
        pct: delta[shareLast] / total[shareLast - 1],
        amount: etfs.reduce((s, e) => s + (e.shares[shareLast] - e.shares[shareLast - 1]) * e.ohlc.c[shareLast], 0),
      },
      d5: total[shareLast] - total[shareLast - 5],
      d20: total[shareLast] - total[shareLast - 20],
      ytd: total[shareLast] - total[yBase],
      ytdBase: dates[yBase],
      ytdRatio: total[shareLast] / total[yBase],
    },
    // 原帖口径只按原帖的 6 只算，数值才能和原帖截图对比
    legacy: estimateLegacyTeam(dates, etfs.filter((e) => ORIGINAL_SIX.includes(e.code)), BUILD_START),
    inferred: inferTeam(dates, etfs, official, INFERENCE, shareLast),
    reference: referenceTeam(dates, etfs, official),
    official: {
      anchors: (official?.anchors ?? []).map(({ byCode, ...rest }) => rest),
      constraints: official?.constraints ?? [],
    },
  };
}

// 给小程序用的精简版数据集：所有数字保留 4 位小数，体积能小一半以上
function compactDataset(dataset) {
  const walk = (v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  return walk(dataset);
}

module.exports = { isCompleteDay, computeSignals, estimateLegacyTeam, inferTeam, referenceTeam, buildDataset, compactDataset };
