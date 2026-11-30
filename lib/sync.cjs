// 同步流程：行情（兼交易日历）→ 沪市份额 → 深市份额。
// 缓存通过 store 读写，调用方自己实现 store（本机服务和发布脚本用的都是 data/ 目录下的文件）：
//   store.readJSON(name)            -> Promise<对象 | undefined>
//   store.writeJSON(name, obj)      -> Promise
// 接口细节见 docs/02-本地实现.md 第 5、6 节。

const { DATA_START, ETFS, INDEXES } = require('./config.cjs');
const { fetchKline, fetchRealtimeBars, fetchSseDay, fetchSzseRange, szseEntryName, splitWindows } = require('./sources.cjs');

const KLINE_BUDGET_MS = 30000;

// 日志里的错误信息：错误码 + 说明。有的错误 message 是空的，只靠 message 什么都看不到；
// 双栈连接全部失败时是 AggregateError，要把每个地址各自的错误码列出来
const errText = (err) => [
  err && err.code,
  err && err.message,
  Array.isArray(err && err.errors) ? err.errors.map((e) => `${e.code}@${e.address}`).join(',') : '',
  (!err || !err.message) && err ? String(err) : '',
].filter(Boolean).join(' ') || 'unknown';

const shiftDays = (dateStr, n) => new Date(new Date(`${dateStr}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);

async function pool(items, size, worker) {
  let i = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (i < items.length) {
        const item = items[i++];
        await worker(item);
      }
    }),
  );
}

// 返回本次同步的报告；单个请求失败不中断，缺失的日期留到下次再补
async function syncData(store, onProgress = () => {}) {
  const report = { kline: 0, realtime: 0, sseDays: 0, szseDays: 0, failed: [] };
  const progress = (phase, done, total) => onProgress({ phase, done, total });

  // 行情每次都重取（只有 16 个请求）：新增的交易日靠它进来。某个代码两个来源都失败时保留旧缓存
  progress('kline', 0, 0);
  const kline = (await store.readJSON('kline')) ?? {};
  // 行情阶段有时间预算，避免行情源“连上但不回应”时整次同步被拖长。超预算的代码不再请求，沿用缓存里的旧值
  const klineDeadline = Date.now() + KLINE_BUDGET_MS;
  await pool([...ETFS, ...INDEXES], 8, async (s) => {
    if (Date.now() > klineDeadline) {
      console.error(`[kline] ${s.secid} 超出时间预算，沿用旧缓存`);
      report.failed.push(`kline ${s.secid} (budget)`);
      return;
    }
    try {
      kline[s.secid] = { bars: await fetchKline(s.secid, shiftDays(DATA_START, -10)) };
    } catch (err) {
      console.error(`[kline] ${s.secid} 两个来源都失败: ${errText(err)}`);
      report.failed.push(`kline ${s.secid}`);
    }
  });
  const missing = [...ETFS, ...INDEXES].find((s) => !kline[s.secid]?.bars);
  if (missing) throw new Error(`行情不可用且无缓存: ${missing}`);

  // 用实时行情补上当天的盘中 K 线：日线里还没有这一天才补，已有的（收盘后的最终值）不覆盖
  try {
    const realtime = await fetchRealtimeBars([...ETFS, ...INDEXES].map((s) => s.secid));
    for (const s of [...ETFS, ...INDEXES]) {
      const bars = kline[s.secid].bars;
      const quote = realtime[s.secid];
      const lastDate = Object.keys(bars).sort().at(-1);
      if (quote && quote.date > lastDate) {
        bars[quote.date] = quote.bar;
        report.realtime++;
      }
    }
  } catch (err) {
    console.error(`[realtime] 实时行情失败，盘中价格点可能缺失: ${errText(err)}`);
    report.failed.push('realtime');
  }
  await store.writeJSON('kline', kline);
  report.kline = ETFS.length + INDEXES.length;

  const calendar = Object.keys(kline[ETFS[0].secid].bars)
    .filter((d) => d >= DATA_START)
    .sort();
  const shares = (await store.readJSON('shares')) ?? {};

  // 沪市标的按日补。当日份额要等交易所收盘后发布，没出来的日子会一直是“缺失”，下次同步再补
  const missingSse = calendar.filter((d) => ETFS.some((e) => e.exch === 'SSE' && !Number.isFinite(shares[d]?.[e.code])));
  progress('shares', 0, missingSse.length);
  let sseDone = 0;
  await pool(missingSse, 6, async (d) => {
    try {
      shares[d] = { ...shares[d], ...(await fetchSseDay(d)) };
    } catch (err) {
      console.error(`[sse] ${d} 失败: ${errText(err)}`);
      report.failed.push(`sse ${d}`);
    }
    progress('shares', ++sseDone, missingSse.length);
  });
  report.sseDays = missingSse.length;
  report.sseGot = missingSse.filter((d) => ETFS.every((e) => e.exch !== 'SSE' || Number.isFinite(shares[d]?.[e.code]))).length;
  await store.writeJSON('shares', shares);

  // 深市标的按区间补，每只基金单独查
  const szseJobs = ETFS.filter((e) => e.exch === 'SZSE')
    .map((e) => ({ code: e.code, missing: calendar.filter((d) => !Number.isFinite(shares[d]?.[e.code])) }))
    .filter((job) => job.missing.length);
  const szseTotal = szseJobs.reduce((s, job) => s + job.missing.length, 0);
  progress('szse', 0, szseTotal);
  let szseDone = 0;
  for (const { code, missing: dates } of szseJobs) {
    for (const [start, end] of splitWindows(dates[0], dates.at(-1))) {
      try {
        const got = await fetchSzseRange(code, start, end);
        for (const d of dates) {
          if (Number.isFinite(got[d])) {
            shares[d] = { ...shares[d], [code]: got[d] };
            progress('szse', ++szseDone, szseTotal);
          }
        }
      } catch (err) {
        console.error(`[szse] ${code} ${start}~${end} 失败: ${errText(err)}`);
        report.failed.push(`szse ${code} ${start}~${end}`);
      }
    }
  }
  report.szseDays = szseTotal;
  report.szseGot = szseDone;
  report.szseEntry = szseJobs.length ? szseEntryName() : ''; // 走通的入口；全失败时是空字符串
  if (szseJobs.length) await store.writeJSON('shares', shares);
  return report;
}

module.exports = { pool, shiftDays, syncData, errText };
