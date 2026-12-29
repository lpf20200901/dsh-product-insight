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

- **DSH >= 0.2.3**（只设下限、不设上界）：`engines.dsh` 与 `@deepseek-ai/dsh` peer 都写 `>=0.2.3`；
  0.2.3 起宿主对 HTTP 路由做准入（来源检查 + 会话凭据），本插件的 state / refresh / onboard / doc 四条路由都声明 `auth: 'required'`
- 0.1.5–0.2.2 不再是承诺线（那些版本的宿主没有 `auth` 路由准入）
- **DSH 0.4.0-rc.1 已适配**：`Workspace` 不再带 `path` / `root`，工作区目录改从
  `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 解析（旧形状继续兜底）
- 0.3.0-rc.4 与 0.4.0-rc.1 真机验证过；其它 0.3.x / 0.4.x / 1.0 未逐个真机验证：开放上界只是"不挡路"，内核真抬版本时要重新核行为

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

## 数据从哪来(五处,都是本机文件)

| 文件 | 谁产出 | 内容 |
| --- | --- | --- |
| `<项目>/docs/product/flow.json` | 人 / 流程技能 | 阶段、当前版本、未通过的闸门 |
| `<工作区>/metrics/<项目>/history.jsonl` | **本插件的定时采集** | 每天一条快照:star、各版本取件、npm 下载、市场钉版 |
| `<工作区>/metrics/<项目>/project.json` | 人写一次（或面板「接入」一键生成） | 采集目标:`{ title, github, gitee, npm, marketUrl, prs? }` |
| `<工作区>/metrics/<项目>/dev-progress.json` | **本插件的定时采集**(本地 git) | 版本、最新 tag、分支/HEAD、未提交改动、变更说明与发布记录是否齐全 |
| `<工作区>/metrics/<项目>/pr-status.json` | **本插件的定时采集**(GitHub API) | 市场条目 PR(自动发现,带版本号)+ `project.json#prs` 手填的 PR:合并状态、CI 检查、最新 Release |

后两份是给 [dsh-product-flow](https://github.com/lpf20200901/dsh-product-flow) 面板用的，文件名与字段和它的旧脚本逐字一致，**换了生成者，面板不用改**。

`project.json` 只写一次,之后采集按它去拉数据:

```json
{
  "title": "dsh-memory-delta · DSH 跨会话记忆",
  "github": "lpf20200901/dsh-memory-delta",
  "gitee": "xingluzhe/dsh-memory-delta",
  "npm": "dsh-memory-delta",
  "marketUrl": "https://raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/data/plugins/lpf20200901__dsh-memory-delta.yml",
  "prs": [
    { "label": "推荐目录", "repo": "omdsh-dev/dsh-better-sidebar", "number": 723, "version": "1.3.3" }
  ]
}
```

**市场条目的 PR 不用手填**:采集时会去清单仓库(`marketUrl` 所在仓库)搜标题里带项目名与版本号的 PR,
自动并进 `pr-status.json`。`prs` 只用来补自动发现不了的 —— 比如 better-sidebar 推荐目录的 PR,
标题里没有版本号。

没有 `project.json` 的项目只显示流程与本地文档,不联网、不报错。

## 采集怎么工作(插件自带的定时器,不是你任务列表里的定时任务)

每轮采集按顺序做三件事,任何一件失败都不影响其余两件:

1. **本地开发进度**(不联网):对配置了工作区目录的项目跑 `git status / tag / log`,看变更说明与发布记录齐不齐 → `dev-progress.json`
2. **PR / Release 状态**(只打 `api.github.com`):自动搜市场清单仓库里标题带版本号的 PR,再加上 `project.json#prs` 手填的,查合并状态与 CI 检查 → `pr-status.json`
3. **渠道指标**(只打五个公开接口):star、各版本取件、npm 下载、市场条目钉的版本 → `history.jsonl`

其余规则:

- **每天一个锚点**,默认 `09:00`(`collect.at` 可改,格式 `HH:MM`)
- **手动随时采**:面板右上角「立即采集」常显,点一下就跑一轮(和定时采集共用一把锁,不会双跑)
- **首装补采**:本地没有快照 → 5 秒后立即采一次
- **重启补采**:距上次采集超过 `collect.catchUpHours`(默认 20 小时)→ 起来就补一次
- **失败不写脏行**:所有渠道都失败时**一行都不写**,旧快照原样保留;单渠道失败记进那一行的 `errors`
- **不并发**:同一时刻只跑一轮
- 只在 DSH 运行时生效(窗口收进托盘也算在运行),所以面板永远显示「数据截至 …」

### GitHub 的匿名限额与可选 token

GitHub 的 REST API 不登录时**按 IP 每小时 60 次**;带 token 是 5,000 次/小时。本插件**默认不配 token 也能用**:
市场条目先走 `raw.githubusercontent.com`(不计配额),PR 状态里的 Release 复用同一轮已经取过的列表,
一轮 4 个项目约 26 次 GitHub 调用。

如果还是撞到 403(错误里会写「匿名限额已用尽,约 HH:MM 重置」),可以配一个**只读 token**:

- 在 `cordis.patch.yml` 的插件配置里加 `githubToken: <token>`,或
- 设环境变量 `GITHUB_TOKEN` / `GH_TOKEN`(显式配置优先)

token 只要能读公开仓库就行(fine-grained、0 权限也可以)。**不要把它写进仓库,也不要发到聊天里。**

撞限额时面板顶部会直接出一条横幅（不用翻文档）：写明是匿名额度用完了（附预计恢复时间）还是 token 失效了(HTTP 401)，
带「复制给模型处理」与「怎么配」两个按钮 —— 前者复制一句能直接粘给模型的话，后者展开上面这三步。
页脚还有一行「GitHub 匿名限额 60/小时」的小字，排查时能直接看到阈值。

## 接入工作区里的新项目

面板顶部会列出「**可接入的项目**」:工作区里任何一个有 `package.json`、但还没进面板的目录。每一行给两个按钮:

| 按钮 | 建什么 | 结果 |
| --- | --- | --- |
| 建 `flow.json` | `<项目>/docs/product/flow.json` 最小模板(`stage: idle`，**不替你猜进度**) | 产品流程的进度页签能看见它 |
| 建 `project.json` | `metrics/<项目>/project.json`(只从 `package.json` 推 title / github / npm) | 开始采指标;点完立刻在后台补采一次 |

两条纪律:目标文件**已存在就拒绝**(绝不覆盖人写的东西);项目名必须是工作区里真实存在的目录(防路径穿越)。
不想用面板也行 —— 照着上面的例子手写两个文件,效果一样。

## 面板读什么

- **KPI**:累计取件(所有版本)、最新版与它的渠道状态、GitHub ★、npm 周下载
- **版本 × 渠道矩阵**:每一行是一个版本,四列分别是 GitHub / Gitee / npm / 市场,最后一列是判定
  - **红**:最新版在四个渠道上不一致(市场落后 / 市场超前)
  - **黄**:缺 Gitee 或 npm
  - **灰**:市场条目抓不到(未知)、历史版本、只在本地 `docs/product/releases/` 里(开发中)
- **趋势**:按天累计取件的面积图(纯内联 SVG)
- **流程健康度**:阶段 chip、未过闸门的缺项、每个版本目录下有几份文档
- **版本文档**:版本表「文档」列的 `文档 N` 打开该版本的只读文档弹层，默认 Markdown 阅读模式，可切「源码」看原始文本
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
npm test        # 586 断言:定时 62 / 一致性 75 / 完整性 28 / 发现 51 / 快照 47 / 采集 93 / 接口 27 / 本地采集 64 / 接入 57 / 兼容 46 / 客户端 36
```

- 测试里**禁止真实网络**:`fetch` 一律注入替身,并按域名白名单反查"没有打到意料外的地址"
- 兼容性断言可以接真 semver 跑:`DSH_SEMVER_DIR=<profile>\node_modules DSH_REQUIRE_SEMVER=1 node test/peer-range-tests.mjs`

## 不做什么(v1)

- 不做同类对照(vs 生态里其他插件的 star/下载):数据源要二次聚合,v1.1 再说
- 不读 GitHub Traffic(需要 token)、不做多工作区合并
- 不后台常驻、不开机自启:只在 DSH 运行时采集
- 不写项目文件:矩阵发现不一致不会替你改市场条目 —— 它只负责让你看见
- 不替你判断进度:「接入」生成的 `flow.json` 一律 `stage: idle`,阶段只能由人或流程技能推进
- 不做 token / 成本 / 会话用量看板(生态里已有)

## 借鉴与致谢

- **DSH 宿主与客户端契约**:全屏页 + 侧栏图标同 id 注册的写法,参照已安装插件 `dsh-context` v0.65.0 的实现;`webServer` 路由的四个出口、`insert:` 补丁块等约定,与同作者的 `dsh-product-flow` 共用
- **开源同类**:OSSInsight(PingCAP)的"指标目录 + 仓库健康"思路、CHAOSS 的社区健康指标口径、star-history / Repobeats 的低成本可视化范式 —— 我们只借了"该看哪些数、别把取件当用户"的判断,没有复用代码
- **视觉**:全屏页的深色赛博样张来自我们自己的静态样张(`mockup/dashboard.html`)

## 许可

MIT
