// 读取 official/ 目录：基金定期报告里抽出来的官方数据（TRUTH 层）
//   official/holdings/official_holding_*.json   年报 / 中报的具名持仓，由 scripts/official_holders.py 生成
//   official/quarterly_constraints_*.json       季报“单一投资者 ≥20%”一栏的结论，由 scripts/quarterly_constraints.py 生成
// 这些文件是人工核对过的输入，不是缓存，删了要重新跑脚本。

const fs = require('node:fs');
const path = require('node:path');

const OFFICIAL_DIR = path.join(__dirname, '..', 'official');

const isHuijin = (holder) => /^(中央汇金|汇金)/.test(holder.entity);

function quarterRange(year, quarter) {
  const q = Number(quarter.replace('Q', ''));
  const fromMonth = (q - 1) * 3 + 1;
  const toMonth = q * 3;
  const lastDay = new Date(Date.UTC(year, toMonth, 0)).getUTCDate();
  return { from: `${year}-${String(fromMonth).padStart(2, '0')}-01`, to: `${year}-${String(toMonth).padStart(2, '0')}-${String(lastDay)}` };
}

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// 返回 { anchors, constraints }。官方目录不存在时返回空集，页面照常运行，只是没有估算
function loadOfficial() {
  const holdingsDir = path.join(OFFICIAL_DIR, 'holdings');
  const anchorFiles = fs.existsSync(holdingsDir) ? fs.readdirSync(holdingsDir).filter((f) => f.endsWith('.json')).sort() : [];
  const anchors = [];
  for (const file of anchorFiles) {
    const data = readJSON(path.join(holdingsDir, file));
    if (!data?.periodEnd) continue;
    const byCode = {};
    for (const [code, report] of Object.entries(data.reports ?? {})) {
      if (!report.holders?.length) continue; // 没有持有人表的报告期（2026 年中报起）跳过
      const huijin = report.holders.filter(isHuijin);
      const others = report.holders.filter((h) => !isHuijin(h));
      byCode[code] = {
        shares: huijin.reduce((s, h) => s + h.shares, 0) / 1e8,
        value: huijin.reduce((s, h) => s + h.shares * (report.nav ?? 0), 0) / 1e8,
        totalShares: (report.totalShares ?? 0) / 1e8,
        others: others.reduce((s, h) => s + h.shares, 0) / 1e8,
        report: report.title,
        publishedAt: report.publishedAt,
      };
    }
    if (!Object.keys(byCode).length) continue;
    anchors.push({
      date: data.periodEnd,
      period: data.period,
      label: data.period.replace('年度报告', '年报').replace('中期报告', '中报'),
      publishedAt: Object.values(byCode)[0].publishedAt,
      shares: Object.values(byCode).reduce((s, v) => s + v.shares, 0),
      value: Object.values(byCode).reduce((s, v) => s + v.value, 0),
      byCode,
    });
  }
  anchors.sort((a, b) => a.date.localeCompare(b.date));

  const constraintFiles = fs.existsSync(OFFICIAL_DIR)
    ? fs.readdirSync(OFFICIAL_DIR).filter((f) => /^quarterly_constraints_.*\.json$/.test(f))
    : [];
  const constraints = [];
  for (const file of constraintFiles) {
    const data = readJSON(path.join(OFFICIAL_DIR, file));
    for (const item of data?.items ?? []) {
      constraints.push({ ...item, ...quarterRange(item.year, item.quarter) });
    }
  }
  constraints.sort((a, b) => a.from.localeCompare(b.from) || a.code.localeCompare(b.code));
  return { anchors, constraints };
}

module.exports = { loadOfficial };
