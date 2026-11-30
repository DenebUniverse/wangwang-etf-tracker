// 数据源连通性诊断：从这台机器（或 GitHub Actions 的服务器）连各个数据源，握手要多久、失败是什么错误、
// 交易所当天有没有发布数据。数据迟迟不更新时先跑它，再看同步日志。
//
// 用法：node scripts/diagnose-sources.mjs             本机
//       GitHub → Actions → diagnose → Run workflow     GitHub 的服务器上（.github/workflows/diagnose.yml）

import { createRequire } from 'node:module';
import dns from 'node:dns/promises';
import net from 'node:net';

const require = createRequire(import.meta.url);
const { UA, fetchSseDay, fetchSzseRange, requestText, szseEntryName } = require('../lib/sources.cjs');
const { errText } = require('../lib/sync.cjs');

// 一次 TCP 连接：成功返回耗时，失败返回错误码。opts 原样传给 net.connect
const connect = (host, port, opts = {}) => new Promise((resolve) => {
  const t = Date.now();
  const socket = net.connect({ host, port, ...opts });
  // 整个连接的兜底超时，和 lib/sources.cjs 里的请求超时一致
  socket.setTimeout(10000, () => socket.destroy(Object.assign(new Error('10 秒内没连上'), { code: 'ETIMEDOUT' })));
  socket.once('connect', () => { const ms = Date.now() - t; socket.destroy(); resolve(`${ms}ms`); });
  // 双栈连接全部失败时是 AggregateError，把每个地址各自的错误码列出来
  socket.once('error', (err) => resolve(err.errors ? `${err.code}[${err.errors.map((e) => e.code).join(',')}]` : err.code));
});

const seq = async (n, fn) => { const out = []; for (let i = 0; i < n; i++) out.push(await fn()); return out.join('   '); };

// 同一个目标用三种方式各连 3 次：只用 IPv4；Node 的默认双栈（每个地址只试 250 毫秒）；双栈但放宽到 3 秒
const TARGETS = [
  ['上交所份额', 'query.sse.com.cn', 80],
  ['深交所 · 官网 80', 'www.szse.cn', 80],
  ['深交所 · 官网 443', 'www.szse.cn', 443],
  ['深交所 · 基金站 443', 'fund.szse.cn', 443],
  ['新浪日线', 'quotes.sina.cn', 443],
  ['腾讯实时', 'qt.gtimg.cn', 443],
  ['东方财富日线', 'push2his.eastmoney.com', 443],
];

console.log(`Node ${process.version}，${new Date().toISOString()}。默认双栈连接，每个地址的尝试超时 ${net.getDefaultAutoSelectFamilyAttemptTimeout()} 毫秒`);
for (const [name, host, port] of TARGETS) {
  const addrs = (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address).join(', ');
  console.log(`${name}  ${host}:${port}  地址 ${addrs || '解析失败'}`);
  console.log(`    只用 IPv4:            ${await seq(3, () => connect(host, port, { family: 4 }))}`);
  console.log(`    默认双栈:             ${await seq(3, () => connect(host, port))}`);
  console.log(`    双栈，尝试超时 3 秒:  ${await seq(3, () => connect(host, port, { autoSelectFamilyAttemptTimeout: 3000 }))}`);
}

// 用同步时的真实函数各取一次，看交易所当天有没有数据
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 北京时间的日期
const count = (obj) => { const keys = Object.keys(obj); return keys.length ? `${keys.length} 条：${keys.sort().map((d) => `${d} ${obj[d]}`).join('，')}` : '返回 0 条'; };
const timed = async (name, fn) => {
  const t = Date.now();
  try { console.log(`  ${name}: ${await fn()}（${Date.now() - t}ms）`); } catch (err) { console.log(`  ${name}: 失败 ${errText(err)}（${Date.now() - t}ms）`); }
};
console.log(`\n实际取数（${today}）：`);
await timed(`上交所`, async () => count(await fetchSseDay(today)));
for (const code of ['159915', '159919']) await timed(`深交所 ${code}`, async () => `${count(await fetchSzseRange(code, today, today))}${szseEntryName() ? `，走 ${szseEntryName()}` : ''}`);

// 深交所三个入口各自请求 3 次（同步时从上次走通的入口开始试，失败换下一个；这里不经过重试，看每个入口本身的样子）
const SZSE_ENTRIES = [
  ['https://www.szse.cn', 'https://www.szse.cn/market/fund/volume/etf/index.html'],
  ['http://www.szse.cn', 'https://www.szse.cn/market/fund/volume/etf/index.html'],
  ['https://fund.szse.cn', 'https://fund.szse.cn/marketdata/fundslist/index.html'],
];
const get = async (url, referer) => {
  const t = Date.now();
  try { return `${(await requestText(url, { Referer: referer, 'User-Agent': UA }, 10000)).length} 字节 ${Date.now() - t}ms`; }
  catch (err) { return `失败 ${errText(err)} ${Date.now() - t}ms`; }
};
console.log('\n深交所三个入口各请求 3 次：');
const qs = `SHOWTYPE=JSON&CATALOGID=scsj_fund_jjgm&jjlb=ETF&txtDm=159915&txtStart=${today}&txtEnd=${today}&PAGENO=1`;
for (const [base, referer] of SZSE_ENTRIES) console.log(`  ${base.padEnd(22)} ${await seq(3, () => get(`${base}/api/report/ShowReport/data?${qs}`, referer))}`);
