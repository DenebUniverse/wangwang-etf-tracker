# 微信小程序版

「汪汪队持仓跟踪」的小程序版本。页面是原生小程序（WXML / WXSS / JS）；后端是 **GitHub Actions 的定时任务**：每天收盘后把数据算好，写成静态 JSON 提交回仓库，小程序用 `wx.request` 直接读。

不需要服务器，不需要云开发，也不依赖哪台电脑开机。

> 状态：代码写完，发布脚本和页面逻辑在本机验证过；GitHub Actions 上的工作流已经跑通（2026-11-30）；小程序已经用 miniprogram-ci 真机预览并上传为开发版本（2026-11-30）。**还没有做的：EdgeOne 部署那一步没有实际执行过**（没有 EdgeOne 的 API Token），数据暂时走 jsDelivr 镜像。

## 它怎么工作

```
GitHub Actions  (.github/workflows/sync.yml)
  交易日 09:30 ~ 15:30 每小时：只更新价格
  交易日 18:27 ~ 23:57 每半小时、次日 08:27 起：接住当晚发布的份额
  也可以在 Actions 页面手动运行
     │
     └─ node scripts/publish.mjs
          同步交易所份额、行情（只补缺的一两天；盘中用实时行情补当天那根 K 线）→ 算数据集
          → 写 dist/dataset.json（约 550 KB）、dist/meta.json（几十字节）
          → 每次都部署到托管；份额日期变了才提交回仓库
                                   │
                    EdgeOne Pages：国内能访问的静态托管，需要绑定自有域名
小程序  ──wx.request──────────────┘
          先读 meta.json 看数据有没有更新；没更新用本机缓存，更新了再下载 dataset.json
```

盘中每小时刷新改变的是价格（市值、浮盈亏、K 线、指数叠加）；份额要等交易所收盘后发布，所以份额类指标一天只变一次。

数据地址有三种选法，推荐第一种：

| 放哪里 | 体验版 | 正式版 | 说明 |
|---|---|---|---|
| **EdgeOne Pages + 自有备案域名**（推荐） | 可用 | 可用，能配成合法域名 | 见下面“用 EdgeOne Pages 托管” |
| EdgeOne Pages + 未备案域名 | 可用，需打开“开发调试” | 不可用 | 只能选“全球可用区（不含中国大陆）”，国内访问没有保障 |
| jsDelivr 镜像（现在的默认地址） | 可用，需打开“开发调试” | 不可用 | 公开仓库的公共 CDN，不用任何配置；国内实测 555 KB 约 2 秒。只有每天晚上提交的那一版，没有盘中的价格更新 |

和网页版、本机服务用的是同一套 `lib/` 代码，所以数字一致。

## 先说清楚三个限制

**1. 域名。** 小程序正式版只能请求已备案的 HTTPS 域名，配在后台的“request 合法域名”里。GitHub 和 jsDelivr 的域名（`raw.githubusercontent.com`、`*.github.io`、`cdn.jsdelivr.net`）没有备案，配不进去。体验版打开“开发调试”后可以请求任意域名，所以现在默认用 jsDelivr 镜像做内部测试；要发正式版就用 EdgeOne Pages 加一个已备案的域名。

**2. EdgeOne Pages 的默认域名在中国大陆不能直接访问。** 官方文档写明：大陆网络要用一个有效期 3 小时的预览链接，过期返回 401；只有中国大陆以外的网络能直接访问默认域名。所以用 EdgeOne 托管必须绑定自己的域名。绑定域名时：选“中国大陆可用区”或“全球可用区”要求域名已备案；选“全球可用区（不含中国大陆）”不要求备案，但国内访问没有保障。

**3. GitHub 定时任务不保证准点，也会被自动停用。**
- **新仓库或改过的时间，GitHub 要 15 分钟到几小时才登记上，期间一次都不触发**（2026-11-30 实测：建仓后 3 小时零触发，仓库和账号逐项查过都正常）。登记之后高峰期也会晚 30~60 分钟甚至丢掉。所以每个时间点给两次（:27、:57）；要真正做到准点，得用外部定时器去触发，见 docs/05。
- 公开仓库 60 天没有“活动”，定时任务会被自动停掉，而且机器人账号的提交不算活动。工作流每次运行时都会调用一次“启用”来自我恢复。
- GitHub 的服务器在海外，到国内接口握一次手要 200~260 毫秒，而 Node 默认每个地址只等 250 毫秒，所以一开始随机失败。代码里已经把每次尝试的超时放宽到 3 秒，深交所另有三个入口轮两圈。数据迟迟不更新时，在 Actions 页面运行 `diagnose`，它会列出每个数据源的握手耗时和交易所当天有没有发布数据。同步日志里 `[sync]` 那一行写明了沪市、深市各缺多少、补上多少、深市走的是哪个入口、几项请求失败：缺了却没补上而失败为 0，就是交易所还没发布这一天。

## 目录

```
wangwang-etf-tracker/
├── .github/workflows/sync.yml   定时任务：盘中和收盘后每半小时（最后一步可选发布到 EdgeOne Pages）
├── .github/workflows/diagnose.yml  手动运行的诊断：各数据源连不连得上、交易所当天有没有发布
├── edgeone.json                 EdgeOne Pages 的配置：输出目录、JSON 的缓存规则
├── scripts/publish.mjs          同步 → 算数据集 → 写 dist/
├── dist/                        小程序读的静态数据（dataset.json、meta.json）
├── data/shares.json             份额缓存，要进仓库，定时任务靠它只补增量
│   （data/kline.json 不进仓库：行情每次都重新拉，16 个请求）
├── lib/                         取数、同步、计算，网页版和小程序版共用
├── official/                    基金定期报告里抽出来的官方数据
└── miniprogram/                 小程序项目（用开发者工具打开的就是这个目录）
    ├── project.config.json      AppID 已填（wx5528ba673d74da96）
    ├── tool/ci.mjs              上传 / 真机预览脚本（miniprogram-ci，见下面）
    └── miniprogram/
        ├── config.js            数据地址：现在是 jsDelivr 镜像，EdgeOne 绑好域名后要改
        ├── app.js / app.json / app.wxss
        ├── pages/index/         首页：总览 / 份额 / 成本线 / 口径
        └── utils/               数字格式化、画图（从网页版移植）
```

## 怎么部署、怎么测试

分步计划（每一步谁做、哪些需要你登录、怎么验证）在 [docs/05-测试阶段部署方案.md](../docs/05-测试阶段部署方案.md)。下面只讲技术细节。

## 上传 / 预览小程序：不装开发者工具

微信开发者工具（GUI）是常规路径，但不是必经路径。官方还提供命令行通道 **miniprogram-ci**（npm 包），不需要下载任何 App 就能做两件事：

| 命令 | 作用 | 适用场景 |
|---|---|---|
| `node ci.mjs preview` | 生成真机预览二维码，微信扫码后小程序立即在手机上运行 | 自己/项目成员快速验证页面效果，不用上传也不用设体验版 |
| `node ci.mjs upload -v 1.0.0` | 上传为后台“开发版本” | 之后到网页后台 → 版本管理 → 设为体验版，给体验成员测试 |

```bash
cd miniprogram/tool && npm install   # 装一次 miniprogram-ci
node ci.mjs preview                  # 二维码输出为 tool/preview-qr.png
```

**一次性准备（只能由项目管理员做）**：到 mp.weixin.qq.com → 开发管理 → 开发设置 → 小程序代码上传密钥，开启并下载 `.key` 文件，放到仓库外（默认找 `~/.config/wechat/private.upload.key`，也认 `upload.key`，或用环境变量 `MINIAPP_KEY` 指定）。密钥已列入 `.gitignore`，绝不能提交进仓库。IP 白名单不用开。

真机预览的二维码只有项目成员（管理员/开发者/体验成员）扫了有效；给普通测试者用走 upload + 设为体验版。

**扫了码显示“加载失败：数据地址不在小程序的合法域名里”**：这是小程序默认的域名校验，数据地址现在是 jsDelivr，没有备案，进不了合法域名。点右上角「···」→「开发调试」打开，小程序自动重启后就能加载。换成备案过的自有域名并配成合法域名之后，这一步就不需要了。哪天需要在模拟器里断点调试、看 WXML 渲染问题，再装 GUI 开发者工具不迟。

## 用 EdgeOne Pages 托管（推荐）

EdgeOne Pages（腾讯云，现在叫 EdgeOne Makers）是静态托管，国内能访问，绑定备案域名后可以直接配成小程序的合法域名。GitHub Actions 仍然负责定时和计算，只是多一步把 `dist/` 发布上去。

**要做的事**

1. 注册腾讯云，进入 EdgeOne Pages（Makers）控制台，生成 API Token。
2. GitHub 仓库 → Settings → Secrets and variables → Actions → 新建仓库 secret `EDGEONE_API_TOKEN`。
3. 工作流最后一步会在配置了这个 secret 时自动执行：
   ```bash
   npx -y edgeone makers deploy ./dist -n wangwang-etf-tracker -t <token>
   ```
   项目不存在会自动创建。想换项目名，在仓库的 Variables 里加 `EDGEONE_PROJECT`。
4. 在 EdgeOne 控制台给这个项目绑定域名（加一条 CNAME，申请免费证书或托管证书）。域名要已备案。
5. 把 `miniprogram/miniprogram/config.js` 里的 `dataUrl` 从 jsDelivr 镜像改成这个域名。
6. 要发正式版：小程序后台 → 开发管理 → 开发设置 → 服务器域名 → request 合法域名，加上这个域名。

**两种做法选一个就行**

| | CLI 部署（上面的做法） | 控制台导入 Git 仓库 |
|---|---|---|
| 怎么触发 | 每次工作流跑完顺手部署 | 工作流提交 `dist/` 后，EdgeOne 检测到推送自动部署 |
| 要配置什么 | 仓库里的一个 secret | EdgeOne 控制台里授权 GitHub、选仓库，根目录设为仓库根、输出目录设为 `dist`、构建命令留空 |
| 缓存 | 实测响应头是 `max-age=0, must-revalidate`，每次部署立即生效，不用额外配置；部署目录里不要放 `edgeone.json`（会导致部署失败） | 仓库根目录的 `edgeone.json`（`outputDirectory: dist`，`*.json` 缓存 60 秒） |

两种都只触发一次部署，不要同时开。

**验证过的**（2026-11-30，用 CLI 的匿名部署）：`dist/` 能部署成功，从国内节点访问，`dataset.json` 与本机文件逐字节一致，响应头不缓存。默认域名从国内访问要用一个带 token、3 小时有效的预览链接，不带 token 返回 401，所以绑定自有域名这一步不能省。

**没有验证过的**：登录后的正式项目部署（没有登录，也没有 API Token）、绑定域名、配置成小程序合法域名。

## 能不能连 GitHub Actions 也省掉

可以研究，但这次没有做。EdgeOne Makers 的配置文件支持定时任务（`edgeone.json` 的 `schedules`，按 cron 触发云函数，最多 10 个），加上它的 Node Functions 和 KV 存储，理论上能把“同步 + 计算 + 托管”全部放在 EdgeOne 上，GitHub 只用来存代码。没做的原因是云函数的运行时限制（执行时长、能不能访问交易所接口、KV 单值大小）在这里验证不了。现在的方案里 GitHub Actions 只负责算数据，每天的运行时间一两分钟，公开仓库免费。

## 官方数据（基金年报、季报）怎么更新

这是人工核对的输入，在仓库的 `official/` 目录里。新报告发布后（季报在季后 15 个工作日内，年报在次年 3 月 31 日前），在任意一台机器上：

```bash
python3 scripts/quarterly_constraints.py --year 2026 --out official/quarterly_constraints_2026.json
python3 scripts/official_holders.py --period 2026年年度报告 --out official/holdings/official_holding_2026_annual.json
git add official && git commit -m "official: 2026 年报" && git push
```

下一次定时运行（或手动运行一次）就会用上新数据。

## 哪些验证过，哪些没有

| 项 | 状态 |
|---|---|
| 发布脚本 | 本机运行通过：增量同步后写出的 `dist/dataset.json`，关键数字和网页版服务端一致 |
| 页面逻辑 | 本机模拟运行通过（`node scripts/test-miniprogram-page.mjs`）：加载、四个视图、全部控件、图表触摸、下拉刷新、网络失败重试、数据没变时不重复下载 |
| GitHub Actions 工作流 | 通过：2026-11-30 推送触发了多次，工作流本身全部成功，整次运行 21~64 秒；“份额日期没变时不提交”也验证了 |
| GitHub 的定时触发 | **失败，待观察**：2026-11-30 建仓后 3 小时内一次都没触发（包括一个每 5 分钟的探针）；已禁用再启用，并把时间改到 :27、:57 |
| 发布到 EdgeOne Pages 那一步 | **没验证**：没有 API Token；命令核对过官方 CLI 的帮助信息 |
| EdgeOne 绑定域名、备案、配置合法域名 | **没验证**：规则来自官方文档 |
| GitHub 的服务器能否访问交易所和行情接口 | 都能通。一开始随机失败，原因是连接超时太短（默认 250 毫秒，而握手要 200~260 毫秒），已放宽到 3 秒；用 `diagnose` 工作流在 GitHub 上测过 |
| “保持定时任务启用”那一步 | 通过：每次运行都调用了 GitHub 的“启用工作流”接口，没有报错 |
| jsDelivr 镜像（过渡的数据地址） | 本机实测：`meta.json` 和 `dataset.json`（555 KB）约 2 秒下完，内容和仓库一致；缓存刷新接口可用。GitHub 的 raw 地址下载数据集 40 秒超时，所以没有用它。**手机上能不能访问没验证** |
| 数据提交后刷新 jsDelivr 缓存那一步 | **没验证**：要等第一次数据提交（当晚） |
| 编译、真机预览 | 通过（2026-11-30）：`preview` 生成的二维码，说明微信服务器端编译通过。手机上的排版效果**还没有人工看过**，等你在真机上确认 |
| miniprogram-ci 上传 / 预览脚本 | 通过（2026-11-30）：`preview` 生成二维码；`upload` 上传了开发版本 2026.11.30-1847、2026.11.30-1848 |
| 设为体验版、体验版真机 | **没验证**：要你在小程序后台操作 |
| EdgeOne 域名在手机上能否访问 | **没验证**：取决于绑定的域名和可用区 |
