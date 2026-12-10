# dsh-product-insight 设计记录

> 只记"为什么这么做"，实现细节看源码与 `docs/product/releases/` 下的变更说明。

## 十三、发布完整性（v0.1.1）

来由是两个真实事故，都属于「CI 全绿、东西没发出去」：

- **v0.1.1**：GitHub Release 建好了，**附件漏挂** —— 市场条目里的 `tarball:` 链接会 404；
- **v0.1.2**：发布工作流 `success`，npm 上**其实没有这版**（Trusted Publisher 只给了暂存权限，`npm publish` 只是 stage）。

这两个都可以从公开数据判出来，所以做成面板上的一节，不额外发请求（全部复用最近一次快照字段）：

| 检查 | 判据 | 红/黄/灰 |
| --- | --- | --- |
| GitHub Release | `releases[tag]` 存在，且 `hasTgz === true` | 缺 Release / 缺 `.tgz` → 红 |
| npm | `npm.versions` 含该版本，且 `dist-tags.latest` 等于该版本 | 缺版 / latest 落后 → 红 |
| Gitee | `giteeReleases[tag]` 存在 | 缺 → 黄（镜像渠道） |
| 市场 | `market.pin` 与最新版同版 | 不同 → 红 |

三个刻意的决定：

1. **版本号一律归一**（去掉 `v`）再比。快照里的 key 是原始 tag（`v1.3.5`），而一致性矩阵给的是归一后的 `1.3.5`，不归一就永远对不上 —— 第一次实现就踩了，真机把三条全判成红。
2. **缺数据报「查不到」，不报「没发」**。老快照没有 `hasTgz` 字段（只有附件总数），这时只能说"这份快照没记录附件明细"；把"没采到"当成"没发"会让面板天天吓人。
3. **不做「包体字节是否与本地一致」**：运行在用户机器上没有本地 `npm pack` 的产物可比；只在发版流程里人核一次（发布记录里写 sha256）。

## 十四、采集搬进宿主 + 手动触发 + 接入向导（v0.2.0）

来由是三条同源的问题：采集原先有一半不在插件里，用户装完也采不全。

- **本地开发进度**（版本 / tag / 分支 / 未提交改动 / 变更说明是否齐）原来由本机私有脚本 `tools/bin/dev-progress.mjs` 产出；
- **PR 与 Release 状态**原来由 `tools/bin/product-pr-status.mjs` 产出；
- 两份都靠一张**任务看板卡片**每天 09:20 去调脚本 —— 那是**会话级**机制（到点起一个会话、烧额度），
  市场用户装了插件也**没有那两个脚本**，卡片必然失败。

于是 v0.2.0 把两者搬进 `src/collect/local.mjs`，由插件自己的定时器跑。四条判据：

1. **文件契约不变**。`dev-progress.json` / `pr-status.json` 的文件名与字段与旧脚本逐字一致，
   `dsh-product-flow` 面板零改动 —— 换的是生成者，不是格式。
2. **本地采集不联网**。dev-progress 只读 git 与工作区里的 Markdown；PR/Release 只打 `api.github.com`（白名单内）。
3. **PR 清单不全靠人填**：市场条目的 PR 由采集时**自动发现** —— 去清单仓库
   （`marketUrl` 的 owner/repo）搜 `repo:<清单仓库> <项目名> in:title`，标题里带版本号的
   自动标出 `label: 插件市场`、`version: vX.Y.Z`、合并状态与 CI 检查。
   手填的 `metrics/<项目>/project.json#prs` 仍然保留，只用来补自动发现不了的
   （典型：better-sidebar 推荐目录的 PR，标题里没有版本号）；两边按 `repo + number` 去重，手填优先。
   搜索失败只记 `pr-status.json#warnings`，不影响 Release 采集。
4. **不替人判断进度**。dev-progress 只写可验证的事实（哪天提交、有哪些 tag、哪些文档在），
   `flow.json` 的 `stage` 仍由人或流程技能推进。

同一版还补了两处"人要在现场"的能力：

- **手动触发**：面板「立即采集」常显（原来只在"上次失败"时才出现 —— 用户明确要求随时能采）。
  与定时采集共用 `runExclusive` 一把锁，不会双跑。
- **接入向导**：`/state` 多返回 `candidates`（工作区里有 `package.json`、但缺 `flow.json` 或 metrics 配置的目录），
  面板顶部列出来，一键生成缺的那份（`POST /dsh-product-insight/onboard`，`{name, what?}`）。
  已存在的目标一律拒绝、名字必须是真实目录（正则 + 扫描双重校验）—— 补完立刻后台补采一轮，人点完就能在面板里看到它。

为什么生成 `flow.json` 一律 `stage: idle`：猜出来的阶段比没有阶段更误导人；
流程面板会把「没有当前版本」显示成待办，这正好是"新项目还没开始"的真实状态。

