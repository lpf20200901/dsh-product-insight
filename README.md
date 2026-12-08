# dsh-product-insight(产品洞察)

> 一屏看清:几个在做的产品,**哪个渠道发的是哪一版**、数据有没有跟上、流程卡在哪一步。

中文名是 **产品洞察**;包名仍是 `dsh-product-insight`。它和 [dsh-product-flow(产品进度)](https://github.com/lpf20200901/dsh-product-flow) 是两个独立插件:
`product-flow` 负责"流程走到哪一步",`product-insight` 负责"发布与数据对不对得上" —— 两者只共享文件契约(`docs/product/*`、`metrics/<项目>/history.jsonl`),互不依赖。

- 侧边栏多一个**「产品洞察」**图标:点开是一个全屏页(不是侧栏小面板)
- 三块内容:**KPI 卡**、**版本 × 渠道一致性矩阵**、**累计取件趋势**、**流程健康度**
- **只读本机文件**;联网只有定时采集,只打五个公开接口,不往外发任何数据
- 零运行时依赖,客户端是手写的零构建 bundle

![产品洞察页:一个项目的 KPI、版本 × 渠道一致性矩阵、累计取件趋势与流程健康度](assets/overview.png)

## 给谁用 · 什么场景

- **一个人同时维护几个插件/小产品**:发完版最怕的不是没发,而是「GitHub 发了、市场还钉着上一版」
- **一人公司 / 开源作者**:每天扫一眼,知道有没有哪个渠道悄悄掉队
- **发布前**:矩阵里红的那一格,就是今天的待办

不适合:想看代码复杂度/调用链(用别家)、想看 token 用量与成本(生态里已有好几款用量看板)、想要团队协作与权限。

## 兼容性

- **DSH 0.1.5-rc.1 起**(全屏页 `main` 槽 + `sidebar.panellist` 同 id 注册这两个座位是 0.1.5-rc.1 才有的)
- `engines.dsh`: `>=0.1.5-rc.1 <0.3.0-0`;`@deepseek-ai/dsh` peer 逐条线写 `^0.1.7-rc.1 || ^0.2.0-rc.1`
- 0.3.x 未验证:内核抬 minor 后要重新校 peer 范围

## 它解决什么

发一个版本要同时照顾四条渠道(GitHub Release、Gitee 发行版、npm、插件市场条目里钉的 tarball)。它们**各钉各的版本**,一旦错位,用户装到的东西和你以为的不一样 —— 我们自己在 2026-09 就踩过两次:

- 市场条目钉在 `v1.1.0`,仓库已经到 `v1.3.3`(那版还会让旧内核上的会话打不开)
- 推荐目录钉在 `#v1.0.0`,直到 10-10 才对齐

这两次都不是"忘了发",而是**没有任何一个地方把这四列并排显示出来**。这个插件就是那一张表。

## 装

```bash
# 从 npm(发布后)
dsh plugin --profile desktop add dsh-product-insight   # 社区版把 desktop 换成 web

# 或者本地目录:把仓库复制进 profile 的 node_modules,并在 cordis.patch.yml 里加
#   - insert:
#       - id: dsh-product-insight
#         ...(必须用 insert 块:裸条目只能改已存在的行,会静默不生效)
```

装上后:侧边栏出现「产品洞察」图标 → 点开就是全屏页。首装如果本地还没有快照,插件会在 5 秒后自动采一次。

## 数据从哪来(三处,都是本机文件)

| 文件 | 谁产出 | 内容 |
| --- | --- | --- |
| `<项目>/docs/product/flow.json` | 人 / 流程技能 | 阶段、当前版本、未通过的闸门 |
| `<工作区>/metrics/<项目>/history.jsonl` | **本插件的定时采集** | 每天一条快照:star、各版本取件、npm 下载、市场钉版 |
| `<工作区>/metrics/<项目>/project.json` | 人写一次 | 采集目标:`{ title, github, gitee, npm, marketUrl }` |

`project.json` 只写一次,之后采集按它去拉数据:

```json
{
  "title": "dsh-memory-delta · DSH 跨会话记忆",
  "github": "lpf20200901/dsh-memory-delta",
  "gitee": "xingluzhe/dsh-memory-delta",
  "npm": "dsh-memory-delta",
  "marketUrl": "https://raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/data/plugins/lpf20200901__dsh-memory-delta.yml"
}
```

没有 `project.json` 的项目只显示流程与本地文档,不联网、不报错。

## 采集怎么工作(插件自带的定时器,不是你任务列表里的定时任务)

- **每天一个锚点**,默认 `09:00`(`collect.at` 可改,格式 `HH:MM`)
- **首装补采**:本地没有快照 → 5 秒后立即采一次
- **重启补采**:距上次采集超过 `collect.catchUpHours`(默认 20 小时)→ 起来就补一次
- **失败不写脏行**:所有渠道都失败时**一行都不写**,旧快照原样保留;单渠道失败记进那一行的 `errors`
- **不并发**:同一时刻只跑一轮(手动"立即采集"与定时采集共用一把锁)
- 只在 DSH 运行时生效(窗口收进托盘也算在运行),所以面板永远显示「数据截至 …」

## 面板读什么

- **KPI**:累计取件(所有版本)、最新版与它的渠道状态、GitHub ★、npm 周下载
- **版本 × 渠道矩阵**:每一行是一个版本,四列分别是 GitHub / Gitee / npm / 市场,最后一列是判定
  - **红**:最新版在四个渠道上不一致(市场落后 / 市场超前)
  - **黄**:缺 Gitee 或 npm
  - **灰**:市场条目抓不到(未知)、历史版本、只在本地 `docs/product/releases/` 里(开发中)
- **趋势**:按天累计取件的面积图(纯内联 SVG)
- **流程健康度**:阶段 chip、未过闸门的缺项、每个版本目录下有几份文档
- **发布完整性**:最新版到底发出去没有 —— GitHub Release 有没有 `.tgz` 附件、npm 上有没有这版、市场钉的是不是同一版。
  两条判据来自两次真实事故:v0.1.1 的 Release 建好了但附件漏挂(市场 tarball 404)、v0.1.2 的工作流 success 但 npm 上其实没有这版(只暂存)。缺数据时显示「查不到」,不会把"没采到"当成"没发"。

## 口径(别把取件当用户)

- GitHub Release 资产的 `download_count` 是 **HTTP 取件次数**,不是用户数:CI、镜像、爬虫、重装都会计数
- 市场列读的是市场条目里**钉住的那个 tarball 版本**,不是"市场里有几个版本"
- npm 的 `0.0.0-stage` 是 staging 占位版本,会被忽略,不进矩阵
- 真要区分真人,只有 GitHub Traffic API(需要 push 权限的 token),v1 不做

## 隐私

- **不联网上报**:没有任何遥测;数据只写在你的工作区 `metrics/` 里
- **只打五个公开域名**:`api.github.com`、`gitee.com`、`registry.npmjs.org`、`api.npmjs.org`、`raw.githubusercontent.com`(全部 https、GET、只读,测试里钉死了白名单)
- **不读写工作区之外**:采集器只 append 自己项目目录下的 `history.jsonl`
- 面板不展示带用户名的绝对路径

## 测试

```bash
npm test        # 375 断言:定时 36 / 一致性 75 / 发现 47 / 快照 37 / 采集 93 / 兼容 57 / 客户端 30
```

- 测试里**禁止真实网络**:`fetch` 一律注入替身,并按域名白名单反查"没有打到意料外的地址"
- 兼容性断言可以接真 semver 跑:`DSH_SEMVER_DIR=<profile>\node_modules DSH_REQUIRE_SEMVER=1 node test/peer-range-tests.mjs`

## 不做什么(v1)

- 不做同类对照(vs 生态里其他插件的 star/下载):数据源要二次聚合,v1.1 再说
- 不读 GitHub Traffic(需要 token)、不做多工作区合并
- 不后台常驻、不开机自启:只在 DSH 运行时采集
- 不写项目文件:矩阵发现不一致不会替你改市场条目 —— 它只负责让你看见
- 不做 token / 成本 / 会话用量看板(生态里已有)

## 借鉴与致谢

- **DSH 宿主与客户端契约**:全屏页 + 侧栏图标同 id 注册的写法,参照已安装插件 `dsh-context` v0.65.0 的实现;`webServer` 路由的四个出口、`insert:` 补丁块等约定,与同作者的 `dsh-product-flow` 共用
- **开源同类**:OSSInsight(PingCAP)的"指标目录 + 仓库健康"思路、CHAOSS 的社区健康指标口径、star-history / Repobeats 的低成本可视化范式 —— 我们只借了"该看哪些数、别把取件当用户"的判断,没有复用代码
- **视觉**:全屏页的深色赛博样张来自我们自己的静态样张(`mockup/dashboard.html`)

## 许可

MIT
