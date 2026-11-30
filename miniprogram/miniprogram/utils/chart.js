// 画图：从网页版 public/index.html 移植。只依赖 Canvas 2D 接口，
// 小程序的 canvas type="2d" 拿到的 context 和网页是同一套 API。
//
// 用法：
//   const c = chart.createChart(this, '#ovChart', (i) => {...读数回调...});
//   c.set(chart.drawTrend(model));     // 设置绘图函数并画一次
//   WXML 里 <canvas type="2d" bindtouchstart="onTouch" ... data-chart="ov">
//   页面的事件处理函数里调用 c.touchStart(e.touches[0]) / c.touchMove / c.touchEnd

const C = {
  up: '#F23645', down: '#089981', sub: '#868C96', grid: '#EEF0F3', grid2: '#F5F6F8',
  est: '#7B5CFF', tot: '#2B303B', idx: '#E8A200', off: '#2A6EF5', warn: '#D9820B', ref: '#59616E',
};
const FONT = '11px sans-serif';

function niceTicks(min, max, count = 4) {
  if (!(max > min)) max = min + (Math.abs(min) || 1) * 0.01;
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = lo; v <= max + step * 1e-6; v += step) ticks.push(+v.toFixed(10));
  if (ticks[ticks.length - 1] - max < step * 0.12) ticks.push(+(ticks[ticks.length - 1] + step).toFixed(10)); // 别让线贴着上边
  return { lo, hi: ticks[ticks.length - 1], ticks };
}
const fmtTick = (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : Math.abs(v) >= 10 ? String(+v.toFixed(1)) : String(+v.toFixed(2)));
const fmt1 = (v) => (v == null ? '' : (Math.round(v * 10) / 10).toLocaleString('en-US'));

// x 轴刻度：按区间选，画的时候再按像素间距抽稀
function xTicks(range, dates) {
  const out = [];
  dates.forEach((d, i) => {
    const newMonth = i === 0 || d.slice(0, 7) !== dates[i - 1].slice(0, 7);
    const take = range === '5d' ? true
      : range === '1m' ? new Date(d + 'T00:00:00Z').getUTCDay() === 1 || i === dates.length - 1
        : range === 'all' ? (newMonth && Number(d.slice(5, 7)) % 3 === 1)
          : newMonth;
    if (take) out.push(i);
  });
  return out;
}
const xLabel = (date, range) => (range === '1y' || range === 'all' ? date.slice(0, 7) : date.slice(5));

// 把一段序列按样式分段画（回推 / 贴上限 / 正常 各一种样式）
function strokeRuns(ctx, X, Y, vals, styleAt, styles) {
  let run = [];
  let key = null;
  const flush = () => {
    if (run.length < 2) {
      run = [];
      return;
    }
    const s = styles[key];
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.setLineDash(s.dash || []);
    ctx.beginPath();
    run.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.stroke();
    run = [];
  };
  vals.forEach((v, i) => {
    if (v == null) {
      flush();
      key = null;
      return;
    }
    const k = styleAt(i);
    if (k !== key) {
      flush();
      if (key !== null && i > 0 && vals[i - 1] != null) run.push([X(i - 1), Y(vals[i - 1])]);
      key = k;
    }
    run.push([X(i), Y(v)]);
  });
  flush();
  ctx.setLineDash([]);
}

function tagBox(ctx, x, y, text, bg, align) {
  ctx.font = FONT;
  const w = ctx.measureText(text).width + 10;
  const left = align === 'left' ? x : x - w;
  ctx.fillStyle = bg;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(left, y - 8, w, 16, 3);
  else ctx.rect(left, y - 8, w, 16);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = align === 'left' ? 'left' : 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, align === 'left' ? x + 5 : x - 5, y + 0.5);
}
function diamond(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fill();
}
function triangle(ctx, x, y, r, dir, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (dir > 0) {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x - r, y);
  } else {
    ctx.moveTo(x, y + r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x - r, y);
  }
  ctx.closePath();
  ctx.fill();
}

// 通用坐标区：网格、左右刻度、x 轴日期。mainBottom 之下如果还有子图（日增减柱），横网格线只画到那里
function drawFrame({ ctx, w, h, n, padL, padR, lt, Y, rt, Y2, range, dates, mainBottom }) {
  const padT = 10;
  const padB = 20;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const X = (i) => padL + (n > 1 ? (i / (n - 1)) * pw : pw / 2);
  const bottom = mainBottom == null ? padT + ph : mainBottom;
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = C.grid;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  for (const t of lt.ticks) {
    const y = Y(t);
    if (y > bottom + 1 || y < padT - 1) continue;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + pw, y);
    ctx.stroke();
    ctx.fillStyle = C.sub;
    ctx.textAlign = 'right';
    ctx.fillText(fmtTick(t), padL - 6, y);
  }
  if (rt) for (const t of rt.ticks) {
    const y = Y2(t);
    if (y > bottom + 1 || y < padT - 1) continue;
    ctx.fillStyle = C.sub;
    ctx.textAlign = 'left';
    ctx.fillText(fmtTick(t), padL + pw + 6, y);
  }
  ctx.setLineDash([]);
  ctx.textBaseline = 'alphabetic';
  let lastX = -99;
  for (const i of xTicks(range, dates)) {
    const x = X(i);
    if (x - lastX < 42 && i !== dates.length - 1) continue;
    lastX = x;
    ctx.strokeStyle = C.grid2;
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + ph);
    ctx.stroke();
    ctx.fillStyle = C.sub;
    ctx.textAlign = 'center';
    ctx.fillText(xLabel(dates[i], range), x, h - 5);
  }
  return { X, padT, padB, pw, ph };
}

// 折线图：左轴亿份（总份额 + 份额参照 + 国家队估算），右轴指数，底部日增减柱
// m = { range, dates, total[], est[], ref[], capped[]|null, delta[], start, index|null, anchors[], signals[] }
function drawTrend(m) {
  return ({ ctx, w, h, hover }) => {
    const padL = 50;
    const padR = m.index ? 58 : 14;
    const n = m.dates.length;
    const barH = m.delta.length ? Math.round((h - 30) * 0.24) : 0;
    const gap = barH ? 10 : 0; // 底部留给日增减柱
    const mainH = h - 30 - barH - gap;
    const mainBottom = 10 + mainH;
    const left = [...m.total, ...m.est, ...m.ref].filter(Number.isFinite);
    const lt = niceTicks(Math.min(...left), Math.max(...left));
    const Y = (v) => 10 + mainH - ((v - lt.lo) / (lt.hi - lt.lo)) * mainH;
    const rt = m.index ? niceTicks(Math.min(...m.index.values), Math.max(...m.index.values)) : null;
    const Y2 = (v) => 10 + mainH - ((v - rt.lo) / (rt.hi - rt.lo)) * mainH;
    const { X, padT, pw } = drawFrame({ ctx, w, h, n, padL, padR, lt, Y, rt, Y2, range: m.range, dates: m.dates, mainBottom });

    // 总份额：浅色面积
    if (m.total.length) {
      const g = ctx.createLinearGradient(0, padT, 0, mainBottom);
      g.addColorStop(0, 'rgba(43,48,59,.20)');
      g.addColorStop(1, 'rgba(43,48,59,.02)');
      ctx.beginPath();
      m.total.forEach((v, i) => (i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v))));
      ctx.lineTo(X(n - 1), mainBottom);
      ctx.lineTo(X(0), mainBottom);
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();
      strokeRuns(ctx, X, Y, m.total, () => 'n', { n: { color: 'rgba(43,48,59,.45)', width: 1.3 } });
    }
    if (m.index) strokeRuns(ctx, X, Y2, m.index.values, () => 'n', { n: { color: C.idx, width: 1.5, dash: [5, 3] } });
    // 份额参照：灰色虚线
    if (m.ref.length) {
      strokeRuns(ctx, X, Y, m.ref, (i) => (i < m.start ? 'back' : 'main'), {
        main: { color: C.ref, width: 1.4, dash: [6, 4] },
        back: { color: C.ref, width: 1, dash: [2, 4] },
      });
    }
    // 国家队估算：实线 = 锚点之后的推断；点线 = 首个锚点之前的回推；半透明 = 贴着季报上限
    strokeRuns(ctx, X, Y, m.est, (i) => (i < m.start ? 'back' : m.capped && m.capped[i] ? 'cap' : 'main'), {
      main: { color: C.est, width: 2.2 },
      back: { color: C.est, width: 1.4, dash: [2, 3] },
      cap: { color: 'rgba(123,92,255,.45)', width: 2.2 },
    });
    if (n <= 8) { // 点少时把每个点的数值直接标出来
      ctx.font = FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      m.est.forEach((v, i) => {
        if (v != null) {
          ctx.fillStyle = C.est;
          ctx.fillText(fmt1(v), X(i), Y(v) - 7);
        }
      });
      if (m.ref.length) m.ref.forEach((v, i) => {
        if (v != null) {
          ctx.fillStyle = C.ref;
          ctx.fillText(fmt1(v), X(i), Y(v) + 13);
        }
      });
      else if (m.total.length) m.total.forEach((v, i) => {
        if (v != null) {
          ctx.fillStyle = C.sub;
          ctx.fillText(fmt1(v), X(i), Math.min(Y(v) + 13, mainBottom - 2));
        }
      });
    }
    // 官方锚点：蓝色菱形
    ctx.font = FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (const a of m.anchors) {
      const x = X(a.i);
      const y = Y(a.shares);
      diamond(ctx, x, y, 5, C.off);
      ctx.fillStyle = C.off;
      ctx.fillText(a.label.replace('年', ''), x, y - 11);
    }
    const signalDays = {};
    for (const s of m.signals) signalDays[s.i] = true;
    // 日增减柱：净申购红、净赎回绿；信号日用实色。没有柱子时退回底部小三角
    if (m.delta.length) {
      const y0 = mainBottom + gap + barH / 2;
      const half = barH / 2 - 1;
      const maxAbs = Math.max(...m.delta.map(Math.abs), 1e-9);
      const bw = Math.max(1, (pw / Math.max(n, 1)) * 0.6);
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y0);
      ctx.lineTo(padL + pw, y0);
      ctx.stroke();
      ctx.fillStyle = C.sub;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('+' + Math.round(maxAbs), padL + pw + 4, y0 - half / 2);
      ctx.fillText('−' + Math.round(maxAbs), padL + pw + 4, y0 + half / 2);
      m.delta.forEach((v, i) => {
        if (!v) return;
        const bh = Math.max(1, (Math.abs(v) / maxAbs) * half);
        const solid = signalDays[i];
        ctx.fillStyle = v > 0 ? (solid ? C.up : 'rgba(242,54,69,.35)') : (solid ? C.down : 'rgba(8,153,129,.35)');
        ctx.fillRect(X(i) - bw / 2, v > 0 ? y0 - bh : y0, bw, bh);
      });
      ctx.textBaseline = 'alphabetic';
    } else {
      for (const s of m.signals) triangle(ctx, X(s.i), mainBottom - 5, 4, s.dir, s.dir > 0 ? C.up : C.down);
    }
    // 最新值标签
    const li = n - 1;
    if (m.total.length) tagBox(ctx, padL - 4, Y(m.total[li]), fmt1(m.total[li]), 'rgba(43,48,59,.9)');
    if (m.ref.length && m.ref[li] != null) tagBox(ctx, padL - 4, Y(m.ref[li]), fmt1(m.ref[li]), C.ref);
    if (m.est[li] != null) tagBox(ctx, padL - 4, Y(m.est[li]), fmt1(m.est[li]), C.est);
    if (m.index) tagBox(ctx, padL + pw + 4, Y2(m.index.values[li]), m.index.values[li].toFixed(2), C.idx, 'left');
    // 十字线
    if (hover >= 0) {
      const x = X(hover);
      ctx.strokeStyle = '#C9CDD4';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, mainBottom);
      ctx.stroke();
      const dot = (y, color) => {
        ctx.beginPath();
        ctx.arc(x, y, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      };
      if (m.total.length) dot(Y(m.total[hover]), C.tot);
      if (m.ref[hover] != null) dot(Y(m.ref[hover]), C.ref);
      if (m.est[hover] != null) dot(Y(m.est[hover]), C.est);
      if (m.index) dot(Y2(m.index.values[hover]), C.idx);
      const text = m.dates[hover];
      ctx.font = FONT;
      const tw = ctx.measureText(text).width + 12;
      const bx = Math.max(2, Math.min(w - tw - 2, x - tw / 2));
      ctx.fillStyle = 'rgba(23,26,33,.9)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, h - 17, tw, 15, 3);
      else ctx.rect(bx, h - 17, tw, 15);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + tw / 2, h - 9.5);
      if (m.est[hover] != null) tagBox(ctx, padL - 4, Y(m.est[hover]), fmt1(m.est[hover]), C.est);
      if (m.index) tagBox(ctx, padL + pw + 4, Y2(m.index.values[hover]), m.index.values[hover].toFixed(2), C.idx, 'left');
    }
    return { w, h, padL, padR, pw, n };
  };
}

// K 线图：蜡烛 + 均线 + 成本线
// m = { range, dates, o[], h[], l[], c[], ma:{ma5,ma10,ma20}, cost, anchors[] }
function drawCandles(m) {
  return ({ ctx, w, h, hover }) => {
    const padL = 50;
    const padR = 58;
    const n = m.dates.length;
    const vals = [...m.l, ...m.h, m.cost].filter(Number.isFinite);
    const t = niceTicks(Math.min(...vals), Math.max(...vals), 5);
    const Y = (v) => 10 + (h - 30) - ((v - t.lo) / (t.hi - t.lo)) * (h - 30);
    const { X, padT, pw, ph } = drawFrame({ ctx, w, h, n, padL, padR, lt: t, Y, rt: null, Y2: null, range: m.range, dates: m.dates });
    const bw = Math.max(1, (pw / Math.max(n, 1)) * 0.7);
    m.dates.forEach((_, i) => {
      const x = X(i);
      const up = m.c[i] >= m.o[i];
      const color = up ? C.up : C.down;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, Y(m.h[i]));
      ctx.lineTo(x, Y(m.l[i]));
      ctx.stroke();
      const yo = Y(m.o[i]);
      const yc = Y(m.c[i]);
      ctx.fillStyle = color;
      ctx.fillRect(x - bw / 2, Math.min(yo, yc), bw, Math.max(1, Math.abs(yc - yo)));
    });
    [['ma5', '#2A6EF5'], ['ma10', '#E8A200'], ['ma20', '#B24BF3']].forEach(([key, color]) => {
      strokeRuns(ctx, X, Y, m.ma[key], () => 'n', { n: { color, width: 1.2 } });
    });
    if (Number.isFinite(m.cost)) { // 成本线
      const y = Y(m.cost);
      ctx.strokeStyle = C.warn;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.setLineDash([]);
      tagBox(ctx, padL + pw + 4, y, m.cost.toFixed(3), C.warn, 'left');
    }
    ctx.font = FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (const a of m.anchors) { // 官方锚点：当日最低价下方
      const x = X(a.i);
      const y = Y(m.l[a.i]) + 11;
      diamond(ctx, x, y, 4, C.off);
      ctx.fillStyle = C.off;
      ctx.fillText(a.label.replace('年', ''), x, y + 14);
    }
    const li = n - 1;
    tagBox(ctx, padL - 4, Y(m.c[li]), m.c[li].toFixed(3), m.c[li] >= m.o[li] ? C.up : C.down);
    if (hover >= 0) {
      const x = X(hover);
      ctx.strokeStyle = '#C9CDD4';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      tagBox(ctx, padL - 4, Y(m.c[hover]), m.c[hover].toFixed(3), m.c[hover] >= m.o[hover] ? C.up : C.down);
      const text = m.dates[hover];
      const tw = ctx.measureText(text).width + 12;
      const bx = Math.max(2, Math.min(w - tw - 2, x - tw / 2));
      ctx.fillStyle = 'rgba(23,26,33,.9)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, h - 17, tw, 15, 3);
      else ctx.rect(bx, h - 17, tw, 15);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + tw / 2, h - 9.5);
    }
    return { w, h, padL, padR, pw, n };
  };
}

const sma = (values, n) => values.map((_, i) => (i + 1 < n ? null : values.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n));

// 绑定到页面某个 <canvas type="2d">：
//   page     页面实例（选择器要限定在页面内）
//   selector 例如 '#ovChart'
//   onHover  悬停下标变化时的回调，-1 表示回到最新值
function createChart(page, selector, onHover) {
  let drawFn = null;
  let geometry = null;
  let hover = -1;
  let rect = null;
  let rendering = null;

  function query() {
    return new Promise((resolve) => {
      wx.createSelectorQuery()
        .in(page)
        .select(selector)
        .fields({ node: true, size: true, rect: true })
        .exec((res) => resolve(res && res[0]));
    });
  }

  function render() {
    if (!drawFn) return Promise.resolve();
    // 上一次还没画完就先等它，避免并发改画布尺寸
    rendering = (rendering || Promise.resolve()).then(async () => {
      const info = await query();
      if (!info || !info.node || info.width < 20 || info.height < 20) return;
      rect = info;
      const dpr = wx.getSystemInfoSync().pixelRatio || 1;
      const canvas = info.node;
      canvas.width = Math.round(info.width * dpr);
      canvas.height = Math.round(info.height * dpr);
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.font = FONT;
      try {
        geometry = drawFn({ ctx, w: info.width, h: info.height, hover });
      } catch (err) {
        console.error('[chart] 绘制失败:', err);
      }
    });
    return rendering;
  }

  function locate(touch) {
    const g = geometry;
    if (!g || !rect || !touch) return -1;
    const x = touch.clientX - rect.left;
    if (x < g.padL - 10 || x > g.w - g.padR + 10) return -1;
    return Math.max(0, Math.min(g.n - 1, Math.round(((x - g.padL) / g.pw) * (g.n - 1))));
  }
  function setHover(i) {
    if (i === hover) return;
    hover = i;
    render();
    if (onHover) onHover(i);
  }

  return {
    set(fn) {
      drawFn = fn;
      hover = -1;
      return render().then(() => onHover && onHover(-1));
    },
    render,
    touchStart(t) { setHover(locate(t)); },
    touchMove(t) { setHover(locate(t)); },
    touchEnd() { setHover(-1); },
  };
}

// 迷你走势线（列表里的小图）
function sparkline(canvas, ctx, w, h, values) {
  const mn = Math.min(...values);
  const mx = Math.max(...values);
  const up = values[values.length - 1] >= values[0];
  ctx.strokeStyle = up ? C.up : C.down;
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = (i / (values.length - 1)) * (w - 2) + 1;
    const y = h - 3 - ((v - mn) / (mx - mn || 1)) * (h - 6);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  });
  ctx.stroke();
}

module.exports = { C, drawTrend, drawCandles, createChart, sparkline, sma };
