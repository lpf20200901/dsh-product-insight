/**
 * 采集编排：**串行**跑 provider、单点失败只记一条 `errors[]`、全失败不写行。
 *
 * 一条项目要采三块，来源与"失败怎么算"都不相同：
 *   ① 本地开发进度（git / 发布文档 / 未提交改动）—— 没有网络也能采，写 `dev-progress.json`
 *   ② PR / Release 状态（`api.github.com`，清单来自 `metrics/<项目>/project.json#prs`）—— 写 `pr-status.json`
 *   ③ 市场指标（npm / GitHub / Gitee / 市场条目）—— 写 `history.jsonl`
 * ①② 搬自本机私有脚本（市场用户没有那两个脚本），③ 一直是插件自己的。
 *
 * 为什么串行：一次采集只有十几个请求，串行的总耗时可接受；
 * 而并发会在别人家 API 上留下"突然一批同 IP 请求"的痕迹 —— 不值。
 * 互斥（`inflight`）保证"定时 + 手动刷新"撞车时只跑一次。
 */

import path from 'node:path';
import fs from 'node:fs';

import { makeProviders, hasRemote } from './providers.mjs';
import { buildRow, appendSnapshot } from './append.mjs';
import { collectDevProgress, writeDevProgress, collectPrStatus, writePrStatus } from './local.mjs';

let inflight = null;

/** 指标快照目录：配置里指的路径优先，否则 `<工作区>/metrics/<项目名>`。 */
export function metricsDirOf(project, { metricsDir = 'metrics' } = {}) {
  if (project?.metricsPath) return project.metricsPath;
  if (project?.workspace) return path.join(project.workspace, metricsDir, project.name);
  return null;
}

function hasPrConfig(project) {
  // 只认 `prs`：单独查 Release 与 ③ 的 github.releases 完全重复（一次采集省一个请求）。
  return Boolean(project && typeof project === 'object' && Array.isArray(project.prs) && project.prs.length > 0);
}

function dirExists(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

async function collectOne(project, options) {
  const { fetchImpl, timeoutMs, now, write, exec, git, githubToken } = options;
  const metricsDir = metricsDirOf(project, options);
  const errors = [];
  const local = { devProgress: null, prStatus: null };

  // ① 本地开发进度：只要求项目目录存在（纯指标项目没有本地仓库，跳过）
  if (project?.dir && dirExists(project.dir)) {
    try {
      const row = collectDevProgress({ name: project.name, dir: project.dir, exec, git, now });
      if (write !== false && metricsDir) writeDevProgress(metricsDir, row);
      local.devProgress = { ok: true, stage: row.stage, version: row.version ?? null };
    } catch (error) {
      errors.push(`dev-progress: ${error?.message ?? String(error)}`);
      local.devProgress = { ok: false, error: error?.message ?? String(error) };
    }
  }

  // ③ 市场指标：没配远程渠道就跳过（但 ①② 已经采到的照常算成功）
  // 放在 ② 前面：② 的 Release 复用 ③ 已经取到的 github.releases，不再单独请求一次。
  let collected = {};
  let row = null;
  let skipped = null;
  let noSnapshotReason = null;
  let rawGithubReleases = null;
  if (!hasRemote(project?.project)) {
    skipped = '未配置 project.json（没有远程渠道）';
  } else {
    const providers = makeProviders({ project: project.project, fetchImpl, timeoutMs, githubToken });
    for (const provider of providers) {
      try {
        const data = await provider.run();
        if (data !== undefined && data !== null) collected[provider.key] = data;
      } catch (error) {
        errors.push(`${provider.key}: ${error?.message ?? String(error)}`);
      }
    }
    rawGithubReleases = providers.state?.rawGithubReleases ?? null;
    // 2026-12-14 真实事故：GitHub / Gitee 匿名配额用完（403）、npm 照常成功 →
    // 旧逻辑「任一 provider 成功就写快照」把 github/gitee 的 null 写成一行"0 下载"，
    // 面板累计取件从 3,954 塌到 0。**下载类渠道全灭时绝不写快照**，保留上一条有效数据。
    const hasDownloadChannel = ['github.repo', 'github.releases', 'gitee.repo', 'gitee.releases'].some(
      (key) => collected[key] !== undefined,
    );
    // 2026-12-18 真实事故：匿名配额 60/h 在一次 4 项目的采集里用光，排在最后的 dsh-upgrade-steward
    // 三个 GitHub provider 全 403，而 Gitee 成功（下载数恒 0）→ 「任一渠道成功」的守卫放行了
    // 一条 github 为 null 的快照，面板里它的 GitHub 数据全空。**配了 GitHub 的项目，GitHub 没采到就不写快照。**
    const needsGithub = Boolean(typeof project?.project?.github === 'string' && project.project.github.trim());
    const githubOk = collected['github.repo'] !== undefined && collected['github.releases'] !== undefined;
    const githubMissing = needsGithub && !githubOk;
    if (hasDownloadChannel && !githubMissing) {
      row = buildRow({
        name: project.name,
        errors,
        now,
        collected: {
          github: collected['github.repo'] ?? null,
          releases: collected['github.releases'] ?? null,
          gitee: collected['gitee.repo'] ?? null,
          giteeReleases: collected['gitee.releases'] ?? null,
          // 两路可能只成一路：只剩下载数时也要留着（一致性判定靠 meta 的 versions，缺了就当没有历史版本）。
          npm: collected['npm.meta'] || collected['npm.downloads']
            ? { ...(collected['npm.meta'] ?? {}), ...(collected['npm.downloads'] ?? {}) }
            : null,
          market: collected['market.pin'] ?? null,
        },
      });
      if (write !== false && project.historyPath) await appendSnapshot(project.historyPath, row);
    } else if (githubMissing && hasDownloadChannel) {
      noSnapshotReason = 'GitHub 渠道失败（多为匿名配额 403），保留上一条快照';
      errors.push(noSnapshotReason);
    } else if (Object.keys(collected).length > 0) {
      noSnapshotReason = '下载渠道全部失败（多为 GitHub/Gitee 匿名配额），保留上一条快照';
      errors.push(noSnapshotReason);
    } else {
      noSnapshotReason = '全部渠道都失败了，不写快照';
      errors.push(noSnapshotReason);
    }
  }

  // ② PR / Release 状态：必须有 project.json 里的 prs
  if (project?.project && hasPrConfig(project.project)) {
    try {
      const data = await collectPrStatus({
        name: project.name,
        project: project.project,
        fetchImpl,
        timeoutMs,
        now,
        githubToken,
        githubReleases: rawGithubReleases,
      });
      if (write !== false && metricsDir) writePrStatus(metricsDir, data);
      local.prStatus = { ok: data.errors.length === 0, errors: data.errors.slice(0, 5), prs: data.prs.length };
      if (data.errors.length) errors.push(...data.errors);
    } catch (error) {
      errors.push(`pr-status: ${error?.message ?? String(error)}`);
      local.prStatus = { ok: false, error: error?.message ?? String(error) };
    }
  }

  const localOk = Boolean(local.devProgress?.ok || local.prStatus?.ok);
  if (!row && !localOk) {
    return {
      name: project?.name ?? '?',
      ok: false,
      skipped: Boolean(skipped),
      reason: skipped ?? noSnapshotReason ?? '全部渠道都失败了，不写快照',
      errors,
      local,
    };
  }

  return {
    name: project.name,
    ok: true,
    row,
    errors,
    local,
  };
}

/** 采一批项目；单个失败不抛，结果逐项返回。 */
export async function collectProjects(projects, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const results = [];
  for (const project of projects ?? []) {
    try {
      results.push(await collectOne(project, { ...options, now }));
    } catch (error) {
      results.push({ name: project?.name ?? '?', ok: false, reason: `采集异常：${error?.message ?? String(error)}` });
    }
  }
  return { ranAt: now.toISOString(), results };
}

/** 互斥包装：正在跑就复用同一个 Promise，绝不起两路。 */
export function runExclusive(task) {
  if (inflight) return inflight;
  inflight = Promise.resolve()
    .then(task)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function isCollecting() {
  return inflight !== null;
}
