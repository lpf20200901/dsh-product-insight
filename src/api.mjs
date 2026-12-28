/**
 * 宿主路由 + 视图模型。
 *
 * 数据来源只有文件与内存里的采集状态，**不在这里发任何网络请求**
 * （联网只发生在 `collect/`，由定时器或「立即采集」触发）。
 *
 * 路由出口顺序与 `dsh-product-flow` / `dsh-memory-delta` 保持一致：
 * 来源不合 → 403；非 POST → 405；body 不是 JSON → 400；body 过大 → 413；其余 → 200；
 * 任何意外 → 500（永远回一条可读 JSON，不给断连接）。
 */

import path from 'node:path';
import { discoverProjects, STAGE_LABELS } from './discover.mjs';
import { scanCandidates } from './onboard.mjs';
import { readHistory, latestPerDate, countForeignRows, downloadsOf, lastSnapshot } from './read-snapshot.mjs';
import { evaluateChannels, displayVersion } from './consistency.mjs';
import { evaluateIntegrity } from './integrity.mjs';
import { readProductDoc } from './doc-file.mjs';

export const STATE_PATH = '/dsh-product-insight/state';
export const REFRESH_PATH = '/dsh-product-insight/refresh';
export const ONBOARD_PATH = '/dsh-product-insight/onboard';
export const DOC_PATH = '/dsh-product-insight/doc';

function sumDownloads(row) {
  const downloads = downloadsOf(row);
  const values = Object.values(downloads);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

function trendOf(rows, limit) {
  const points = rows.slice(-limit).map((row) => ({
    date: row.date,
    total: sumDownloads(row),
    stars: Number.isFinite(row.github?.stars) ? row.github.stars : null,
    npm: Number.isFinite(row.npm?.lastWeek) ? row.npm.lastWeek : null,
  }));
  return points.map((point, index) => ({
    ...point,
    delta: index > 0 && Number.isFinite(point.total) && Number.isFinite(points[index - 1].total)
      ? point.total - points[index - 1].total
      : null,
  }));
}

function channelsOf(project, rows) {
  const last = lastSnapshot(rows);
  const localVersions = project.docs?.releases?.map((item) => item.version) ?? [];
  const marketConfigured = Boolean(project.project?.marketUrl || project.project?.github || last?.market?.entryUrl);
  if (!last) return evaluateChannels({ localVersions, current: project.current, marketConfigured, marketPin: null });
  const npm = last.npm ?? null;
  return evaluateChannels({
    githubTags: Object.keys(last.releases ?? {}),
    giteeTags: Object.keys(last.giteeReleases ?? {}),
    npmVersions: Array.isArray(npm?.versions) && npm.versions.length ? npm.versions : npm?.version ? [npm.version] : [],
    npmVersion: npm?.version ?? null,
    marketPin: last.market?.pin ?? null,
    marketConfigured,
    localVersions,
    current: project.current,
    downloads: downloadsOf(last),
  });
}

async function projectState(project, options) {
  const history = project.historyPath
    ? await readHistory(project.historyPath)
    : { ok: false, rows: [], error: '没有 metrics 目录', truncated: false, size: 0 };
  const rows = latestPerDate(history.rows, { preferProject: true });
  const channels = channelsOf(project, rows);
  const last = lastSnapshot(rows);
  // 发布完整性：复用同一份快照字段，不额外请求（见 src/integrity.mjs 的两个真实事故）
  const integrity = evaluateIntegrity({
    latest: channels.latestRow?.tag ?? channels.latest ?? null,
    releases: last?.releases ?? null,
    npm: last?.npm ?? null,
    giteeReleases: last?.giteeReleases ?? null,
    marketPin: last?.market?.pin ?? null,
  });
  const previous = rows.length > 1 ? rows[rows.length - 2] : null;
  const total = last ? sumDownloads(last) : null;
  const totalPrev = previous ? sumDownloads(previous) : null;

  return {
    name: project.name,
    title: project.title,
    workspace: project.workspace,
    stage: project.stage,
    stageLabel: project.stageLabel,
    current: project.current,
    updatedAt: project.updatedAt,
    openGates: project.openGates,
    docs: project.docs,
    flow: { ok: project.flowOk, error: project.flowError, hasProject: Boolean(project.project) },
    history: {
      ok: history.ok && rows.length > 0,
      error: history.ok ? null : history.error,
      rows: rows.length,
      truncated: history.truncated,
      foreignRows: countForeignRows(history.rows),
      lastDate: last?.date ?? null,
      lastTs: last?.ts ?? null,
      errors: Array.isArray(last?.errors) ? last.errors : [],
    },
    kpi: {
      totalDownloads: total,
      totalDelta: Number.isFinite(total) && Number.isFinite(totalPrev) ? total - totalPrev : null,
      latestVersion: channels.latestRow?.displayTag ?? (project.current ? displayVersion(String(project.current).replace(/^v/, '')) : null),
      latestStatus: channels.latestRow
        ? { tone: channels.latestRow.tone, label: channels.latestRow.label, note: channels.latestRow.note }
        : null,
      stars: Number.isFinite(last?.github?.stars) ? last.github.stars : null,
      npmLastWeek: Number.isFinite(last?.npm?.lastWeek) ? last.npm.lastWeek : null,
      firstDate: rows[0]?.date ?? null,
    },
    channels: {
      rows: channels.rows,
      latest: channels.latest,
      market: channels.market,
      counts: channels.counts,
      current: channels.current,
    },
    integrity,
    trend: trendOf(rows, options.trendLimit),
  };
}

/**
 * 撞限额时面板顶部那条横幅的判定（客户端只管照着 kind 渲染）。
 * 两类可操作失败：匿名配额用尽（403 + remaining 0）与 token 失效（401）。
 * 证据可能来自两处：刚跑完的 collect.lastResults（内存里，重启就没），
 * 或上一行 history.errors（落盘、重启仍在）。两处都看。
 */
export function quotaAdviceOf(projects, collect) {
  const texts = [];
  const results = collect && Array.isArray(collect.lastResults) ? collect.lastResults : [];
  for (const item of results) {
    if (!item || !Array.isArray(item.errors)) continue;
    for (const error of item.errors) texts.push(String(error));
  }
  for (const project of Array.isArray(projects) ? projects : []) {
    const errors = project && project.history && Array.isArray(project.history.errors)
      ? project.history.errors : [];
    for (const error of errors) texts.push(String(error));
  }
  if (collect && typeof collect.lastError === 'string') texts.push(collect.lastError);
  const blob = texts.join('\n');
  if (/HTTP 401\b/.test(blob)) return { kind: 'token' };
  const match = blob.match(/匿名限额已用尽，约\s*(\d{1,2}:\d{2})\s*重置/);
  if (match) return { kind: 'quota', reset: match[1] };
  if (/匿名限额已用尽/.test(blob)) return { kind: 'quota' };
  return null;
}

/**
 * @param {{workspaces:string[], metricsDir?:string, flowFile?:string, collect?:object,
 *          now?:Date, trendLimit?:number}} options
 */
export async function buildState(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const projects = discoverProjects({
    workspaces: options.workspaces ?? [],
    metricsDir: options.metricsDir,
    flowFile: options.flowFile,
  });
  const states = [];
  for (const project of projects) {
    try {
      states.push(await projectState(project, { trendLimit: options.trendLimit ?? 60 }));
    } catch (error) {
      states.push({
        name: project.name,
        title: project.title,
        error: `聚合失败：${error?.message ?? String(error)}`,
      });
    }
  }
  return {
    ok: true,
    generatedAt: now.toISOString(),
    workspaces: options.workspaces ?? [],
    collect: options.collect ?? null,
    advice: quotaAdviceOf(states, options.collect),
    projectsRoot: options.workspaces?.[0] ?? null,
    // 接入向导：有 package.json、但还缺 flow.json 或 metrics 配置的项目。
    // 放在 /state 里而不是单独一条路由：面板第一屏就要能直接给"怎么接"的入口。
    candidates: scanCandidates({
      workspaces: options.workspaces ?? [],
      metricsDir: options.metricsDir,
      flowFile: options.flowFile,
    }),
    projects: states,
  };
}

/* --------------------------------------------------------------- 采集结果摘要 */

/**
 * 把一次采集的逐项目结果压成面板能看的小结构：
 * 只留「哪个项目、成没成、跳没跳、错在哪」，不把整行行情数据塞进 /state。
 */
export function compactResults(results) {
  if (!Array.isArray(results)) return [];
  return results.map((item) => {
    const errors = Array.isArray(item?.errors) ? item.errors.map((error) => String(error)) : [];
    return {
      name: typeof item?.name === 'string' ? item.name : '未知项目',
      ok: item?.ok === true,
      skipped: item?.skipped === true,
      errors: errors.slice(0, 5),
    };
  });
}

/* ------------------------------------------------------------------ 路由 */

function writeJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

/** 只认本机回环来源（面板与宿主在同一台机器上）。 */
export function isLoopbackRequest(req) {
  const address = req?.socket?.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

async function readJsonBody(req, res, limitBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      writeJson(res, 413, { ok: false, error: '请求体过大' });
      return null;
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    writeJson(res, 400, { ok: false, error: '请求体不是 JSON' });
    return null;
  }
}

function guarded(handler) {
  return {
    kind: 'exact',
    // DSH >= 0.2.3 的路由准入：宿主要求会话凭据并做来源检查，不再只靠 handler 自查。
    auth: 'required',
    path: handler.path,
    async handler(req, res) {
      try {
        if (!isLoopbackRequest(req)) return writeJson(res, 403, { ok: false, error: '只允许本机访问' });
        if (req.method !== 'POST') return writeJson(res, 405, { ok: false, error: '只支持 POST' });
        const body = await readJsonBody(req, res);
        if (body === null) return;
        const payload = await handler.run(body);
        writeJson(res, 200, payload);
      } catch (error) {
        writeJson(res, 500, { ok: false, error: `内部错误：${error?.message ?? String(error)}` });
      }
    },
  };
}

export function createStateRoute(stateOf) {
  return guarded({ path: STATE_PATH, run: async (body) => stateOf(body) });
}

export function createRefreshRoute(refresh) {
  return guarded({
    path: REFRESH_PATH,
    run: async (body) => {
      const projectIds = Array.isArray(body?.projectIds) ? body.projectIds.filter((id) => typeof id === 'string') : null;
      return refresh(projectIds);
    },
  });
}

/**
 * 接入向导：`{name, what?}`。
 * `what` 指定只补一处（`flow` / `metrics`），缺省两处都补（已存在的那部分自动跳过）。
 */
export function createOnboardRoute(onboard) {
  return guarded({
    path: ONBOARD_PATH,
    run: async (body) => {
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name) return { ok: false, error: '缺少 name' };
      const what = body?.what === 'flow' || body?.what === 'metrics' ? body.what : null;
      return onboard(name, { what });
    },
  });
}

/** 只读文档：`{name, file}`，file 是 docs/product 下的相对路径（见 doc-file.mjs）。 */
export function createDocRoute(docOf) {
  return guarded({
    path: DOC_PATH,
    run: async (body) => {
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name) return { ok: false, error: '缺少项目名（name）' };
      return docOf(name, body?.file);
    },
  });
}

/** 按 name 找项目再读它的 docs/product 文档；找不到项目/目录都回可读错误。 */
export function makeDocOf(deps) {
  return (name, file) => {
    const project = discoverProjects(deps).find((item) => item.name === name);
    if (!project) return { ok: false, error: '找不到项目：' + name };
    if (!project.dir) return { ok: false, error: '找不到项目目录（本地没有 ' + name + ' 这个文件夹）' };
    const result = readProductDoc(project.dir, file);
    return { ...result, name, title: project.title };
  };
}

/** 注册三条路由；`effect` 负责把 disposer 挂到插件生命周期上。 */
export function registerRoutes(webServer, handlers, effect) {
  if (!webServer || typeof webServer.register !== 'function') return [];
  const routes = [
    createStateRoute(handlers.state),
    createRefreshRoute(handlers.refresh),
    createOnboardRoute(handlers.onboard),
  ];
  if (typeof handlers.doc === 'function') routes.push(createDocRoute(handlers.doc));
  return routes.map((route, index) => {
    const dispose = typeof effect === 'function'
      ? effect(() => webServer.register(route), `dsh-product-insight: ${route.path} route`)
      : webServer.register(route);
    return { route, index, dispose };
  });
}
