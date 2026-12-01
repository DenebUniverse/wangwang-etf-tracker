// 静态数据的地址（不带结尾的斜杠）。dist/ 由 GitHub Actions 生成：交易日盘中每半小时生成一次，
// 份额日期变了（一般是当天晚上）才提交回仓库。
//
// 现在填的是过渡地址，按顺序写、程序会逐个探（先取很小的 meta.json，哪个先应答用哪个，并记住；
// 大文件 dataset.json 下不完就换下一个）。顺序按 2026-11-30 晚在国内实测（开了 gzip，160 KB）：
//   GitHub Pages      每次运行都发布，盘中的价格也更新；4 次全下完，1.3 ~ 14 秒
//   jsDelivr gcore    只有提交过的版本（每天晚上一次）；4 次全下完，1.3 ~ 10 秒
//   jsDelivr cdn      下午通，晚上 TLS 握手被重置
//   jsDelivr fastly   小文件通，大文件太慢
// 局限：这些域名都没有备案，配不进小程序的合法域名，体验版要在右上角菜单打开“开发调试”才能请求；
//       国内到它们的线路时通时断，所以多列几个。
//
// 正式做法：EdgeOne Pages 上绑定的自有域名，例如 https://data.example.com
//   国内稳定；备案后能配成合法域名。见 README。
//
// GitHub 的 raw 地址（raw.githubusercontent.com）不建议：国内时通时断，数据集经常下不完。
const OWNER = 'DenebUniverse';
const REPO = 'wangwang-etf-tracker';
module.exports = {
  // 探 meta.json 时给排第一的地址的先发时间（毫秒）：它发布得最勤。它一失败，其余地址立刻发出
  metaHeadStartMs: 800,
  // 第一个 meta.json 应答之后，再等这么久（毫秒）收齐其余地址的应答，然后选同步时间最新的那个地址下数据
  metaGraceMs: 2000,
  dataUrls: [
    `https://${OWNER.toLowerCase()}.github.io/${REPO}`,
    `https://gcore.jsdelivr.net/gh/${OWNER}/${REPO}@main/dist`,
    `https://cdn.jsdelivr.net/gh/${OWNER}/${REPO}@main/dist`,
    `https://fastly.jsdelivr.net/gh/${OWNER}/${REPO}@main/dist`,
  ],
};
