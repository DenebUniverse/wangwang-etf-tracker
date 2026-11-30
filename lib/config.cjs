// 标的、参数等配置。算法说明见 docs/03-国家队识别方案.md
// CommonJS：本机服务（server.mjs）、发布脚本和回测脚本共用这一份。

// 历史起点：官方锚点从 2024-12-31 起，往前多留一年半，图表的“全部”区间才够长
const DATA_START = process.env.DATA_START || '2023-06-01';
// 原帖口径（全份额归因）的建仓起点：汇金公告买入 ETF 的日子
const BUILD_START = process.env.BUILD_START || '2023-10-23';

// 标的池从官方披露反推：基金年报“前十大持有人”里出现汇金系的 ETF。
// 前 6 只是原帖的标的（科创50 取易方达 588080 而非华夏 588000，只有这组组合与原帖截图的数字逐只对得上）；
// 后 3 只是另外三只沪深300ETF，汇金在 2025 年末对四只沪深300ETF 的持股比例都在 83%~89%。
const ETFS = [
  { code: '510050', index: '上证50', short: '上证50', name: '上证50ETF', company: '华夏', secid: '1.510050', exch: 'SSE' },
  { code: '510300', index: '沪深300', short: '300华泰柏瑞', name: '沪深300ETF', company: '华泰柏瑞', secid: '1.510300', exch: 'SSE' },
  { code: '510310', index: '沪深300', short: '300易方达', name: '沪深300ETF', company: '易方达', secid: '1.510310', exch: 'SSE' },
  { code: '510330', index: '沪深300', short: '300华夏', name: '沪深300ETF', company: '华夏', secid: '1.510330', exch: 'SSE' },
  { code: '159919', index: '沪深300', short: '300嘉实', name: '沪深300ETF', company: '嘉实', secid: '0.159919', exch: 'SZSE' },
  { code: '510500', index: '中证500', short: '中证500', name: '中证500ETF', company: '南方', secid: '1.510500', exch: 'SSE' },
  { code: '512100', index: '中证1000', short: '中证1000', name: '中证1000ETF', company: '南方', secid: '1.512100', exch: 'SSE' },
  { code: '159915', index: '创业板', short: '创业板', name: '创业板ETF', company: '易方达', secid: '0.159915', exch: 'SZSE' },
  { code: '588080', index: '科创50', short: '科创50', name: '科创50ETF', company: '易方达', secid: '1.588080', exch: 'SSE' },
];
// 同一指数下有多只 ETF 时，提供“分组合计”的视角
const INDEX_GROUPS = [...new Set(ETFS.map((e) => e.index))].filter((ix) => ETFS.filter((e) => e.index === ix).length > 1);
// 原帖口径只按原帖的 6 只算，保证和原帖截图的数字可比
const ORIGINAL_SIX = ['510050', '510300', '510500', '512100', '159915', '588080'];

const INDEXES = [
  { code: '000001', name: '上证指数', secid: '1.000001' },
  { code: '399006', name: '创业板指', secid: '0.399006' },
  { code: '000016', name: '上证50', secid: '1.000016' },
  { code: '000300', name: '沪深300', secid: '1.000300' },
  { code: '000905', name: '中证500', secid: '1.000905' },
  { code: '000852', name: '中证1000', secid: '1.000852' },
  { code: '000688', name: '科创50', secid: '1.000688' },
];

// 口径 B（锚定推断）的参数
const INFERENCE = {
  window: 20, // 阈值窗口：过去多少个交易日的份额增减
  k: 3, // 阈值 = 中位数 + k × MAD
  relFloor: 0.005, // 阈值不低于前一日份额的这个比例
  minCount: 4, // 当天同向异动的 ETF 至少几只才算“信号日”
  groupMinFirm: 4, // 同一季度至少几只有明确的季报约束，其余标的才沿用（推定约束）
  capRatio: 0.2, // 季报约束：单一投资者持有比例上限
};

module.exports = { DATA_START, BUILD_START, ETFS, INDEX_GROUPS, ORIGINAL_SIX, INDEXES, INFERENCE };
