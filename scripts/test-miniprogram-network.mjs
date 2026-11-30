// 在本机跑小程序页面的真实加载逻辑（pages/index/index.js 里的 load → fetchDataset），网络是真的：
// 用来回答“小程序现在打开要多久、走的哪个数据地址、失败时报什么”。手机上加载慢或失败时先跑它。
//
// 做法是给页面模块一个最小的 wx 替身：wx.request 用 Node 的 http/https 实现（gzip、超时、取消），
// 本机存储用内存实现，画图相关的调用都是空操作。画不了图，所以只验证数据这一段。
//
// 用法：node scripts/test-miniprogram-network.mjs            加载两次（第一次下载，第二次走缓存）
//       node scripts/test-miniprogram-network.mjs --fresh    只加载一次，不带任何缓存

import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MP = path.join(ROOT, 'miniprogram', 'miniprogram');
const require = createRequire(import.meta.url);
const fresh = process.argv.includes('--fresh');

// ---------- wx 的替身 ----------
const storage = {};
const log = []; // 每个请求：地址、文件、耗时、结果
let seq = 0;
globalThis.wx = {
  request({ url, success, fail, timeout }) {
    const id = ++seq;
    const t = Date.now();
    const u = new URL(url);
    const entry = log[seq - 1] = { id, host: u.host, file: u.pathname.split('/').pop(), ms: 0, result: '' };
    let aborted = false;
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(url, {
      // 和真机一样要 gzip；连接超时放宽的原因见 lib/sources.cjs
      headers: { 'Accept-Encoding': 'gzip', 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.0' },
      autoSelectFamilyAttemptTimeout: 3000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (aborted) return;
        let buf = Buffer.concat(chunks);
        if (res.headers['content-encoding'] === 'gzip') {
          try {
            buf = zlib.gunzipSync(buf);
          } catch (err) {
            entry.result = 'gzip 解压失败';
            return fail({ errMsg: 'request:fail bad gzip' });
          }
        }
        const text = buf.toString('utf8');
        let data = text;
        try {
          data = JSON.parse(text);
        } catch (err) {
          // 不是 JSON 就原样返回，和 wx.request 的行为一致
        }
        entry.ms = Date.now() - t;
        entry.result = `HTTP ${res.statusCode} ${buf.length}B`;
        success({ statusCode: res.statusCode, data, header: res.headers });
      });
      res.on('error', (err) => {
        if (aborted) return;
        entry.ms = Date.now() - t;
        entry.result = `失败 ${err.code || err.message}`;
        fail({ errMsg: `request:fail ${err.code || err.message}` });
      });
    });
    req.on('error', (err) => {
      if (aborted) return;
      entry.ms = Date.now() - t;
      entry.result = `失败 ${err.code || err.message}`;
      fail({ errMsg: err.code === 'ETIMEDOUT' ? 'request:fail timeout' : `request:fail ${err.code || err.message}` });
    });
    req.setTimeout(timeout, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    return { abort() { aborted = true; if (!entry.result) { entry.ms = Date.now() - t; entry.result = '取消'; } req.destroy(); } };
  },
  getStorageSync: (k) => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  getSystemInfoSync: () => ({ pixelRatio: 2, windowWidth: 375 }),
  createSelectorQuery() {
    const q = { in: () => q, select: () => q, selectAll: () => q, fields: () => q, exec: () => {} };
    return q;
  },
  onWindowResize() {},
  stopPullDownRefresh() {},
  pageScrollTo() {},
  showToast: (o) => console.log(`  提示条：${o.title}`),
};

// ---------- 加载页面模块，跑 load() ----------
let def = null;
globalThis.Page = (d) => { def = d; };
require(path.join(MP, 'pages', 'index', 'index.js'));
const page = Object.assign({}, def, {
  data: JSON.parse(JSON.stringify(def.data)),
  renderAll() {}, // 画不了图，只验证数据
  setData(patch) {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.split('.');
      let obj = this.data;
      for (const part of parts.slice(0, -1)) obj = obj[part] || (obj[part] = {});
      obj[parts.at(-1)] = value;
    }
  },
});
const tick = () => new Promise((r) => setTimeout(r, 20));

const run = async (label) => {
  log.length = 0;
  const from = seq;
  const t = Date.now();
  page.onLoad();
  for (let i = 0; i < 2000 && (page.data.loading || page.data.syncing); i++) await tick();
  const ms = Date.now() - t;
  console.log(`\n${label}：${(ms / 1000).toFixed(1)} 秒，状态行「${page.data.statusText}」${page.data.error ? `，错误「${page.data.error}」` : ''}`);
  for (const e of log.slice(from)) console.log(`  #${e.id} ${e.host.padEnd(30)} ${e.file.padEnd(12)} ${(e.ms / 1000).toFixed(1).padStart(5)} 秒  ${e.result}`);
  const h = page.data.hero;
  if (h) console.log(`  首屏：估算持仓 ${h.qty}，${h.price}`);
};

await run('第一次打开（没有缓存）');
if (!fresh) await run('第二次打开（有缓存）');
