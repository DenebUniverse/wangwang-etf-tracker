// 数据来源：交易所的 ETF 份额、行情日线。本机服务（server.mjs）和发布脚本（scripts/publish.mjs）共用。
// 接口细节和踩过的坑见 docs/02-本地实现.md 第 6 节。

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { ETFS } = require('./config.cjs');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 用 Node 自带的 http/https 取文本，而不是全局 fetch：
// 有的环境没有全局 fetch，而且有的接口按请求指纹拦截（腾讯行情对 Node 的 fetch 一律 501）。
function requestText(url, headers, timeoutMs = 20000, redirects = 3, family = 0) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    // 双栈连接（IPv6、IPv4 轮着试）默认每个地址只等 250 毫秒，而 GitHub 的服务器到国内接口握一次手就要 200~260 毫秒，
    // 正好卡在门槛上，于是随机失败（2026-11-30 实测：上交所、深交所、东方财富都中过；放宽到 3 秒后 3 次全通）。
    // 统一放宽，整体仍然受 timeoutMs 约束
    const req = mod.get(url, { headers, family, autoSelectFamilyAttemptTimeout: 3000 }, (res) => {
      const { statusCode, headers: h } = res;
      if (statusCode >= 300 && statusCode < 400 && h.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error('重定向次数过多'));
        return resolve(requestText(new URL(h.location, url).toString(), headers, timeoutMs, redirects - 1, family));
      }
      if (statusCode !== 200) {
        // 被拦截或限流时把状态码和正文开头带出来，否则日志里只有一个看不出原因的失败
        const chunks = [];
        res.on('data', (c) => { if (chunks.reduce((n, b) => n + b.length, 0) < 300) chunks.push(c); });
        res.on('end', () => {
          const snippet = Buffer.concat(chunks).toString('utf8').replace(/\s+/g, ' ').slice(0, 160);
          reject(Object.assign(new Error(`HTTP ${statusCode}${h['content-type'] ? ` ${h['content-type']}` : ''}${snippet ? `: ${snippet}` : ''}`), { code: `HTTP_${statusCode}` }));
        });
        res.on('error', reject);
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        if (h['content-encoding'] === 'gzip') buf = zlib.gunzipSync(buf);
        resolve(buf.toString('utf8'));
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
  });
}

// 带重试的请求；parse 用来把正文转成需要的形式，解析失败同样重试。
// 重试次数和超时要按数据源定：“连上但不回应”的请求如果等满超时再重试三次，会拖垮整次同步
async function request(url, headers, parse, { tries = 3, timeout = 20000, family = 0 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const text = await requestText(url, headers, timeout, 3, family);
      try {
        return parse(text);
      } catch (err) {
        throw Object.assign(new Error(`解析失败: ${err.message} | ${text.slice(0, 160).replace(/\s+/g, ' ')}`), { code: 'PARSE' });
      }
    } catch (err) {
      lastErr = err;
      await sleep(600 * (i + 1));
    }
  }
  throw lastErr;
}
const getJSON = (url, headers, opts) => request(url, headers, JSON.parse, opts);
const EXCHANGE = { tries: 3, timeout: 10000 }; // 交易所份额接口
const QUOTE = { tries: 1, timeout: 8000 };    // 行情：失败就换下一个来源，不在一个来源上耗时间

// ---------- 1. 上交所：某一日全部沪市 ETF 的份额 ----------
// 返回 { 代码: 亿份 }。只能按日取，SEC_CODE 参数不过滤；历史可回溯到 2015 年以前
async function fetchSseDay(date) {
  const qs = new URLSearchParams({
    isPagination: 'false',
    sqlId: 'COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L',
    STAT_DATE: date,
    SEC_CODE: '',
    FUND_TYPE: '',
  });
  const json = await getJSON(`http://query.sse.com.cn/commonQuery.do?${qs}`, {
    Referer: 'http://www.sse.com.cn/',
    'User-Agent': UA,
  }, EXCHANGE);
  const out = {};
  for (const row of json.result ?? []) {
    if (ETFS.some((e) => e.code === row.SEC_CODE) && row.TOT_VOL) {
      out[row.SEC_CODE] = Number(row.TOT_VOL) / 1e4; // 万份 -> 亿份
    }
  }
  return out;
}

// ---------- 2. 深交所：单只基金一段时间的份额 ----------
// 返回 { 日期: 亿份 }。区间上限 6 个月，每页 20 条，翻页参数必须是大写 PAGENO（tab1Pageno 不生效）。
//
// 同一个接口有三个入口，哪个能通取决于在哪儿跑（2026-11-30 实测）：
//   https://www.szse.cn   国内正常；GitHub 上也能通，偶尔被重置
//   http://www.szse.cn    GitHub 上能通；国内这个域名的 80 端口拒绝连接
//   https://fund.szse.cn  两边都能通，偶尔超时或被重置
// 早先以为 GitHub 上“443 端口不通、80 端口稳定”，其实是上面说的 250 毫秒握手超时，和端口无关。
// 从上次走通的入口开始，三个入口轮两轮；失败大多是“连上后被重置”，来得很快，多试几次比换入口管用。
const SZSE_ENTRIES = [
  { base: 'https://www.szse.cn/api/report/ShowReport/data', referer: 'https://www.szse.cn/market/fund/volume/etf/index.html' },
  { base: 'http://www.szse.cn/api/report/ShowReport/data', referer: 'https://www.szse.cn/market/fund/volume/etf/index.html' },
  { base: 'https://fund.szse.cn/api/report/ShowReport/data', referer: 'https://fund.szse.cn/marketdata/fundslist/index.html' },
];
let szseEntry = 0; // 本次进程里上次成功的入口，避免每次都从头试
let szseUsed = false; // 本次进程里有没有走通过（全失败时不知道哪个入口可用）
// 上次走通的是哪个入口，写进同步日志：深交所的入口时通时不通，出问题时先看这一行
const szseEntryName = () => (szseUsed ? new URL(SZSE_ENTRIES[szseEntry].base).origin : '');

async function fetchSzsePage(code, start, end, pageno) {
  const qs = new URLSearchParams({
    SHOWTYPE: 'JSON',
    CATALOGID: 'scsj_fund_jjgm',
    jjlb: 'ETF',
    txtDm: code,
    txtStart: start,
    txtEnd: end,
    PAGENO: String(pageno),
    random: String(Math.random()),
  });
  let lastErr;
  for (let round = 0; round < 2; round++) {
    for (let k = 0; k < SZSE_ENTRIES.length; k++) {
      const entry = SZSE_ENTRIES[(szseEntry + k) % SZSE_ENTRIES.length];
      try {
        // 每个入口每次只试 1 次（失败后 request() 会停 600 毫秒再换下一个）：连不上的入口要等满超时，试多了整次同步会被拖慢
        const json = await request(`${entry.base}?${qs}`, { Referer: entry.referer, 'User-Agent': UA }, JSON.parse, { tries: 1, timeout: 10000 });
        szseEntry = (szseEntry + k) % SZSE_ENTRIES.length;
        szseUsed = true;
        return json[0] ?? {};
      } catch (err) {
        lastErr = err;
      }
    }
  }
  throw lastErr;
}

async function fetchSzseRange(code, start, end) {
  const out = {};
  for (let pageno = 1; ; pageno++) {
    const { metadata, data } = await fetchSzsePage(code, start, end, pageno);
    for (const row of data ?? []) {
      out[row.size_date] = Number(String(row.current_size).replace(/,/g, '')) / 1e4;
    }
    if (pageno >= (metadata?.pagecount ?? 1)) break;
  }
  return out;
}

// 把 [start, end] 切成不超过 5 个月的小段（接口上限 6 个月）
function splitWindows(start, end) {
  const windows = [];
  let s = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (s <= last) {
    const e = new Date(s);
    e.setUTCMonth(e.getUTCMonth() + 5);
    const eStr = e > last ? end : e.toISOString().slice(0, 10);
    windows.push([s.toISOString().slice(0, 10), eStr]);
    s = new Date(e);
    s.setUTCDate(s.getUTCDate() - 7); // 重叠一周，避免边界漏数
  }
  return windows;
}

// ---------- 3. 行情：开、收、高、低（不复权），同时充当交易日历 ----------
// 两条线路：新浪 → 东方财富。都不通时由调用方保留旧缓存。
// 新浪优先：实测东方财富对数据中心和本机的请求都超时，放第一位会让每个代码白等一次超时。
// 试过腾讯的日线接口，它对 Node 的请求一律返回 501 反爬页面，没有采用。
const quoteSymbol = (secid) => {
  const [market, code] = secid.split('.');
  return `${market === '1' ? 'sh' : 'sz'}${code}`;
};

async function fetchKlineEastmoney(secid, beg) {
  const qs = new URLSearchParams({
    secid,
    fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt: '101',
    fqt: '0',
    beg,
    end: '20500101',
  });
  const json = await getJSON(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${qs}`, {
    Referer: 'https://quote.eastmoney.com/',
    'User-Agent': UA,
  }, QUOTE);
  if (!json.data?.klines?.length) throw new Error('无数据');
  const bars = {};
  for (const line of json.data.klines) {
    const [date, open, close, high, low] = line.split(',');
    bars[date] = [Number(open), Number(close), Number(high), Number(low)];
  }
  return bars;
}

async function fetchKlineSina(secid) {
  // JSONP 外壳包着一个数组；最多回 1023 个交易日（约四年）
  const rows = await request(
    `https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_=/CN_MarketDataService.getKLineData?symbol=${quoteSymbol(secid)}&scale=240&ma=no&datalen=1023`,
    { Referer: 'https://finance.sina.com.cn/', 'User-Agent': UA },
    (text) => {
      const body = /\((\[.*\])\)/.exec(text)?.[1];
      if (!body) throw new Error('无数据');
      return JSON.parse(body);
    },
    { tries: 2, timeout: 8000 },
  );
  const bars = {};
  for (const row of rows) {
    bars[row.day] = [Number(row.open), Number(row.close), Number(row.high), Number(row.low)];
  }
  return bars;
}

// ---------- 4. 腾讯实时行情：补上当天的盘中 K 线 ----------
// 日线接口在盘中不一定有今天这一根（新浪收盘后才加，东方财富被封时就只剩新浪），
// 而当天的份额要到晚上才发布，所以盘中的“价格点”只能靠实时行情补。一次请求可以带多个代码。
// 返回 { secid: { date: 'YYYY-MM-DD', bar: [开, 收, 高, 低] } }，date 是北京时间
async function fetchRealtimeBars(secids) {
  const symbols = secids.map(quoteSymbol);
  const text = await request(`https://qt.gtimg.cn/q=${symbols.join(',')}`, { Referer: 'https://gu.qq.com/', 'User-Agent': UA }, (t) => t, {
    tries: 2,
    timeout: 8000,
  });
  const out = {};
  for (const chunk of text.split(';')) {
    const m = /v_([\w]+)="(.*)"/.exec(chunk);
    if (!m) continue;
    const f = m[2].split('~');
    const [price, open, high, low, time] = [Number(f[3]), Number(f[5]), Number(f[33]), Number(f[34]), f[30]];
    // 开盘前或停牌时开盘价为 0，这种不算一根 K 线
    if (!(open > 0) || !(price > 0) || !/^\d{14}$/.test(time)) continue;
    const secid = secids[symbols.indexOf(m[1])];
    out[secid] = { date: `${time.slice(0, 4)}-${time.slice(4, 6)}-${time.slice(6, 8)}`, bar: [open, price, high, low] };
  }
  return out;
}

// 返回 { 日期: [开, 收, 高, 低] }
async function fetchKline(secid, beg) {
  let lastErr;
  for (const [name, fetcher] of [
    ['新浪', () => fetchKlineSina(secid)],
    ['东方财富', () => fetchKlineEastmoney(secid, beg)],
  ]) {
    try {
      return await fetcher();
    } catch (err) {
      lastErr = err;
      console.error(`[kline] ${name} ${secid} 失败: ${err.message}`);
    }
  }
  throw lastErr;
}

module.exports = { UA, fetchKline, fetchRealtimeBars, fetchSseDay, fetchSzseRange, szseEntryName, getJSON, request, requestText, splitWindows };
