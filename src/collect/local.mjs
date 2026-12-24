/**
 * **本地采集层**：开发进度（git / 文档 / 未提交改动）与 PR / Release 状态。
 *
 * 这两块原来由本机私有脚本 `tools/bin/dev-progress.mjs` 与 `tools/bin/product-pr-status.mjs`
 * 产出，再靠一张「任务看板」卡片每天 09:20 调它们。搬进宿主的意义：
 *   · 市场用户装插件时**没有**那两个脚本 —— 采集放进插件，"装完即采"才成立；
 *   · 任务看板卡片是会话级机制（到点起一个会话、烧额度），不该用来做例行采集。
 *
 * 兼容纪律：写出去的文件名与字段**与旧脚本逐字一致**（`dsh-product-flow` 面板只认它们），
 * 所以这一步对用户是完全无感的 —— 文件还是那两个，只是生成者换了。
 *
 * 依赖注入：`exec` 与 `fetchImpl` 都可替换，测试里不碰真 git、不发真请求。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { getJson } from './providers.mjs';

export const DEV_PROGRESS_FILE = 'dev-progress.json';
export const DEV_PROGRESS_MD = 'dev-progress.md';
export const PR_STATUS_FILE = 'pr-status.json';
export const PR_STATUS_MD = 'pr-status.md';
export const PR_STATUS_HISTORY = 'pr-status-history.jsonl';

/**
 * 跑一个子进程并把 stdout/stderr 收回来。
 *
 * 为什么不用管道：Windows 的 workspace-write 沙箱不允许子进程用命名管道收输出
 * （spawnSync 默认 `pipe` 会 EPERM），所以把输出重定向到临时文件再读回来。
 * 宿主进程本身不受沙箱限制，但这套写法在两边都成立 —— 不给自己留"只在某种环境能跑"的坑。
 *
 * @returns {{ok:boolean,status:number|null,stdout:string,stderr:string}}
 */
export function runCommand(cwd, cmd, args, { timeoutMs = 180000 } = {}) {
  let tmp = null;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-product-insight-'));
    const outFile = path.join(tmp, 'out.txt');
    const errFile = path.join(tmp, 'err.txt');
    const outFd = fs.openSync(outFile, 'w');
    const errFd = fs.openSync(errFile, 'w');
    let result;
    try {
      result = spawnSync(cmd, args, {
        cwd,
        stdio: ['ignore', outFd, errFd],
        timeout: timeoutMs,
        windowsHide: true,
      });
    } finally {
      fs.closeSync(outFd);
      fs.closeSync(errFd);
    }
    const read = (file) => {
      try {
        return fs.readFileSync(file, 'utf8').trim();
      } catch {
        return '';
      }
    };
    return {
      ok: result?.status === 0,
      status: result?.status ?? null,
      stdout: read(outFile),
      stderr: read(errFile),
    };
  } catch (error) {
    return { ok: false, status: null, stdout: '', stderr: error?.message ?? String(error) };
  } finally {
    if (tmp) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        // 临时目录清不掉不影响结果
      }
    }
  }
}

/** Node 进程的 PATH 里不一定有 git：显式找一次，找不到再退回裸名。 */
export function findGit({ exec = runCommand } = {}) {
  const candidates = [
    process.env.GIT_PATH,
    'D:/git/Git/cmd/git.exe',
    'C:/Program Files/Git/cmd/git.exe',
    'git',
  ].filter(Boolean);
  for (const cmd of candidates) {
    const probe = exec(process.cwd(), cmd, ['--version']);
    if (probe?.ok) return cmd;
  }
  return 'git';
}

function semverParts(value) {
  const match = String(value || '').match(/(\d+)\.(\d+)\.(\d+)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function cmpSemver(a, b) {
  const x = semverParts(a);
  const y = semverParts(b);
  if (!x || !y) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (x[index] !== y[index]) return x[index] - y[index];
  }
  return 0;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function listReleaseDirs(releaseRoot) {
  const releases = [];
  let entries = [];
  try {
    entries = fs.readdirSync(releaseRoot, { withFileTypes: true });
  } catch {
    return releases; // 没有发布目录是正常状态
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    let files = [];
    try {
      files = fs.readdirSync(path.join(releaseRoot, entry.name)).filter((file) => file.toLowerCase().endsWith('.md'));
    } catch {
      files = [];
    }
    releases.push({ version: entry.name, files });
  }
  return releases;
}

/**
 * 采一个项目的本地开发进度。
 *
 * 这是**事实采集**，不是判断：不猜"做到哪一步"，只把可验证的步骤状态写出来。
 *
 * @param {{name:string, dir:string, git?:string, exec?:Function, now?:Date}} options
 */
export function collectDevProgress(options = {}) {
  const dir = options.dir;
  const name = options.name;
  const exec = typeof options.exec === 'function' ? options.exec : runCommand;
  const git = typeof options.git === 'string' && options.git ? options.git : 'git';
  const now = options.now instanceof Date ? options.now : new Date();
  const pkg = readJson(path.join(dir, 'package.json')) || {};
  const flow = readJson(path.join(dir, 'docs', 'product', 'flow.json'));
  const releaseRoot = path.join(dir, 'docs', 'product', 'releases');
  const releases = listReleaseDirs(releaseRoot).sort((a, b) => cmpSemver(b.version, a.version));

  const branch = exec(dir, git, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const head = exec(dir, git, ['rev-parse', '--short', 'HEAD']);
  const log = exec(dir, git, ['log', '-1', '--format=%cI%n%s']);
  const status = exec(dir, git, ['status', '--porcelain=v1']);
  const tags = exec(dir, git, ['tag', '--list', 'v*', '--sort=-v:refname']);
  const tagList = tags.ok ? tags.stdout.split(/\r?\n/).filter(Boolean) : [];
  const tagDateOut = exec(dir, git, ['for-each-ref', '--format=%(refname:short)%09%(creatordate:short)', 'refs/tags']);
  const tagDates = {};
  if (tagDateOut.ok) {
    for (const line of tagDateOut.stdout.split(/\r?\n/)) {
      const [tag, date] = line.split('\t');
      if (tag && date) tagDates[tag] = date;
    }
  }
  const latestTag = tagList[0] || null;
  const dirtyFiles = status.ok ? status.stdout.split(/\r?\n/).filter(Boolean).slice(0, 20) : [];
  const [lastDate, lastSubject] = log.ok ? (log.stdout.split(/\r?\n/) || []) : ['', ''];
  const version = typeof pkg.version === 'string' ? pkg.version : '';
  const releaseDocs = releases.find((item) => item.version === version) || releases[0] || null;
  const files = releaseDocs ? releaseDocs.files : [];
  const hasDesign = files.includes('01-变更说明.md');
  const hasRelease = files.includes('04-发布记录.md');
  const versionTag = version ? tagList.find((tag) => tag.replace(/^v/, '') === version) : null;
  const aheadOfTag = Boolean(version) && (!versionTag || cmpSemver(version, String(latestTag || '0.0.0').replace(/^v/, '')) > 0) && branch.ok;
  const dirty = dirtyFiles.length > 0;

  let stage = 'idle';
  if (dirty || aheadOfTag) stage = hasDesign ? 'implementing' : 'designing';
  if (aheadOfTag && hasRelease && versionTag) stage = 'released';

  const steps = [
    { id: 'design', label: '变更说明', status: hasDesign ? 'done' : aheadOfTag ? 'todo' : 'unknown' },
    { id: 'implement', label: '实现', status: dirty || aheadOfTag ? 'doing' : 'unknown' },
    // 「测试」不在这里采：跑 npm test 要分钟级，不该进每日例行采集（旧脚本也是这口径）
    { id: 'test', label: '测试', status: 'unknown' },
    { id: 'release', label: '发布', status: versionTag && hasRelease ? 'done' : 'todo' },
  ];

  const issues = [];
  if (!flow) issues.push({ text: 'docs/product/flow.json 读不到', severity: 'error', ref: path.join(dir, 'docs', 'product', 'flow.json') });
  if (dirty) issues.push({ text: `${dirtyFiles.length} 个未提交改动`, severity: 'warning', ref: dirtyFiles[0].slice(0, 80) });
  if (aheadOfTag && !hasDesign) issues.push({ text: `版本 ${version} 还没有 01-变更说明.md`, severity: 'warning', ref: releaseRoot });
  if (aheadOfTag && !versionTag) issues.push({ text: `版本 ${version} 还没有对应 tag`, severity: 'warning', ref: version });
  if (!branch.ok) issues.push({ text: '不是 git 仓库或 git 不可用', severity: 'warning', ref: dir });

  return {
    project: name,
    root: dir,
    generatedAt: now.toISOString(),
    version,
    latestTag,
    tags: tagList,
    tagDates,
    stage,
    steps,
    issues,
    tests: { ran: false, ok: null, exitCode: null },
    branch: branch.ok ? branch.stdout : null,
    head: head.ok ? head.stdout : null,
    lastCommit: lastDate ? { date: lastDate, subject: lastSubject || '' } : null,
    dirtyFiles,
    releaseDocs: releaseDocs ? { version: releaseDocs.version, files } : null,
  };
}

export function renderDevProgressMarkdown(row) {
  const lines = [];
  lines.push(`# ${row.project} 本地开发进度`);
  lines.push('');
  lines.push(`- 版本：${row.version || '—'}（最新 tag：${row.latestTag || '—'}）`);
  lines.push(`- 分支：${row.branch || '—'} @ ${row.head || '—'}`);
  lines.push(`- 阶段：${row.stage}`);
  lines.push(`- 最后提交：${row.lastCommit ? `${row.lastCommit.date} ${row.lastCommit.subject}` : '—'}`);
  lines.push('');
  lines.push('## 步骤');
  for (const step of row.steps) lines.push(`- ${step.label}：${step.status}`);
  lines.push('');
  lines.push('## 问题');
  if (row.issues.length === 0) lines.push('- 无');
  else for (const issue of row.issues) lines.push(`- [${issue.severity}] ${issue.text}`);
  lines.push('');
  lines.push(`采集于 ${row.generatedAt}`);
  return `${lines.join('\n')}\n`;
}

/** 写 `metrics/<项目>/dev-progress.{json,md}`；目录不存在就建。 */
export function writeDevProgress(metricsDir, row) {
  fs.mkdirSync(metricsDir, { recursive: true });
  const jsonPath = path.join(metricsDir, DEV_PROGRESS_FILE);
  const mdPath = path.join(metricsDir, DEV_PROGRESS_MD);
  fs.writeFileSync(jsonPath, `${JSON.stringify(row, null, 2)}\n`, 'utf8');
  fs.writeFileSync(mdPath, renderDevProgressMarkdown(row), 'utf8');
  return { jsonPath, mdPath };
}

/* ------------------------------------------------------------------ PR 状态 */

function prStatusLine(pr) {
  if (pr.merged) return '已合并';
  if (pr.state === 'closed') return '已关闭';
  return '未合并';
}

function formatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

async function githubJson(url, options) {
  return getJson(`https://api.github.com${url}`, {
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'dsh-product-insight',
      ...(options.githubToken ? { authorization: `Bearer ${options.githubToken}` } : {}),
    },
  });
}

async function checksFor(repo, sha, options) {
  try {
    const data = await githubJson(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`, options);
    const runs = Array.isArray(data?.check_runs) ? data.check_runs : [];
    const counts = { total: runs.length, success: 0, failure: 0, pending: 0 };
    for (const run of runs) {
      if (run.conclusion === 'success' || run.conclusion === 'neutral') counts.success += 1;
      else if (run.conclusion === null || run.conclusion === 'queued' || run.conclusion === 'in_progress') counts.pending += 1;
      else counts.failure += 1;
    }
    return counts;
  } catch {
    return null;
  }
}

async function onePull(spec, options) {
  const pull = await githubJson(`/repos/${spec.repo}/pulls/${spec.number}`, options);
  const checks = await checksFor(spec.repo, pull?.head?.sha || '', options);
  return {
    label: spec.label,
    repo: spec.repo,
    number: spec.number,
    version: spec.version || null,
    title: pull?.title ?? '',
    url: pull?.html_url ?? '',
    state: pull?.state ?? 'unknown',
    merged: Boolean(pull?.merged),
    mergeable_state: pull?.mergeable_state || 'unknown',
    base: pull?.base?.ref || '',
    head: (pull?.head?.sha || '').slice(0, 8),
    updated_at: pull?.updated_at ?? null,
    checks,
  };
}

function releaseFromRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const release = list.find((item) => !item.draft && !item.prerelease) || list[0];
  if (!release) return null;
  return {
    tag: release.tag_name,
    name: release.name,
    published_at: release.published_at,
    url: release.html_url,
    assets: (release.assets || []).map((asset) => ({
      name: asset.name,
      size: asset.size,
      downloads: asset.download_count,
    })),
  };
}

async function latestRelease(repo, options) {
  const list = await githubJson(`/repos/${repo}/releases?per_page=5`, options);
  return releaseFromRows(list);
}

/* ------------------------------------------------------- 市场条目 PR 自动发现 */

/**
 * 从 `marketUrl` 里认出清单仓库（形如
 * `https://raw.githubusercontent.com/<owner>/<repo>/main/data/plugins/<slug>.yml`）。
 * 也可用 `project.json#marketRepo` 直接指定。认不出返回 null（不瞎猜）。
 */
export function marketRepoOf(project = {}) {
  const override = typeof project.marketRepo === 'string' ? project.marketRepo.trim() : '';
  if (/^[^/\s]+\/[^/\s]+$/.test(override)) return override;
  const url = typeof project.marketUrl === 'string' ? project.marketUrl.trim() : '';
  const match = /^https:\/\/raw\.githubusercontent\.com\/([^/\s]+)\/([^/\s]+)\//.exec(url);
  return match ? `${match[1]}/${match[2]}` : null;
}

/**
 * 从清单仓库 PR 标题里取版本：`Update lpf/dsh-product-flow to v0.1.2`、`… v1.3.8`。
 *
 * 这就是「最新版本的市场 PR 显示 -」的根因：PR 清单原来靠人往 `project.json#prs` 里补，
 * 发版时忘了补就空一格。清单仓库的 PR 标题稳定带版本号，所以直接搜出来即可。
 */
export function versionFromTitle(title) {
  const match = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/.exec(String(title ?? ''));
  return match ? `v${match[1]}` : null;
}

async function discoverMarketPrs({ name, marketRepo, options }) {
  // GitHub search API（2026-12 起）要求必须带 is:issue 或 is:pull-request，否则 422。
  const query = encodeURIComponent(`repo:${marketRepo} ${name} in:title is:pull-request`);
  const data = await githubJson(`/search/issues?q=${query}&per_page=50`, options);
  const items = Array.isArray(data?.items) ? data.items : [];
  return items
    .filter((item) => item && item.pull_request && Number.isFinite(item.number))
    .map((item) => ({
      label: '插件市场',
      repo: marketRepo,
      number: item.number,
      // 标题取不到版本就不挂版本（宁可显示在"其他 PR"里，也不猜）
      version: versionFromTitle(item.title),
      title: item.title ?? '',
      url: item.html_url ?? '',
      state: item.state ?? 'unknown',
      merged: Boolean(item.pull_request.merged_at),
      mergeable_state: 'unknown',
      base: '',
      head: '',
      updated_at: item.updated_at ?? null,
      checks: null,
    }));
}

/**
 * 采一个项目的 PR / Release 状态。
 *
 * PR 清单有两个来源：
 *   · `metrics/<项目>/project.json#prs` —— 手填，用于清单仓库之外的 PR（最典型的是 better-sidebar 推荐目录的锚版本 PR，
 *     它的标题里没有版本号，搜不出来）；
 *   · **自动发现**：从 `marketUrl` 认出清单仓库后，按项目名搜标题，标题里的版本号（`Update … to v0.1.2`）直接解析成版本
 *     —— 这就是「发版后最新版本的市场 PR 显示 -」的解药：不用再靠人记得补 `prs`。
 *
 * 手填的优先：同一 PR 号出现在两边时，保留手填的标签与版本（手填可以写明它属于哪一版，搜索只能按标题猜）。
 * 没配 `marketUrl`/`marketRepo` 或没配 `prs` 的项目行为不变。
 *
 * @param {{name:string, project:object, fetchImpl?:Function, timeoutMs?:number, now?:Date}} options
 */
export async function collectPrStatus(options = {}) {
  const project = options.project && typeof options.project === 'object' ? options.project : {};
  const specs = Array.isArray(project.prs) ? project.prs.filter((item) => item && typeof item.repo === 'string' && Number.isFinite(item.number)) : [];
  const repo = typeof project.github === 'string' && /^[^/\s]+\/[^/\s]+$/.test(project.github.trim()) ? project.github.trim() : null;
  const now = options.now instanceof Date ? options.now : new Date();
  const errors = [];
  const warnings = [];
  const prs = [];
  for (const spec of specs) {
    try {
      prs.push(await onePull(spec, options));
    } catch (error) {
      errors.push(`PR #${spec.number} (${spec.repo}): ${error?.message ?? String(error)}`);
    }
  }
  // 市场条目 PR：从清单仓库搜出来，补上 `prs` 里没登记的那些（手填的优先，标签/版本以手填为准）
  const marketRepo = marketRepoOf(project);
  if (marketRepo) {
    try {
      const found = await discoverMarketPrs({ name: options.name ?? '', marketRepo, options });
      for (const item of found) {
        if (!prs.some((pr) => pr.number === item.number && pr.repo === item.repo)) prs.push(item);
      }
    } catch (error) {
      warnings.push(`市场条目 PR 搜索 (${marketRepo})：${error?.message ?? String(error)}`);
    }
  }
  prs.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  let release = null;
  if (repo) {
    try {
      // ③ 的 github.releases 已经取过同一份列表（per_page=30）→ 直接复用，省掉一次请求。
      // 没给（例如单独调用 collectPrStatus）才自己查 per_page=5 的那次。
      release = Array.isArray(options.githubReleases)
        ? releaseFromRows(options.githubReleases)
        : await latestRelease(repo, options);
    } catch (error) {
      errors.push(`Release (${repo}): ${error?.message ?? String(error)}`);
    }
  }
  return { project: options.name ?? project.title ?? '?', generatedAt: now.toISOString(), prs, release, errors, warnings };
}

/**
 * 写 `pr-status.json` / `pr-status.md`，并往 `pr-status-history.jsonl` 追加一行。
 * 历史行只留"变没变"需要的字段，不然一天几十行很快就把文件撑大。
 */
export function writePrStatus(metricsDir, data) {
  fs.mkdirSync(metricsDir, { recursive: true });
  const jsonPath = path.join(metricsDir, PR_STATUS_FILE);
  const mdPath = path.join(metricsDir, PR_STATUS_MD);
  fs.writeFileSync(jsonPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.appendFileSync(
    path.join(metricsDir, PR_STATUS_HISTORY),
    `${JSON.stringify({
      generatedAt: data.generatedAt,
      prs: (data.prs || []).map((pr) => ({
        label: pr.label,
        number: pr.number,
        state: pr.state,
        merged: pr.merged,
        mergeable_state: pr.mergeable_state,
      })),
      release: data.release ? data.release.tag : null,
      errors: data.errors,
    })}\n`,
    'utf8',
  );

  const markdown = [
    `# ${data.project} PR / 发布状态`,
    '',
    `更新时间：${formatTime(data.generatedAt)}`,
    '',
    '## PR',
    '',
    '| 用途 | PR | 状态 | 检查 | 更新时间 |',
    '| --- | --- | --- | --- | --- |',
    ...(data.prs || []).map((pr) => {
      const check = pr.checks ? `${pr.checks.success} 过 / ${pr.checks.failure} 挂 / ${pr.checks.pending} 等` : '未取到';
      return `| ${pr.label} | [#${pr.number} ${pr.title}](${pr.url}) | ${prStatusLine(pr)}（${pr.mergeable_state}） | ${check} | ${formatTime(pr.updated_at)} |`;
    }),
    '',
    '## 最新 Release',
    '',
    data.release
      ? `- [${data.release.tag}](${data.release.url}) · ${formatTime(data.release.published_at)} · ${data.release.assets.length} 个附件`
      : '- 没有 Release',
    '',
    data.errors && data.errors.length ? `## 采集失败\n\n${data.errors.map((error) => `- ${error}`).join('\n')}\n` : '',
    data.warnings && data.warnings.length ? `## 提示\n\n${data.warnings.map((item) => `- ${item}`).join('\n')}\n` : '',
  ].join('\n');
  fs.writeFileSync(mdPath, markdown, 'utf8');
  return { jsonPath, mdPath };
}
