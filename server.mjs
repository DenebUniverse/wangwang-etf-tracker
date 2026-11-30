// 汪汪队持仓跟踪 · 服务端（零依赖，Node >= 18）
//
// 职责：把 lib/ 里的取数、同步、计算串起来，缓存到 data/，提供 HTTP API。
// 小程序版的数据由 GitHub Actions 运行 scripts/publish.mjs 生成，用的是同一套 lib/，两边数字一致。
// 接口细节和坑见 docs/02-本地实现.md 第 6 节；算法见 docs/03-国家队识别方案.md。
//
// 运行：node server.mjs   然后打开 http://127.0.0.1:5178
// 首次运行会把历史份额缓存到 data/（约 1 分钟），之后只增量补最新几天。

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from './lib/config.cjs';
import { buildDataset } from './lib/model.cjs';
import { loadOfficial } from './lib/official.cjs';
import { syncData } from './lib/sync.cjs';

const { ETFS } = config;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT ?? 5178);

// ---------- 缓存：data/ 目录下的 JSON 文件 ----------
async function readJSON(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}
async function writeJSON(file, obj) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(obj));
  await fs.rename(`${file}.tmp`, file); // 原子写，避免中途退出留下半个文件
}
const store = {
  readJSON: (name) => readJSON(path.join(DATA_DIR, `${name}.json`), undefined),
  writeJSON: (name, obj) => writeJSON(path.join(DATA_DIR, `${name}.json`), obj),
};

// ---------- 同步 ----------
const status = { phase: 'idle', done: 0, total: 0, syncedAt: null, error: null };
let syncing = null;

async function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      status.error = null;
      const report = await syncData(store, (p) => Object.assign(status, p));
      status.phase = 'ready';
      status.syncedAt = new Date().toISOString();
      if (report.failed.length) console.error(`[sync] ${report.failed.length} 项没取到，下次同步再补`);
    } catch (err) {
      status.phase = 'error';
      status.error = err.message;
      console.error('[sync] 失败:', err);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

// ---------- HTTP ----------
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (pathname === '/api/status') {
      return send(res, 200, status);
    }
    if (pathname === '/api/refresh') {
      if (status.phase === 'ready') sync();
      return send(res, 202, { ok: true });
    }
    if (pathname === '/api/data') {
      if (status.phase !== 'ready') {
        sync(); // 未就绪则触发同步，由前端轮询 /api/status
        return send(res, 503, status);
      }
      const [shares, kline] = await Promise.all([store.readJSON('shares'), store.readJSON('kline')]);
      return send(res, 200, buildDataset({ shares: shares ?? {}, kline: kline ?? {}, official: loadOfficial() }));
    }
    if (pathname === '/' || pathname === '/index.html') {
      return send(res, 200, await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8'), 'text/html; charset=utf-8');
    }
    send(res, 404, 'Not Found', 'text/plain; charset=utf-8');
  } catch (err) {
    send(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`汪汪队持仓跟踪: http://127.0.0.1:${PORT}`);
  sync();
});
// 运行期间每 30 分钟补一次最新数据（交易所在收盘后当晚才发布当日份额）
setInterval(() => {
  if (status.phase === 'ready') sync();
}, 30 * 60 * 1000).unref();
