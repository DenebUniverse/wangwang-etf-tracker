// 生成小程序用的静态数据：同步 → 算数据集 → 写 dist/dataset.json 和 dist/meta.json。
//
// 在 GitHub Actions 里由 .github/workflows/sync.yml 运行（交易日盘中每小时一次、收盘后每小时一次直到 22:30），结果部署到托管；
// 份额日期变化时才提交回仓库；
// 小程序用 wx.request 直接读这两个文件。它和本机服务、网页版用的是同一套 lib/，数字一致。
//
// 用法：node scripts/publish.mjs             同步并发布
//       node scripts/publish.mjs --no-sync   不联网，只用 data/ 里的缓存重新计算

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncData } from '../lib/sync.cjs';
import { buildDataset, compactDataset } from '../lib/model.cjs';
import { loadOfficial } from '../lib/official.cjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const DIST_DIR = path.join(ROOT, 'dist');

// 缓存是 data/ 目录下的 JSON 文件，和 server.mjs 共用
const fileOf = (name) => path.join(DATA_DIR, `${name}.json`);
const store = {
  readJSON: async (name) => {
    try {
      return JSON.parse(await fs.readFile(fileOf(name), 'utf8'));
    } catch {
      return undefined;
    }
  },
  writeJSON: async (name, obj) => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(`${fileOf(name)}.tmp`, JSON.stringify(obj));
    await fs.rename(`${fileOf(name)}.tmp`, fileOf(name));
  },
};

async function main() {
  if (!process.argv.includes('--no-sync')) {
    const report = await syncData(store, (p) => process.stdout.write(`[${p.phase}] ${p.done}/${p.total}   \r`));
    process.stdout.write('\n');
    // “缺”是缓存里还没有、这次去请求的；“补上”是请求回来确实拿到的。缺了却没补上、而失败为 0，说明交易所还没发布这一天
    const gap = (name, unit, missing, got, extra = '') => (missing ? `${name}缺 ${missing} ${unit}、补上 ${got}${extra}` : `${name}无缺失`);
    const szse = gap('深市', '项', report.szseDays, report.szseGot, report.szseEntry ? `（走 ${report.szseEntry}）` : '');
    console.log(`[sync] 行情 ${report.kline} 个，${gap('沪市', '天', report.sseDays, report.sseGot)}，${szse}，失败 ${report.failed.length} 项`);
    for (const f of report.failed) console.error(`  没取到：${f}（下次再补）`);
  }
  const [shares, kline] = await Promise.all([store.readJSON('shares'), store.readJSON('kline')]);
  const dataset = compactDataset(buildDataset({ shares: shares ?? {}, kline: kline ?? {}, official: loadOfficial() }));
  // 同步时间也写进数据集：小程序从几个托管地址里挑先下完的那份，各地址上的版本不一定同步，要按实际下到的那份标时间
  const syncedAt = new Date().toISOString();
  dataset.syncedAt = syncedAt;

  await fs.mkdir(DIST_DIR, { recursive: true });
  const meta = {
    asOf: dataset.asOf, // 份额截至（最后一个已发布日）
    priceDate: dataset.priceDate, // 价格截至（交易日盘中是当天）
    pending: dataset.pending, // 末尾是否带着盘中价格点
    syncedAt,
    etfs: dataset.etfs.length,
    days: dataset.dates.length,
  };
  await fs.writeFile(path.join(DIST_DIR, 'dataset.json'), JSON.stringify(dataset));
  await fs.writeFile(path.join(DIST_DIR, 'meta.json'), JSON.stringify(meta));
  // 注意：不要把 edgeone.json 放进 dist/。用 CLI 直接上传时，目录里带这个文件会让 EdgeOne 报“Func build failed”
  //（2026-11-30 实测）。CLI 部署的项目响应头默认就是 max-age=0, must-revalidate，不需要再配缓存规则
  console.log(`[publish] 份额截至 ${dataset.asOf}，价格截至 ${dataset.priceDate}${dataset.pending ? '（盘中）' : ''}，${(JSON.stringify(dataset).length / 1024).toFixed(0)} KB → dist/dataset.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
