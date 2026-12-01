// 在本机模拟小程序环境，把首页逻辑完整跑一遍：
// 加载 → 渲染四个视图 → 把所有控件点一遍 → 图表触摸 → 下拉刷新。
// 没有微信开发者工具也能验证 JS 逻辑没有运行时错误、视图模型字段齐全；
// 显示效果（WXML/WXSS 的排版）验证不了，那要在开发者工具里看。
//
// 用法：node scripts/test-miniprogram-page.mjs

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MP = path.join(ROOT, 'miniprogram', 'miniprogram');
const require = createRequire(import.meta.url);
const { buildDataset, compactDataset } = require(path.join(ROOT, 'lib', 'model.cjs'));
const { loadOfficial } = require(path.join(ROOT, 'lib', 'official.cjs'));

// GitHub Actions 会发布到 dist/ 的数据集：和 /api/data 相同，只是数字取了 4 位小数
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));
const dataset = compactDataset(buildDataset({ shares: read('shares.json'), kline: read('kline.json'), official: loadOfficial() }));
// syncedAt 用 ISO 字符串：GitHub Actions 写进 meta.json 的就是这种（2026-11-30 真机上状态行显示成 NaN:NaN，就是漏了这种形式）
let meta = { asOf: dataset.asOf, syncedAt: '2026-11-30T13:26:54.181Z', etfs: dataset.etfs.length, days: dataset.dates.length };

// ---------- 假的运行环境 ----------
const storage = {};
const calls = { setData: 0, request: [], metaHosts: [], datasetHosts: [], toasts: [], downloads: 0, aborted: 0, failNext: false };
// 画布上下文的替身：measureText / createLinearGradient 要返回对象，其余方法都是空操作
const ctx = new Proxy({}, {
  get: (t, k) => (k === 'measureText' ? () => ({ width: 30 }) : k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}),
});
const fakeCanvas = () => ({ width: 0, height: 0, getContext: () => ctx });
globalThis.wx = {
  // wx.request 的替身：按文件名返回 dist/ 里的内容。可以模拟几种情况：
  //   failNext          下一次请求失败一次            failHost         某个地址整个连不上
  //   failDatasetHost   某个地址小文件通、大文件下不完   failAlways      所有请求都失败
  //   delayHost        某个地址应答慢：{ host, ms }      metaByHost     某个地址上的 meta 是另一个版本：{ host: meta }
  request({ url, success, fail }) {
    const name = url.split('/').pop();
    const host = url.split('/')[2];
    calls.request.push(name);
    if (name === 'meta.json') calls.metaHosts.push(host); // 请求过哪个数据地址
    if (name === 'dataset.json') calls.datasetHosts.push(host); // 从哪个地址下的大文件
    const task = { aborted: false, abort() { this.aborted = true; calls.aborted++; } };
    const respond = () => {
      if (task.aborted) return; // 被取消的请求不再应答
      if (calls.failHost && url.includes(calls.failHost)) return fail({ errMsg: 'request:fail mock host down' });
      if (calls.failDatasetHost && name === 'dataset.json' && url.includes(calls.failDatasetHost)) return fail({ errMsg: 'request:fail timeout' });
      if (calls.failAlways || calls.failNext) { calls.failNext = false; return fail({ errMsg: calls.failAlways || 'request:fail mock' }); }
      if (name === 'dataset.json') calls.downloads++; // 只统计成功下完的
      // metaByHost：让某个地址上的 meta 和别的不一样（模拟各地址版本不同步）
      const body = name === 'meta.json' ? (calls.metaByHost && calls.metaByHost[host]) || meta : dataset;
      success({ statusCode: 200, data: body });
    };
    const delay = calls.delayHost && url.includes(calls.delayHost.host) ? calls.delayHost.ms : 0;
    setTimeout(respond, delay); // 应答一律异步，和真机一样
    return task;
  },
  showToast: (o) => calls.toasts.push(o.title),
  getStorageSync: (k) => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  getSystemInfoSync: () => ({ pixelRatio: 2 }),
  createSelectorQuery() {
    const q = {
      in: () => q,
      select: (sel) => { q.sel = sel; return q; },
      selectAll: (sel) => { q.sel = sel; q.all = true; return q; },
      fields: () => q,
      // exec 的回调收到的是“结果数组”：select 对应一个元素，selectAll 对应一个节点列表
      exec: (cb) => { const one = { node: fakeCanvas(), width: 340, height: 250, left: 0, top: 0, dataset: { code: '510300' } }; cb(q.all ? [[one, one, one]] : [one]); },
    };
    return q;
  },
  onWindowResize() {},
  stopPullDownRefresh() {},
  pageScrollTo() {},
};
let def = null;
globalThis.Page = (d) => { def = d; };
const PAGE_FILE = path.join(MP, 'pages', 'index', 'index.js');
require(PAGE_FILE); // 加载页面文件时会调用 Page(定义)

// 页面实例的替身：setData 按“a.b”这样的路径写回 data
const makePage = (definition) => {
  const p = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)) });
  p.setData = function (patch, cb) {
    calls.setData++;
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.split('.');
      let obj = this.data;
      for (const part of parts.slice(0, -1)) obj = obj[part] || (obj[part] = {});
      obj[parts.at(-1)] = value;
    }
    if (cb) cb();
  };
  return p;
};
const page = makePage(def);
// 模拟重新启动小程序：重新加载页面模块（页面里的模块级状态清零），返回一个已经加载完的新页面实例
const relaunch = async () => {
  delete require.cache[require.resolve(PAGE_FILE)];
  require(PAGE_FILE);
  const p = makePage(def);
  p.onLoad();
  for (let i = 0; i < 100 && p.data.loading; i++) await tick();
  await tick(); // 有缓存时页面会先摆出缓存、再在后台刷新，等刷新结束
  return p;
};

process.on('unhandledRejection', (err) => problems.push(`未处理的异常：${err.message}`));
const origError = console.error;
const report = (text) => process.stderr.write(`${text}\n`);
console.error = (...args) => { problems.push(`console.error: ${args.map(String).join(' ').slice(0, 200)}`); };
const tick = () => new Promise((r) => setTimeout(r, 20));
const problems = [];
const check = (cond, msg) => { if (!cond) problems.push(msg); };
// 视图模型里不应该出现 undefined / NaN / [object Object] 这类字符串
const scan = (obj, where) => {
  const text = JSON.stringify(obj);
  for (const bad of ['undefined', 'NaN', '[object Object]', 'null 亿', '—%']) if (text.includes(bad)) problems.push(`${where} 里出现了 ${bad}`);
};

const tap = (fn, k) => page[fn]({ currentTarget: { dataset: { k, tab: k, chart: 'ov' } }, type: 'tap', touches: [{ clientX: 120 }] });

// ---------- 1. 加载 ----------
page.onLoad();
for (let i = 0; i < 100 && page.data.loading; i++) await tick();
check(!page.data.loading && !page.data.error, `加载失败：${page.data.error}`);
if (problems.length) {
  report(problems.join('\n'));
  try { page.renderAll(); } catch (err) { report(err.stack); }
  process.exit(1);
}
check(page.data.hero && page.data.hero.qty === '1,347.9', `首屏估算持仓不对：${page.data.hero && page.data.hero.qty}`);
check(page.data.ov.legend && page.data.ov.legend.items.length === 5, `总览图例应有 5 项：${JSON.stringify(page.data.ov.legend)}`);
check(page.data.ov.scopes.length === 11 && page.data.ov.layers.length === 3, '总览的标的 / 图层选项数量不对');
check(page.data.sh.list.length === 10 && page.data.sh.bars.length === 9, '份额页列表数量不对');
check(page.data.cost.kv.length === 6 && page.data.cost.codes.length === 9, '成本线页数量不对');
check(page.data.method.universe.rows.length === 9, '口径页标的池行数不对');
check(calls.downloads === 1, '首次打开应下载一次数据集');
check(/^截至 \d{2}-\d{2} · \d{2}:\d{2}$/.test(page.data.statusText), `状态行应显示数据日期和时刻：${page.data.statusText}`);

// ---------- 2. 把所有控件点一遍 ----------
for (const r of ['5d', '1m', '3m', '6m', '1y', 'all']) tap('onOvRange', r);
for (const s of page.data.ov.scopes) tap('onOvScope', s.k);
for (const l of ['total', 'ref', 'bars']) tap('onOvLayer', l);
for (const l of ['total', 'ref', 'bars']) tap('onOvLayer', l);
for (const ix of page.data.ov.indexes) tap('onOvIndex', ix.k);
for (const tab of ['shares', 'cost', 'method', 'overview']) tap('onTab', tab);
for (const w of ['d1', 'd5', 'd20', 'ytd']) tap('onShWindow', w);
for (const s of page.data.sh.list) tap('onShScope', s.code);
for (const r of ['5d', 'all']) tap('onShRange', r);
for (const ix of page.data.sh.indexes) tap('onShIndex', ix.k);
for (const c of page.data.cost.codes) tap('onCostCode', c.k);
for (const r of ['5d', '1m', '3m', '6m', '1y', 'all']) tap('onCostRange', r);

// ---------- 3. 图表触摸 ----------
const touch = (type, x) => page.onTouch({ type, currentTarget: { dataset: { chart: 'ov' } }, touches: type === 'touchend' ? [] : [{ clientX: x, clientY: 100 }] });
touch('touchstart', 100); touch('touchmove', 200); touch('touchmove', 200); touch('touchend');
page.onTouch({ type: 'touchstart', currentTarget: { dataset: { chart: 'cost' } }, touches: [{ clientX: 150, clientY: 100 }] });
page.onTouch({ type: 'touchmove', currentTarget: { dataset: { chart: 'sh' } }, touches: [{ clientX: 250, clientY: 100 }] });
page.onTouch({ type: 'touchend', currentTarget: { dataset: { chart: 'sh' } }, touches: [] });

// ---------- 4. 刷新、缓存和各种失败 ----------
const cfg = require(path.join(MP, 'config.js'));
cfg.metaHeadStartMs = 50; // 先发时间在测试里缩到 50 毫秒（真机 800）
cfg.metaGraceMs = 30;    // 收齐其余应答的等待缩到 30 毫秒（真机 2000）
const hostOf = (u) => u.split('/')[2];
const downloads = () => calls.downloads; // 成功下完的数据集次数（失败的请求不算）
const stale = '2026-11-30T02:39:53.000Z'; // 一个比所有 bump() 都旧的版本
let ver = 0;
const bump = () => { meta = { ...meta, syncedAt: new Date(Date.UTC(2026, 10, 30, 13, 26, 54, 200 + 100 * ++ver)).toISOString() }; };
await page.load(true);
for (let i = 0; i < 5; i++) await tick(); // 画布是异步重画的
check(downloads() === 2, '下拉刷新应重新下载数据集');
check(page.data.ov.legend && page.data.ov.legend.date === dataset.priceDate + (dataset.pending ? ' 盘中' : ''), `松手后图例应回到最新值：${page.data.ov.legend && page.data.ov.legend.date}`);
check(page.data.hero.price && page.data.hero.price.indexOf(dataset.priceDate.slice(5)) >= 0, `首屏应显示价格时点：${page.data.hero.price}`);
// 网络失败一次不应让页面进入失败状态；数据没变时用本机缓存、不再下载
await page.load();
calls.failNext = true;
await page.load();
check(!page.data.error && !page.data.statusText.includes('刷新失败'), `一次失败不应让页面进入失败状态：${page.data.error} ${page.data.statusText}`);
check(downloads() === 2, '数据没变时不应重新下载数据集');
bump();
await page.load();
check(downloads() === 3, '数据更新后应重新下载');

// 小文件通、大文件下不完：应直接换下一个地址下大文件
calls.failDatasetHost = hostOf(cfg.dataUrls[0]);
bump();
await page.load();
check(!page.data.error && downloads() === 4, `大文件下不完时应换地址：${page.data.error}（下载 ${downloads()} 次）`);
check(calls.datasetHosts.slice(-2).join(',') === cfg.dataUrls.slice(0, 2).map(hostOf).join(','), `大文件应先从排第一的地址下、下不完换下一个：${calls.datasetHosts.slice(-2).join(',')}`);
calls.failDatasetHost = '';

// 排第一的地址整个连不上：其余的应接着发出
const firstProbe = calls.metaHosts.length;
calls.failHost = hostOf(cfg.dataUrls[0]);
bump();
await page.load();
check(!page.data.error, `排第一的地址连不上时应换下一个：${page.data.error}`);
check(calls.metaHosts.slice(firstProbe).join(',') === cfg.dataUrls.map(hostOf).join(','), `排第一的地址失败时其余的应接着发出：${calls.metaHosts.slice(firstProbe).join(',')}`);
check(downloads() === 5, '换到可用的地址后应下载数据集');
calls.failHost = '';
const quietProbe = calls.metaHosts.length;
await page.load();
check(calls.metaHosts.slice(quietProbe).join(',') === hostOf(cfg.dataUrls[0]), `排第一的地址应答快时就不惊动其余的：${calls.metaHosts.slice(quietProbe).join(',')}`);

// 不能“谁先应答用谁”：旧版本答得快，也要等一等、选版本最新的那个地址（2026-12-01 真机上就停在旧版本上）
cfg.metaGraceMs = 300;
bump();
calls.delayHost = { host: hostOf(cfg.dataUrls[0]), ms: 100 }; // 版本最新的地址答得慢
// jsDelivr 的三个节点是同一个旧版本，而且答得快
calls.metaByHost = Object.fromEntries(cfg.dataUrls.slice(1).map((u) => [hostOf(u), { ...meta, syncedAt: stale }]));
await page.load();
check(!page.data.error && downloads() === 6, `旧版本先到也应更新：${page.data.error}（下载 ${downloads()} 次）`);
check(calls.datasetHosts.at(-1) === hostOf(cfg.dataUrls[0]), `应从版本最新的地址下大文件：${calls.datasetHosts.at(-1)}`);
calls.delayHost = '';
calls.metaByHost = null;
cfg.metaGraceMs = 30;

// 所有地址上都只有旧版本（比手里缓存的旧）：不用旧的盖新的
const keyBefore = storage.datasetCache.key;
const freshStatus = page.data.statusText;
calls.metaByHost = Object.fromEntries(cfg.dataUrls.map((u) => [hostOf(u), { ...meta, syncedAt: stale }]));
dataset.syncedAt = stale;
await page.load();
check(!page.data.error && page.data.statusText === freshStatus, `各地址的版本都更旧时应继续显示缓存里较新的：${page.data.statusText}（原 ${freshStatus}）`);
check(storage.datasetCache.key === keyBefore, '缓存不应被更旧的版本覆盖');
delete dataset.syncedAt;
calls.metaByHost = null;

// 所有地址都连不上：手上已有数据时继续显示，只在状态行说明；下拉刷新时再弹一条提示
calls.failAlways = 'request:fail timeout';
await page.load(true);
check(!page.data.error && page.data.hero && page.data.statusText.includes('刷新失败'), `刷新失败时应继续显示已有数据：${page.data.error} ${page.data.statusText}`);
check(calls.toasts.length === 1, '下拉刷新失败应提示一次');
await page.load();
check(!page.data.error && calls.toasts.length === 1, '非下拉的加载失败不应弹提示');

// 重新打开小程序、没有缓存、域名被拦（体验版最常见的失败）：整页报错，并提示“打开开发调试”
delete storage.datasetCache;
calls.failAlways = 'request:fail url not in domain list';
const fresh = await relaunch();
check(fresh.data.error && fresh.data.error.includes('开发调试'), `域名被拦时应提示打开开发调试：${fresh.data.error}`);

// 重新打开小程序、有缓存但网络不通：显示缓存，并在状态行说明；网络恢复后回到正常状态
calls.failAlways = 'request:fail timeout';
storage.datasetCache = { key: `${dataset.asOf}|2026-11-30T13:26:54.181Z`, text: JSON.stringify(dataset) };
const fresh2 = await relaunch();
check(!fresh2.data.error && fresh2.data.hero && fresh2.data.statusText.includes('刷新失败') && fresh2.data.statusText.includes('截至'), `有缓存时网络不通应显示缓存：${fresh2.data.error} ${fresh2.data.statusText}`);
calls.failAlways = null;
await fresh2.load();
check(!fresh2.data.error && !fresh2.data.statusText.includes('刷新失败'), `网络恢复后应回到正常状态：${fresh2.data.error} ${fresh2.data.statusText}`);

// ---------- 5. 检查视图模型 ----------
for (const key of ['hero', 'off', 'pnl', 'tot', 'ov', 'sh', 'cost', 'method', 'statusText', 'error']) scan(page.data[key], key);
for (const t of [page.data.cost.lots, page.data.cost.all, page.data.method.universe, page.data.method.anchors, page.data.method.calib]) {
  check(t.rows.every((r) => r.length === t.head.length), `表格列数不对：${t.head.join('/')}`);
}
check(page.data.ov.legend.items.every((i) => typeof i.value === 'string'), '图例的值应为字符串');
check(page.data.sh.list.every((i) => i.val && i.chg.text), '份额列表每行都应有份额和增减');
const sizes = JSON.stringify(page.data).length;
console.log(`setData 调用 ${calls.setData} 次，页面数据 ${sizes} 字符，网络请求 ${calls.request.length} 次`);
console.log(`首屏：估算持仓 ${page.data.hero.qty} 亿份，份额参照 ${page.data.hero.ref} 亿份，${page.data.hero.today.text}`);
console.log(`图例：${page.data.ov.legend.items.map((i) => `${i.name} ${i.value}`).join(' | ')}`);
console.log(`口径页校准记录：${page.data.method.calib.rows.map((r) => r.map((c) => c.text).join('/')).join('，')}`);

// ---------- 6. WXML 结构检查：标签配对、wx:for 都有 wx:key、绑定的顶层变量都在页面数据里 ----------
const wxml = fs.readFileSync(path.join(MP, 'pages', 'index', 'index.wxml'), 'utf8');
const stack = [];
const tagRe = /<(\/)?([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/)?>/g;
let m;
while ((m = tagRe.exec(wxml))) {
  const [, closing, tag, attrs, selfClose] = m;
  if (closing) {
    const top = stack.pop();
    check(top === tag, `WXML 标签不配对：期望 </${top}>，遇到 </${tag}>`);
  } else if (!selfClose) stack.push(tag);
  if (!closing && /\bwx:for=/.test(attrs)) check(/\bwx:key=/.test(attrs), `<${tag}> 的 wx:for 缺少 wx:key`);
}
check(stack.length === 0, `WXML 有未闭合的标签：${stack.join(',')}`);
const dataKeys = new Set(Object.keys(page.data));
const loopVars = new Set(['item', 'index', 'c', 'ci', 'row', 'ri', 'legend', 't']);
for (const expr of wxml.matchAll(/{{(.*?)}}/g)) {
  for (const id of expr[1].matchAll(/(?<![.\w'"])([a-zA-Z_]\w*)/g)) {
    const name = id[1];
    if (['true', 'false', 'null', 'undefined'].includes(name) || loopVars.has(name) || dataKeys.has(name)) continue;
    problems.push(`WXML 绑定了页面数据里没有的变量：${name}（{{${expr[1].trim()}}}）`);
  }
}
for (const f of ['app.json', 'sitemap.json', 'pages/index/index.json', 'utils/format.js', 'utils/chart.js', 'app.js', 'config.js', 'app.wxss']) {
  check(fs.existsSync(path.join(MP, f)), `缺少文件 ${f}`);
}

if (problems.length) {
  report(`发现 ${problems.length} 个问题：`);
  for (const p of [...new Set(problems)]) report('  - ' + p);
  process.exit(1);
}
console.log('页面逻辑测试通过');
