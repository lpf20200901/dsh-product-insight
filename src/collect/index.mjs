/**
 * 采集编排：**串行**跑 provider、单点失败只记一条 `errors[]`、全失败不写行。
 *
 * 为什么串行：一次采集只有 6~7 个请求，串行的总耗时可接受；
 * 而并发会在别人家 API 上留下"突然一批同 IP 请求"的痕迹 —— 不值。
 * 互斥（`inflight`）保证"定时 + 手动刷新"撞车时只跑一次。
 */

import { makeProviders, hasRemote } from './providers.mjs';
import { buildRow, appendSnapshot } from './append.mjs';

let inflight = null;

async function collectOne(project, { fetchImpl, timeoutMs, now, write }) {
  if (!hasRemote(project?.project)) {
    return { name: project?.name ?? '?', ok: false, skipped: true, reason: '未配置 project.json（没有远程渠道）' };
  }
  const providers = makeProviders({ project: project.project, fetchImpl, timeoutMs });
  const errors = [];
  const collected = {};

  for (const provider of providers) {
    try {
      const data = await provider.run();
      if (data !== undefined && data !== null) collected[provider.key] = data;
    } catch (error) {
      errors.push(`${provider.key}: ${error?.message ?? String(error)}`);
    }
  }

  const keys = Object.keys(collected);
  if (keys.length === 0) {
    return { name: project.name, ok: false, errors, reason: '全部渠道都失败了，不写快照' };
  }

  const row = buildRow({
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
  return { name: project.name, ok: true, row, errors };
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
