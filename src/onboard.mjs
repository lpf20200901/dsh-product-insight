/**
 * **接入向导**：扫描工作区里"还没接进面板"的项目，并帮它们生成缺的那份文件。
 *
 * 两个界面各自的准入条件（这是真实的两套，不是重复）：
 *   · dsh-product-flow  认 `<项目>/docs/product/flow.json`（有它才出现在进度页签）
 *   · dsh-product-insight 认 `metrics/<项目>/project.json` 或 `history.jsonl`（有它才采指标）
 * 所以"接入"= 在两个位置各建一份文件。这里只做**生成最小的、可用的**那一份，
 * 不猜版本号、不猜阶段 —— 猜出来的状态比没有状态更误导人。
 *
 * 纪律：
 *   · 只写 `metrics/<项目>/project.json` 与 `<项目>/docs/product/flow.json` 两个位置，
 *     且**目标已存在就拒绝**（绝不覆盖人写的东西）；
 *   · 项目名必须是工作区里真实存在的目录（正则 + scan 结果双重校验，防路径穿越）；
 *   · 不联网：能推的字段只从 `package.json` 推（name / repository）。
 */

import fs from 'node:fs';
import path from 'node:path';

import { listDirs, exists } from './discover.mjs';

export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.dbg',
  '.tmp-registry',
  '.tmp-sidebar',
  'dist',
  'build',
  '__pycache__',
  'metrics',
]);

export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const FLOW_TEMPLATE_STAGES = ['propose', 'design', 'build', 'verify', 'release', 'retro'];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * `metricsDir` 可以是相对工作区的（默认 `metrics`），也可以是绝对路径（真机验证时踩过：
 * 绝对路径经 `path.join` 会拼成一个不存在的 `<工作区>\D:\...`，于是"已有采集配置"全被判成没有）。
 */
function resolveMetricsRoot(workspace, metricsDir) {
  const raw = typeof metricsDir === 'string' && metricsDir.trim() ? metricsDir.trim() : 'metrics';
  return path.isAbsolute(raw) ? path.normalize(raw) : path.join(workspace, raw);
}

/** 从 package.json 的 repository 里认出 GitHub 仓库；认不出就返回 null，不瞎猜。 */
export function githubOf(pkg) {
  const raw = pkg?.repository;
  const url = typeof raw === 'string' ? raw : typeof raw?.url === 'string' ? raw.url : '';
  if (!url) return null;
  const match = /github\.com[:/]([^/]+)\/([^/#?]+?)(?:\.git)?(?:[?#].*)?$/.exec(url.trim());
  if (!match) return null;
  return `${match[1]}/${match[2]}`;
}

function candidateOf(workspace, name, { metricsDir, flowFile }) {
  const dir = path.join(workspace, name);
  const pkg = readJson(path.join(dir, 'package.json'));
  if (!pkg) return null;
  const metricsPath = path.join(resolveMetricsRoot(workspace, metricsDir), name);
  const hasMetrics = exists(path.join(metricsPath, 'project.json')) || exists(path.join(metricsPath, 'history.jsonl'));
  const hasFlow = exists(path.join(dir, flowFile));
  if (hasMetrics && hasFlow) return null;
  const missing = [];
  if (!hasFlow) missing.push('flow');
  if (!hasMetrics) missing.push('metrics');
  return {
    name,
    workspace,
    dir,
    title: typeof pkg.name === 'string' && pkg.name.trim() ? pkg.name.trim() : name,
    version: typeof pkg.version === 'string' ? pkg.version : null,
    github: githubOf(pkg),
    npm: typeof pkg.name === 'string' && pkg.name.trim() ? pkg.name.trim() : null,
    hasMetrics,
    hasFlow,
    missing,
  };
}

/**
 * 列"还没接进面板"的项目：有 `package.json`、但缺 flow.json 或 metrics 配置。
 * 只扫工作区下一层（项目都在这一层），跳过隐藏目录与已知非项目目录。
 */
export function scanCandidates({ workspaces = [], metricsDir = 'metrics', flowFile = 'docs/product/flow.json' } = {}) {
  const found = [];
  const seen = new Set();
  for (const raw of workspaces) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const workspace = path.resolve(raw.trim());
    for (const name of listDirs(workspace)) {
      if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
      const key = `${workspace}\u0000${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const candidate = candidateOf(workspace, name, { metricsDir, flowFile });
      if (candidate) found.push(candidate);
    }
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 从 scan 结果里找项目；找不到就返回 null（写操作必须先过这一步，名字不能凭空拼路径）。 */
export function findCandidate(name, options = {}) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return null;
  return scanCandidates(options).find((item) => item.name === name) ?? null;
}

/**
 * 只按"名字 + 工作区里真实存在且有 package.json 的目录"定位项目。
 *
 * 写文件用它而不是 findCandidate：项目一旦两处都补齐就不再是"候选"，
 * 但"已存在 → 拒绝"这个回答仍必须给得出来（`exists` 与 `not-found` 是两回事）。
 */
function resolveProjectDir(name, options = {}) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return null;
  for (const raw of options.workspaces ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const workspace = path.resolve(raw.trim());
    const dir = path.join(workspace, name);
    if (exists(path.join(dir, 'package.json'))) return { workspace, dir };
  }
  return null;
}

/**
 * 生成 `metrics/<项目>/project.json`（字段只从 package.json 推得出来的部分）。
 * 目标已存在 → `{ok:false, reason:'exists'}`，绝不覆盖。
 */
export function writeProjectJson(name, options = {}) {
  const target = resolveProjectDir(name, options);
  if (!target) return { ok: false, reason: 'not-found', message: '工作区里没有这个项目的目录或 package.json' };
  const metricsPath = path.join(resolveMetricsRoot(target.workspace, options.metricsDir), name);
  const file = path.join(metricsPath, 'project.json');
  if (exists(file)) return { ok: false, reason: 'exists', file, message: 'project.json 已经存在，不覆盖' };
  const pkg = readJson(path.join(target.dir, 'package.json')) ?? {};
  const data = { title: typeof pkg.name === 'string' && pkg.name.trim() ? pkg.name.trim() : name };
  const github = githubOf(pkg);
  if (github) data.github = github;
  if (typeof pkg.name === 'string' && pkg.name.trim()) data.npm = pkg.name.trim();
  fs.mkdirSync(metricsPath, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return { ok: true, file, data, wrote: ['metrics'] };
}

/** 生成 `<项目>/docs/product/flow.json` 最小模板（stage 只能是 idle：这里不替人判断进度）。 */
export function writeFlowJson(name, options = {}, now = new Date()) {
  const target = resolveProjectDir(name, options);
  if (!target) return { ok: false, reason: 'not-found', message: '工作区里没有这个项目的目录或 package.json' };
  const file = path.join(target.dir, options.flowFile ?? 'docs/product/flow.json');
  if (exists(file)) return { ok: false, reason: 'exists', file, message: 'flow.json 已经存在，不覆盖' };
  const data = {
    schema: 'product-flow/v0',
    project: name,
    current: null,
    stage: 'idle',
    stages: FLOW_TEMPLATE_STAGES,
    gates: {},
    history: [],
    updatedAt: now.toISOString().slice(0, 10),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return { ok: true, file, data, wrote: ['flow'] };
}

/**
 * 一次补两处：先建 flow.json（两个界面都能看见它），再建 project.json（开始采指标）。
 * 已存在的部分跳过，返回逐项结果 —— 面板据此告诉人"哪些建好了、哪些本来就有"。
 */
export function onboard(name, options = {}, now = new Date()) {
  const candidate = findCandidate(name, options);
  if (!candidate) return { ok: false, reason: 'not-found', message: '工作区里没有这个项目的目录或 package.json' };
  const only = options.only === 'flow' || options.only === 'metrics' ? options.only : null;
  const steps = [];
  if (!candidate.hasFlow && (!only || only === 'flow')) steps.push({ what: 'flow', ...writeFlowJson(name, options, now) });
  if (!candidate.hasMetrics && (!only || only === 'metrics')) steps.push({ what: 'metrics', ...writeProjectJson(name, options) });
  const wrote = steps.filter((step) => step.ok).map((step) => step.what);
  const failed = steps.filter((step) => !step.ok);
  return {
    ok: wrote.length > 0 || steps.length === 0,
    name,
    wrote,
    steps,
    error: failed.length ? failed.map((step) => `${step.what}: ${step.message ?? step.reason}`).join('；') : null,
  };
}
