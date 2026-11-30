// 需要你填的一处配置：静态数据的地址（不带结尾的斜杠）。
//
// 推荐：EdgeOne Pages 上绑定的自有域名，例如 https://data.example.com
//   （dist/ 由 GitHub Actions 自动部署上去；见 README。EdgeOne 的默认域名在中国大陆不能直接访问，必须绑域名）
//
// 备选：GitHub 的 raw 地址，只适合临时测试——国内访问不稳定，而且不能配置成小程序的合法域名（未备案）：
//   https://raw.githubusercontent.com/<用户名>/<仓库名>/main/dist
//
// 体验版要在右上角菜单打开“开发调试”才能请求没配进合法域名的地址；正式版只能请求已备案的合法域名。
module.exports = {
  dataUrl: 'https://REPLACE_ME.example.com',
};
