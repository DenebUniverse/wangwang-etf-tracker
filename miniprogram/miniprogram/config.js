// 静态数据的地址（不带结尾的斜杠）。dist/ 由 GitHub Actions 生成：交易日盘中每半小时生成一次并部署到托管，
// 份额日期变了（一般是当天晚上）才提交回仓库。
//
// 现在填的是过渡地址：jsDelivr 是 GitHub 公开仓库的公共 CDN 镜像，不用任何配置。几个节点是同一份文件，
// 按顺序写、程序会逐个探（先取很小的 meta.json，哪个先应答用哪个，并记住）。顺序按 2026-11-30 晚在国内实测：
//   gcore 节点   2.3 秒下完 555 KB
//   cdn 节点     下午通，晚上 TLS 握手被重置
//   fastly 节点  25 秒只下了一半
// 局限：只有仓库里提交过的版本，也就是每天晚上一次，盘中每小时的价格更新不在里面；
//       域名没有备案，配不进小程序的合法域名，体验版要在右上角菜单打开“开发调试”才能请求。
// 数据提交后，工作流会调用 jsDelivr 的接口刷新缓存（分支文件的缓存最长 12 小时）。
//
// 正式做法：EdgeOne Pages 上绑定的自有域名，例如 https://data.example.com
//   每次运行都部署，盘中的价格也跟着更新；备案后能配成合法域名。见 README。
//
// GitHub 的 raw 地址（raw.githubusercontent.com）不建议：国内时通时断，数据集 40 秒都下不完。
const REPO = 'gh/DenebUniverse/wangwang-etf-tracker@main/dist';
module.exports = {
  dataUrls: [`https://gcore.jsdelivr.net/${REPO}`, `https://cdn.jsdelivr.net/${REPO}`, `https://fastly.jsdelivr.net/${REPO}`],
};
