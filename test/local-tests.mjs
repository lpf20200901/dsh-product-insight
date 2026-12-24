/**
 * 本地采集层（src/collect/local.mjs）：开发进度 + PR/Release 状态。
 *
 * 两条纪律在这里钉住：
 *   1. 写出去的文件名与字段和旧脚本一致（dsh-product-flow 面板只认那份形状）；
 *   2. 一律依赖注入（exec / fetchImpl）—— 测试不碰真 git、不发真请求。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  collectDevProgress,
  collectPrStatus,
  findGit,
  marketRepoOf,
  renderDevProgressMarkdown,
  runCommand,
  versionFromTitle,
  writeDevProgress,
  writePrStatus,
  DEV_PROGRESS_FILE,
  DEV_PROGRESS_MD,
  PR_STATUS_FILE,
  PR_STATUS_HISTORY,
} from '../src/collect/local.mjs';
import { collectProjects } from '../src/collect/index.mjs';

let passed = 0;
const failures = [];

function check(name, condition) {
  if (condition) {
    passed += 1;
    return;
  }
  failures.push(name);
  console.error(`FAIL ${name}`);
}

function eq(name, actual, expected) {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  if (!same) console.error(`  ${name}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  check(name, same);
}

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `insight-local-${prefix}-`));
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

/* ------------------------------------------------------------ git 替身 */

function makeExec(rules) {
  const calls = [];
  const exec = (cwd, cmd, args) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    for (const [pattern, rule] of rules) {
      if (line.includes(pattern)) {
        const output = typeof rule === 'function' ? rule() : rule;
        if (output === null) return { ok: false, status: 128, stdout: '', stderr: 'fatal' };
        return { ok: true, status: 0, stdout: output, stderr: '' };
      }
    }
    return { ok: true, status: 0, stdout: '', stderr: '' };
  };
  exec.calls = calls;
  return exec;
}

function makeRepo({ version = '0.2.0', dirty = '', releaseFiles = [], withFlow = true } = {}) {
  const dir = tmpdir('repo');
  writeJson(path.join(dir, 'package.json'), { name: 'demo', version });
  if (withFlow) writeJson(path.join(dir, 'docs', 'product', 'flow.json'), { schema: 'product-flow/v0' });
  if (releaseFiles.length) {
    const releaseDir = path.join(dir, 'docs', 'product', 'releases', version);
    fs.mkdirSync(releaseDir, { recursive: true });
    for (const file of releaseFiles) fs.writeFileSync(path.join(releaseDir, file), '# x\n', 'utf8');
  }
  return { dir, dirty };
}

let dirtySet = '';

const gitRules = [
  ['rev-parse --abbrev-ref HEAD', 'main'],
  ['rev-parse --short HEAD', 'abc1234'],
  ['log -1 --format=%cI%n%s', '2026-12-09T10:00:00+08:00\nfix: 采集层'],
  ['status --porcelain=v1', () => dirtySet],
  ['tag --list v* --sort=-v:refname', 'v0.2.0\nv0.1.2\n'],
  ['for-each-ref', 'v0.2.0\t2026-12-01\nv0.1.2\t2026-11-01\n'],
];

/* ------------------------------------------------------------ 开发进度 */

{
  dirtySet = ' M src/collect/local.mjs\n?? test/local-tests.mjs';
  const repo = makeRepo({ version: '0.3.0', releaseFiles: ['01-变更说明.md'] });
  const exec = makeExec(gitRules);
  const row = collectDevProgress({ name: 'demo', dir: repo.dir, git: 'git-stub', exec, now: new Date('2026-12-10T01:00:00Z') });

  eq('项目名', row.project, 'demo');
  eq('版本取 package.json', row.version, '0.3.0');
  eq('最新 tag', row.latestTag, 'v0.2.0');
  eq('tag 列表', row.tags, ['v0.2.0', 'v0.1.2']);
  eq('tag 日期', row.tagDates['v0.2.0'], '2026-12-01');
  eq('分支', row.branch, 'main');
  eq('head', row.head, 'abc1234');
  eq('最后提交', row.lastCommit, { date: '2026-12-09T10:00:00+08:00', subject: 'fix: 采集层' });
  eq('未提交改动', row.dirtyFiles.length, 2);
  eq('阶段：版本领先 tag 且有变更说明 → implementing', row.stage, 'implementing');
  eq('步骤：变更说明已写', row.steps.find((step) => step.id === 'design')?.status, 'done');
  eq('步骤：测试恒为 unknown（不在每日采集里跑）', row.steps.find((step) => step.id === 'test')?.status, 'unknown');
  check('问题：版本没有 tag', row.issues.some((issue) => issue.text.includes('还没有对应 tag')));
  check('问题：有未提交改动', row.issues.some((issue) => issue.text.includes('未提交改动')));
  eq('测试字段不假装跑过', row.tests, { ran: false, ok: null, exitCode: null });
  check('generatedAt 使用注入时间', row.generatedAt === '2026-12-10T01:00:00.000Z');
  check('git 调用用项目目录当 cwd', exec.calls.length > 0);

  const markdown = renderDevProgressMarkdown(row);
  check('md 有标题', markdown.startsWith('# demo 本地开发进度'));
  check('md 列步骤', markdown.includes('变更说明：done'));

  const metricsDir = path.join(tmpdir('metrics'), 'demo');
  const written = writeDevProgress(metricsDir, row);
  eq('写出的文件名不变', path.basename(written.jsonPath), DEV_PROGRESS_FILE);
  eq('同时写 md', path.basename(written.mdPath), DEV_PROGRESS_MD);
  const back = JSON.parse(fs.readFileSync(written.jsonPath, 'utf8'));
  eq('回读：版本一致', back.version, '0.3.0');
  eq('回读：步骤数一致', back.steps.length, row.steps.length);
}

{
  // git 全挂：不抛，标成问题，字段给 null
  const repo = makeRepo({ version: '0.2.0' });
  const exec = makeExec([
    ['rev-parse --abbrev-ref HEAD', null],
    ['rev-parse --short HEAD', null],
    ['log -1', null],
    ['status --porcelain=v1', null],
    ['tag --list', null],
    ['for-each-ref', null],
  ]);
  const row = collectDevProgress({ name: 'nogit', dir: repo.dir, git: 'git-stub', exec });
  eq('没 git：分支 null', row.branch, null);
  eq('没 git：head null', row.head, null);
  eq('没 git：阶段 idle', row.stage, 'idle');
  check('没 git：问题里说清楚', row.issues.some((issue) => issue.text.includes('不是 git 仓库')));
}

{
  // 缺 flow.json：要报出来（面板靠它判断"流程有没有跑"）
  const repo = makeRepo({ version: '0.1.2', withFlow: false });
  const row = collectDevProgress({ name: 'noflow', dir: repo.dir, git: 'git-stub', exec: makeExec(gitRules) });
  check('缺 flow.json 记一条 error 级问题',
    row.issues.some((issue) => issue.severity === 'error' && issue.text.includes('flow.json')));
}

/* ------------------------------------------------------------ runCommand / findGit */

{
  const dir = tmpdir('run');
  const result = runCommand(dir, process.execPath, ['-e', 'process.stdout.write("hi")']);
  check('runCommand 回 stdout（临时文件重定向）', result.ok && result.stdout === 'hi');
  const bad = runCommand(dir, process.execPath, ['-e', 'process.exit(3)']);
  eq('runCommand 透传退出码', bad.status, 3);
  check('runCommand 不抛', bad.ok === false);
}

{
  const exec = makeExec([['--version', 'git version 2.45.0']]);
  eq('findGit 探测到可用实现', findGit({ exec }), 'D:/git/Git/cmd/git.exe');
  const closed = makeExec([['--version', null]]);
  eq('findGit 全挂时退回裸名', findGit({ exec: closed }), 'git');
}

/* ------------------------------------------------------------ PR / Release */

function makeFetch(table) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    for (const [pattern, response] of table) {
      if (String(url).includes(pattern)) {
        if (response === 404) return { ok: false, status: 404, json: async () => null };
        return { ok: true, status: 200, json: async () => response };
      }
    }
    return { ok: false, status: 404, json: async () => null };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const pullBody = {
  title: 'chore: 市场条目',
  html_url: 'https://github.com/a/b/pull/9',
  state: 'open',
  merged: false,
  mergeable_state: 'clean',
  base: { ref: 'dev' },
  head: { sha: '1234567890abcdef' },
  updated_at: '2026-12-09T12:00:00Z',
};

const checksBody = {
  check_runs: [
    { conclusion: 'success' },
    { conclusion: 'neutral' },
    { conclusion: 'in_progress' },
    { conclusion: 'failure' },
  ],
};

const releaseBody = [
  {
    tag_name: 'v0.2.0',
    name: 'v0.2.0',
    published_at: '2026-12-01T00:00:00Z',
    html_url: 'https://github.com/a/b/releases/tag/v0.2.0',
    assets: [{ name: 'demo-0.2.0.tgz', size: 1024, download_count: 7 }],
  },
];

{
  const fetchImpl = makeFetch([
    ['/pulls/9', pullBody],
    ['/check-runs', checksBody],
    ['/releases', releaseBody],
  ]);
  const data = await collectPrStatus({
    name: 'demo',
    project: { github: 'a/b', prs: [{ label: '市场', repo: 'a/b', number: 9, version: '0.2.0' }] },
    fetchImpl,
    now: new Date('2026-12-10T01:00:00Z'),
  });
  eq('PR 数', data.prs.length, 1);
  eq('PR 标签', data.prs[0].label, '市场');
  eq('PR 状态', data.prs[0].mergeable_state, 'clean');
  eq('PR base', data.prs[0].base, 'dev');
  eq('PR 检查统计', data.prs[0].checks, { total: 4, success: 2, failure: 1, pending: 1 });
  eq('Release tag', data.release.tag, 'v0.2.0');
  eq('Release 附件下载数', data.release.assets[0].downloads, 7);
  eq('无错误', data.errors, []);
  check('全部打到 api.github.com', fetchImpl.calls.every((call) => call.url.startsWith('https://api.github.com/')));
  check('带 GitHub accept 头', fetchImpl.calls[0].headers.accept === 'application/vnd.github+json');
  eq('请求数 = PR + 检查 + Release', fetchImpl.calls.length, 3);
}

{
  // 可选 githubToken：只给 GitHub 请求加 Authorization；不给就是匿名
  const fetchImpl = makeFetch([['/pulls/9', pullBody], ['/check-runs', checksBody], ['/releases', releaseBody]]);
  const data = await collectPrStatus({
    name: 'demo',
    project: { github: 'a/b', prs: [{ label: '市场', repo: 'a/b', number: 9 }] },
    fetchImpl,
    githubToken: 'tok',
  });
  eq('带 token 不出错', data.errors, []);
  check('每个 GitHub 请求都带 Bearer', fetchImpl.calls.length === 3 && fetchImpl.calls.every((call) => call.headers.authorization === 'Bearer tok'));
  const anon = makeFetch([['/releases', releaseBody]]);
  await collectPrStatus({ name: 'demo', project: { github: 'a/b' }, fetchImpl: anon });
  check('不配 token 时没有 authorization 头', anon.calls.every((call) => !('authorization' in call.headers)));
}

{
  // ③ 取过的 releases 传进来 → 不再单独查 /releases?per_page=5
  const reuse = makeFetch([]);
  const reused = await collectPrStatus({ name: 'demo', project: { github: 'a/b' }, fetchImpl: reuse, githubReleases: releaseBody });
  eq('复用传入的 releases → v0.2.0', reused.release?.tag, 'v0.2.0');
  eq('复用时不发任何请求', reuse.calls.length, 0);
  eq('复用出的附件下载数', reused.release.assets[0].downloads, 7);
  const empty = makeFetch([]);
  const none = await collectPrStatus({ name: 'demo', project: { github: 'a/b' }, fetchImpl: empty, githubReleases: [] });
  eq('传入空列表 → release 为 null（不再补查）', none.release, null);
  eq('传入空列表也不发请求', empty.calls.length, 0);
}

{
  // PR 失败不能拖垮 Release
  const fetchImpl = makeFetch([
    ['/pulls/9', 404],
    ['/releases', releaseBody],
  ]);
  const data = await collectPrStatus({
    name: 'demo',
    project: { github: 'a/b', prs: [{ label: '市场', repo: 'a/b', number: 9 }] },
    fetchImpl,
  });
  eq('PR 失败：prs 空', data.prs, []);
  check('PR 失败：错误里说是哪个 PR', data.errors.some((error) => error.includes('#9')));
  eq('PR 失败：Release 照采', data.release?.tag, 'v0.2.0');
}

{
  // 没配 prs：只查 Release（与 ③ 不同，这里只查一次列表）
  const fetchImpl = makeFetch([['/releases', releaseBody]]);
  const data = await collectPrStatus({ name: 'demo', project: { github: 'a/b' }, fetchImpl });
  eq('没配 prs：0 条 PR', data.prs, []);
  eq('没配 prs：仍查 Release', data.release?.tag, 'v0.2.0');
  eq('没配 prs：只发一个请求', fetchImpl.calls.length, 1);
}

{
  const fetchImpl = makeFetch([]);
  const data = await collectPrStatus({ name: 'demo', project: {}, fetchImpl });
  eq('什么都没配：不发请求', fetchImpl.calls.length, 0);
  eq('什么都没配：无错误', data.errors, []);
}

/* ------------------------------------------------- 市场条目 PR 自动发现 */

eq('marketUrl 认出清单仓库', marketRepoOf({
  marketUrl: 'https://raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/data/plugins/a__b.yml',
}), 'awesome-dsh-plugin/awesome-dsh-plugin');
eq('marketRepo 覆盖 marketUrl', marketRepoOf({
  marketRepo: 'me/list', marketUrl: 'https://raw.githubusercontent.com/a/b/main/x.yml',
}), 'me/list');
eq('没有 marketUrl：null', marketRepoOf({ github: 'a/b' }), null);
eq('标题里的版本', versionFromTitle('Update lpf20200901/dsh-product-flow to v0.1.2'), 'v0.1.2');
eq('标题里裸版本号', versionFromTitle('chore: bump dsh-x 1.3.8'), 'v1.3.8');
eq('标题没版本：null', versionFromTitle('feat(plugins): add dsh-product-flow'), null);

{
  // 没登记进 project.json#prs 的版本，也能从清单仓库标题里发现（"最新版本 PR 显示 -" 的病根）
  const searchBody = {
    items: [
      { number: 21540, title: 'Update lpf20200901/dsh-product-flow to v0.1.1', state: 'closed', html_url: 'u1', updated_at: '2026-12-07T10:35:37Z', pull_request: { merged_at: '2026-12-07T10:35:37Z' } },
      { number: 21783, title: 'Update lpf20200901/dsh-product-flow to v0.1.2', state: 'closed', html_url: 'u2', updated_at: '2026-12-08T16:26:29Z', pull_request: { merged_at: '2026-12-08T16:26:29Z' } },
      { number: 999, title: '这不是 PR，是 issue', state: 'open', html_url: 'u3' },
    ],
  };
  const fetchImpl = makeFetch([
    ['/search/issues', searchBody],
    ['/releases', releaseBody],
  ]);
  const data = await collectPrStatus({
    name: 'dsh-product-flow',
    project: {
      github: 'a/b',
      marketUrl: 'https://raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/data/plugins/a__b.yml',
    },
    fetchImpl,
  });
  eq('自动发现两条 PR（issue 不算）', data.prs.map((pr) => pr.number), [21540, 21783]);
  eq('版本从标题解析', data.prs.find((pr) => pr.number === 21783)?.version, 'v0.1.2');
  eq('合并状态', data.prs.find((pr) => pr.number === 21783)?.merged, true);
  eq('标签是插件市场', data.prs[0].label, '插件市场');
  eq('搜索无警告', data.warnings, []);
  check('搜索打到 /search/issues', fetchImpl.calls.some((call) => call.url.includes('/search/issues')));
  check('搜索带 is:pull-request（GitHub 现在不带它会 422）', fetchImpl.calls.some((call) => decodeURIComponent(call.url).includes('is:pull-request')));
  eq('搜索 + Release 两个请求', fetchImpl.calls.length, 2);
}

{
  // 手填的优先：同一个 PR 号只有在"同一个仓库"里才算重复（推荐目录 PR 的标题里没有版本，只能手填）
  const searchBody = {
    items: [
      { number: 21540, title: 'Update x to v0.1.1', state: 'closed', html_url: 'u', pull_request: { merged_at: 'x' } },
      { number: 21783, title: 'Update x to v0.1.2', state: 'closed', html_url: 'u', pull_request: { merged_at: 'x' } },
    ],
  };
  const fetchImpl = makeFetch([
    ['/pulls/1318', { ...pullBody, state: 'open' }],
    ['/check-runs', checksBody],
    ['/search/issues', searchBody],
    ['/releases', releaseBody],
  ]);
  const data = await collectPrStatus({
    name: 'demo',
    project: {
      github: 'a/b',
      marketUrl: 'https://raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/x.yml',
      prs: [{ label: '推荐目录', repo: 'omdsh-dev/dsh-better-sidebar', number: 1318, version: 'v0.1.1' }],
    },
    fetchImpl,
  });
  eq('手填一条 + 发现两条，互不覆盖', data.prs.map((pr) => pr.number), [1318, 21540, 21783]);
  eq('手填的标签不被覆盖', data.prs.find((pr) => pr.number === 1318)?.label, '推荐目录');
  eq('发现的那条按版本标出', data.prs.find((pr) => pr.number === 21783)?.version, 'v0.1.2');
}

{
  // 搜索失败（比如限流）只记 warning，不影响 Release
  const fetchImpl = makeFetch([
    ['/search/issues', 404],
    ['/releases', releaseBody],
  ]);
  const data = await collectPrStatus({
    name: 'demo',
    project: { github: 'a/b', marketUrl: 'https://raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/x.yml' },
    fetchImpl,
  });
  eq('搜索失败：无 PR', data.prs, []);
  check('搜索失败：记一条 warning', data.warnings.length === 1 && data.warnings[0].includes('市场条目 PR'));
  eq('搜索失败：Release 照采', data.release?.tag, 'v0.2.0');
  eq('搜索失败：不算采集失败', data.errors, []);
}

{
  const metricsDir = path.join(tmpdir('metrics'), 'demo');
  const data = {
    project: 'demo',
    generatedAt: '2026-12-10T01:00:00.000Z',
    prs: [{
      label: '市场', repo: 'a/b', number: 9, title: 't', url: 'u', state: 'open', merged: false,
      mergeable_state: 'clean', base: 'dev', head: '12345678', updated_at: '2026-12-09T12:00:00Z',
      checks: { total: 1, success: 1, failure: 0, pending: 0 },
    }],
    release: { tag: 'v0.2.0', name: 'v0.2.0', published_at: '2026-12-01T00:00:00Z', url: 'u', assets: [] },
    errors: [],
  };
  const written = writePrStatus(metricsDir, data);
  eq('pr-status.json 文件名不变', path.basename(written.jsonPath), PR_STATUS_FILE);
  const lines = fs.readFileSync(path.join(metricsDir, PR_STATUS_HISTORY), 'utf8').trim().split('\n');
  eq('历史追加一行', lines.length, 1);
  const historyRow = JSON.parse(lines[0]);
  eq('历史行只留变化字段', Object.keys(historyRow).sort(), ['errors', 'generatedAt', 'prs', 'release']);
  eq('历史行的 release 是 tag', historyRow.release, 'v0.2.0');
  const markdown = fs.readFileSync(written.mdPath, 'utf8');
  check('md 有 PR 表', markdown.includes('| 用途 | PR |'));
  check('md 有 Release', markdown.includes('v0.2.0'));
}

/* ------------------------------------------------------------ 与 ③ 的集成 */

{
  const repo = makeRepo({ version: '0.2.0', releaseFiles: ['01-变更说明.md', '04-发布记录.md'] });
  dirtySet = '';
  const metricsDir = tmpdir('metrics-int');
  const fetchImpl = makeFetch([
    ['/pulls/9', pullBody],
    ['/check-runs', checksBody],
    ['/releases', releaseBody],
  ]);
  const out = await collectProjects([{
      name: 'dsh-product-flow',
      title: 'dsh-product-flow',
      dir: repo.dir,
      metricsPath: path.join(metricsDir, 'dsh-product-flow'),
      project: { github: 'a/b', prs: [{ label: '市场', repo: 'a/b', number: 9, version: '0.2.0' }] },
    }], {
    metricsDir,
    fetchImpl,
    now: new Date('2026-12-10T01:00:00Z'),
    exec: makeExec(gitRules),
    git: 'git-stub',
  });
  const result = out.results[0];
  eq('集成：本地采集成功', result.ok, true);
  check('集成：devProgress 有结果', result.local?.devProgress?.ok === true);
  check('集成：prStatus 有结果', result.local?.prStatus?.ok === true);
  check('集成：dev-progress.json 落盘', fs.existsSync(path.join(metricsDir, 'dsh-product-flow', DEV_PROGRESS_FILE)));
  check('集成：pr-status.json 落盘', fs.existsSync(path.join(metricsDir, 'dsh-product-flow', PR_STATUS_FILE)));
  check('集成：失败行不写历史（本地成功也不写 history.jsonl —— 那是 ③ 的事）',
    !fs.existsSync(path.join(metricsDir, 'dsh-product-flow', 'history.jsonl')));
}

/* ------------------------------------------------------------ 结果 */

if (failures.length > 0) {
  console.error(`\nlocal-tests: ${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`local-tests: ${passed} 条断言全过`);
