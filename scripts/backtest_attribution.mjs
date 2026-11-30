// 回测：什么样的日频规则能识别出“国家队”的动作？
//
// 把基金定期报告披露的汇金系持仓变动当作答案，比较两种归因口径：
//   口径 A（原帖口径）  区间内 6 只 ETF 份额变化全部算国家队
//   口径 B（锚定推断）  只把“信号日”的份额变化算国家队。信号日的判定在 lib/model.mjs 的
//                      computeSignals() 里，和网页用的是同一份代码：
//                      某只 ETF 当日份额增减超过“过去 20 日中位数 ± k×MAD”（且不低于前一日份额的 0.5%），
//                      并且当天同向异动的 ETF 不少于 minCount 只
//
// 用法：node scripts/backtest_attribution.mjs
// 依赖：data/shares.json、data/kline.json（由 server.mjs 同步生成，先跑一次 server）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import model from '../lib/model.cjs';

const { computeSignals } = model;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CODES = ['510050', '510300', '510310', '510330', '159919', '510500', '512100', '159915', '588080'];
const SECIDS = ['1.510050', '1.510300', '1.510310', '1.510330', '0.159919', '1.510500', '1.512100', '0.159915', '1.588080'];
// [起始日, 结束日, 官方披露的汇金系份额变动（亿份）；null = 该区间尚无具名披露]
// 官方数字来自 official/holdings/ 里的年报和中报（2024 年报 → 2025 中报 → 2025 年报）
const PERIODS = [
  ['2025-01-01', '2025-06-30', 586.5],
  ['2025-07-01', '2025-12-31', 0.0],
  ['2026-01-01', '2026-06-30', null],
  ['2026-07-01', '2026-11-27', null],
];
const GRID = [2, 3, 4].flatMap((k) => [3, 4, 5].map((minCount) => [k, minCount]));

const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', file), 'utf8'));
const kline = read('kline.json');
const shares = read('shares.json');

const dates = Object.keys(kline[SECIDS[0]].bars)
  .filter((d) => shares[d] && CODES.every((c) => Number.isFinite(shares[d][c])))
  .sort();
const etfs = CODES.map((code) => ({ code, shares: dates.map((d) => shares[d][code]) }));
const changes = etfs.map((e) => e.shares.map((v, i) => (i ? v - e.shares[i - 1] : 0)));

// 返回 { naive: 口径 A 的区间变动, team: 口径 B 的区间变动, days: 信号日 }
function run(from, to, k, minCount) {
  const { signals } = computeSignals(dates, etfs, { window: 20, k, minCount, relFloor: 0.005 });
  let naive = 0;
  let team = 0;
  const days = [];
  for (let t = 1; t < dates.length; t++) {
    if (dates[t] < from || dates[t] > to) continue;
    naive += changes.reduce((a, c) => a + c[t], 0);
    if (!signals[t]) continue;
    team += signals[t].flow;
    days.push(`${dates[t].slice(5)}:${signals[t].flow > 0 ? '+' : ''}${signals[t].flow.toFixed(0)}`);
  }
  return { naive, team, days };
}

const fmt = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`;
console.log('各区间汇金系份额变动（亿份）：官方 = 定期报告披露；A = 全份额归因；B = 同步异动规则');
console.log('| 规则 | ' + PERIODS.map(([a, b, off]) => `${a.slice(2, 7)}~${b.slice(5, 7)}（官方 ${off === null ? '未知' : fmt(off)}）`).join(' | ') + ' |');
console.log('|---|' + PERIODS.map(() => '---').join('|') + '|');
for (const [k, minCount] of GRID) {
  const cells = PERIODS.map(([a, b]) => {
    const r = run(a, b, k, minCount);
    return `B ${fmt(r.team)} / A ${fmt(r.naive)}（${r.days.length} 天）`;
  });
  console.log(`| k=${k}，同步≥${minCount} 只 | ${cells.join(' | ')} |`);
}
console.log('\n默认规则（k=3，同步≥4 只）判为国家队的日子：');
for (const [a, b] of PERIODS) {
  console.log(`  ${a}~${b}: ${run(a, b, 3, 4).days.join(' ')}`);
}
