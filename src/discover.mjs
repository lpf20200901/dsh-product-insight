/**
 * 工作区 → 项目清单。**只读文件系统，不改任何东西**。
 *
 * 两路发现（任一路命中就是一个项目）：
 *   ① `<工作区>/<metricsDir>/<项目>/history.jsonl`  —— 有指标快照
 *   ② `<工作区>/<项目>/docs/product/flow.json`      —— 有产品流程
 * 两路按"项目名"合并，缺哪一路就在视图里明确标"未接入"，**不留白、不补 0**。
 */

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_METRICS_DIR = 'metrics';
export const DEFAULT_FLOW_FILE = 'docs/product/flow.json';

/** 一个版本目录里应有的五份文档（顺序 = 交付顺序）。 */
export const RELEASE_DOCS = [
  { key: 'proposal', file: '01-变更说明.md' },
  { key: 'design', file: '02-设计与决策.md' },
  { key: 'verify', file: '03-测试与验收.md' },
  { key: 'release', file: '04-发布记录.md' },
  { key: 'retro', file: '05-复盘.md' },
];

export const STAGE_LABELS = {
  propose: '提案',
  design: '设计',
  build: '开发',
  verify: '验收',
  release: '发布',
  retro: '复盘',
  released: '已发布',
  unknown: '未知',
};

export function readJsonSafe(filePath) {
  try {
    return { ok: true, data: JSON.parse(fs.readFileSync(filePath, 'utf8')), error: null };
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: false, data: null, error: '文件不存在' };
    return { ok: false, data: null, error: `解析失败：${error?.message ?? String(error)}` };
  }
}

export function exists(filePath) {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

export function statIsDir(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** 读目录下的子目录名；目录不存在返回空数组（永不抛）。 */
export function listDirs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** 把 flow.json 里"只记未通过项"的 gates 归一成数组。 */
export function normalizeGates(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw).map(([name, value]) => {
    const missing = Array.isArray(value?.missing)
      ? value.missing.filter((item) => typeof item === 'string' && item.trim())
      : typeof value?.missing === 'string' && value.missing.trim()
        ? [value.missing]
        : [];
    return {
      name,
      passed: value?.passed !== false && missing.length === 0,
      missing,
    };
  });
}

function scanDocs(flowPath, flowData) {
  const base = path.dirname(flowPath);
  const top = {
    vision: exists(path.join(base, 'vision.md')),
    backlog: exists(path.join(base, 'backlog.md')),
    decisions: exists(path.join(base, 'DECISIONS.md')),
  };
  const releasesDir = path.join(base, 'releases');
  const versions = listDirs(releasesDir).map((version) => {
    const dir = path.join(releasesDir, version);
    const files = {};
    for (const doc of RELEASE_DOCS) files[doc.key] = exists(path.join(dir, doc.file));
    return { version, files };
  });
  const current = typeof flowData?.current === 'string' ? flowData.current : null;
  const currentRelease = versions.find((item) => item.version === current) ?? null;
  const releaseKeys = currentRelease ? RELEASE_DOCS.map((doc) => doc.key) : [];
  const have = Object.values(top).filter(Boolean).length + releaseKeys.filter((key) => currentRelease?.files[key]).length;
  const total = 3 + (currentRelease ? RELEASE_DOCS.length : 0);
  return { ...top, releases: versions, currentRelease, complete: { have, total } };
}

function normalizeProject({ name, workspace, flowPath, metricsPath, projectPath }) {
  const flow = flowPath ? readJsonSafe(flowPath) : { ok: false, data: null, error: '没有 flow.json' };
  const project = projectPath ? readJsonSafe(projectPath) : { ok: false, data: null, error: '没有 project.json' };
  const flowData = flow.ok && flow.data && typeof flow.data === 'object' ? flow.data : null;
  const projectData = project.ok && project.data && typeof project.data === 'object' ? project.data : null;
  const gates = normalizeGates(flowData?.gates);
  const stage = typeof flowData?.stage === 'string' ? flowData.stage : null;
  // 项目根：`<工作区>/<项目名>` 真的存在才算（指标目录的 slug 不一定等于本地目录名）。
  // 本地采集（git / 发布文档）与接入向导都靠它定位，所以在这里统一算一次。
  const dir = workspace && exists(path.join(workspace, name)) && statIsDir(path.join(workspace, name))
    ? path.join(workspace, name)
    : null;
  return {
    name,
    title: typeof projectData?.title === 'string' && projectData.title.trim()
      ? projectData.title.trim()
      : typeof flowData?.project === 'string' && flowData.project.trim()
        ? flowData.project.trim()
        : name,
    dir,
    workspace,
    flowPath: flowPath ?? null,
    flowOk: flow.ok,
    flowError: flow.ok ? null : flow.error,
    flow: flowData,
    stage,
    stageLabel: STAGE_LABELS[stage] ?? STAGE_LABELS.unknown,
    current: typeof flowData?.current === 'string' ? flowData.current : null,
    updatedAt: typeof flowData?.updatedAt === 'string' ? flowData.updatedAt : null,
    gates,
    openGates: gates.filter((gate) => !gate.passed),
    projectPath: projectPath ?? null,
    project: projectData,
    projectError: project.ok ? null : project.error,
    metricsPath: metricsPath ?? null,
    historyPath: metricsPath ? path.join(metricsPath, 'history.jsonl') : null,
    docs: flowPath ? scanDocs(flowPath, flowData) : null,
  };
}

/**
 * @param {{workspaces?: string[], metricsDir?: string, flowFile?: string}} options
 * @returns {Array<object>} 按项目名排序
 */
export function discoverProjects(options = {}) {
  const metricsName = typeof options.metricsDir === 'string' && options.metricsDir.trim() ? options.metricsDir.trim() : DEFAULT_METRICS_DIR;
  const flowRel = typeof options.flowFile === 'string' && options.flowFile.trim() ? options.flowFile.trim() : DEFAULT_FLOW_FILE;
  const workspaces = Array.isArray(options.workspaces) ? options.workspaces : [];
  const found = new Map();

  for (const rawWorkspace of workspaces) {
    if (typeof rawWorkspace !== 'string' || !rawWorkspace.trim()) continue;
    const workspace = path.resolve(rawWorkspace.trim());

    // ① 有指标快照、或至少配了 project.json（还没采到第一行）的项目
    const metricsRoot = path.join(workspace, metricsName);
    for (const name of listDirs(metricsRoot)) {
      const metricsPath = path.join(metricsRoot, name);
      const hasHistory = exists(path.join(metricsPath, 'history.jsonl'));
      const hasConfig = exists(path.join(metricsPath, 'project.json'));
      // 只有 project.json、没有 history.jsonl = "配好了但一次都没采成"（2026-12-07 实测：
      // 这种项目原先被直接跳过 → historyPath 为 null → 采集成功后也不落盘，永远没有第一行）
      if (!hasHistory && !hasConfig) continue;
      const projectPath = hasConfig ? path.join(metricsPath, 'project.json') : null;
      if (!found.has(name)) found.set(name, { name, workspace, metricsPath, flowPath: null, projectPath });
      else {
        const entry = found.get(name);
        entry.metricsPath = metricsPath;
        if (!entry.projectPath) entry.projectPath = projectPath;
      }
    }

    // ② 有产品流程的项目
    for (const name of listDirs(workspace)) {
      const flowPath = path.join(workspace, name, flowRel);
      if (!exists(flowPath)) continue;
      const projectPath = path.join(workspace, metricsName, name, 'project.json');
      const existing = found.get(name);
      if (existing) {
        existing.flowPath = flowPath;
        existing.projectPath = exists(projectPath) ? projectPath : null;
      } else {
        found.set(name, { name, workspace, metricsPath: null, flowPath, projectPath: exists(projectPath) ? projectPath : null });
      }
    }
  }

  return Array.from(found.values())
    .map(normalizeProject)
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
}
