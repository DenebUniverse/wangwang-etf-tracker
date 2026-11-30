// 数字格式化：和网页版 public/index.html 里的规则一致。
// 颜色（红涨绿跌）通过 tone 字符串交给样式类：up / down / flat。

function nf(v, d = 1) {
  if (v == null || Number.isNaN(v)) return '—';
  const fixed = Math.abs(v).toFixed(d);
  const [int, frac] = fixed.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const sign = v < 0 && Number(fixed) !== 0 ? '-' : '';
  return sign + grouped + (frac ? '.' + frac : '');
}

const signed = (v, d = 1, unit = '') => (v == null || Number.isNaN(v) ? '—' : (v > 0 ? '+' : '') + nf(v, d) + unit);
const pctS = (v, d = 2) => (v == null || Number.isNaN(v) ? '—' : (v > 0 ? '+' : '') + (v * 100).toFixed(d) + '%');
const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

// 带颜色的文本：{ text, tone }
const colored = (v, d = 1, unit = '') => ({ text: signed(v, d, unit), tone: tone(v) });
const coloredPct = (v, d = 2) => ({ text: pctS(v, d), tone: tone(v) });
const plain = (text) => ({ text, tone: '' });

const md = (date) => (date ? date.slice(5) : ''); // 2026-11-27 -> 11-27

// 表格视图模型：head 是表头字符串数组，rows 是单元格数组，单元格为 { text, tone, sub }
function table(head, rows, total) {
  return { head, rows, total: total || null };
}
const cell = (text, toneClass, sub) => ({ text, tone: toneClass || '', sub: sub || '' });

module.exports = { nf, signed, pctS, tone, colored, coloredPct, plain, md, table, cell };
