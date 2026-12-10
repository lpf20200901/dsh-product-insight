/**
 * 接入向导（src/onboard.mjs）：扫描工作区里还没接进面板的项目，并生成缺的那份文件。
 *
 * 钉住的纪律：只写两个位置、已有文件绝不覆盖、项目名必须是工作区真实目录（防穿越）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  scanCandidates,
  findCandidate,
  writeProjectJson,
  writeFlowJson,
  onboard,
  githubOf,
  NAME_RE,
  FLOW_TEMPLATE_STAGES,
  SKIP_DIRS,
} from '../src/onboard.mjs';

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

function workspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'insight-onboard-'));
}

function project(root, name, pkg) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  if (pkg) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');
  return dir;
}

function config(root) {
  return { workspaces: [root], metricsDir: 'metrics', flowFile: path.join('docs', 'product', 'flow.json') };
}

/* ------------------------------------------------------------ githubOf */

eq('github 字符串', githubOf({ repository: 'https://github.com/u/repo.git' }), 'u/repo');
eq('github 对象 url', githubOf({ repository: { url: 'git+https://github.com/u/repo' } }), 'u/repo');
eq('github ssh 写法', githubOf({ repository: 'git@github.com:u/repo.git' }), 'u/repo');
eq('gitee 不算 github', githubOf({ repository: 'https://gitee.com/u/repo' }), null);
eq('没有 repository', githubOf({}), null);
eq('repository 不是字符串/对象', githubOf({ repository: 42 }), null);

/* ------------------------------------------------------------ 扫描 */

{
  const root = workspace();
  project(root, 'alpha', { name: 'dsh-alpha', version: '1.0.0', repository: 'https://github.com/u/dsh-alpha.git' });
  project(root, 'beta', { name: 'dsh-beta', version: '0.3.0' });
  fs.mkdirSync(path.join(root, 'metrics', 'beta'), { recursive: true });
  fs.writeFileSync(path.join(root, 'metrics', 'beta', 'project.json'), '{}', 'utf8');
  project(root, 'gamma', { name: 'dsh-gamma' });
  fs.mkdirSync(path.join(root, 'gamma', 'docs', 'product'), { recursive: true });
  fs.writeFileSync(path.join(root, 'gamma', 'docs', 'product', 'flow.json'), '{}', 'utf8');
  project(root, 'delta', null); // 没有 package.json
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'package.json'), '{}', 'utf8');
  fs.mkdirSync(path.join(root, '.hidden'), { recursive: true });
  fs.writeFileSync(path.join(root, '.hidden', 'package.json'), '{}', 'utf8');

  const list = scanCandidates(config(root));
  eq('候选项目名单（跳过非项目目录）', list.map((item) => item.name), ['alpha', 'beta', 'gamma']);

  const alpha = list.find((item) => item.name === 'alpha');
  eq('alpha 两处都缺', alpha.missing, ['flow', 'metrics']);
  eq('标题取 package.json name', alpha.title, 'dsh-alpha');
  eq('github 从 repository 推', alpha.github, 'u/dsh-alpha');
  eq('npm 字段用包名', alpha.npm, 'dsh-alpha');
  eq('版本带出来', alpha.version, '1.0.0');
  check('alpha 的目录是本机真实目录', fs.existsSync(alpha.dir));

  const beta = list.find((item) => item.name === 'beta');
  eq('beta 只缺 flow', beta.missing, ['flow']);
  eq('beta 已有 metrics', beta.hasMetrics, true);

  const gamma = list.find((item) => item.name === 'gamma');
  eq('gamma 只缺 metrics', gamma.missing, ['metrics']);

  // history.jsonl 也算"已接入"（面板能直接读它）
  project(root, 'epsilon', { name: 'dsh-epsilon' });
  fs.mkdirSync(path.join(root, 'metrics', 'epsilon'), { recursive: true });
  fs.writeFileSync(path.join(root, 'metrics', 'epsilon', 'history.jsonl'), '', 'utf8');
  const after = scanCandidates(config(root));
  eq('有 history.jsonl 就不算缺 metrics', after.find((item) => item.name === 'epsilon')?.missing, ['flow']);

  check('重名工作区不重复列', new Set(list.map((item) => item.workspace + '/' + item.name)).size === list.length);
  check('跳过目录清单一律小写无空格', [...SKIP_DIRS].every((dir) => dir === dir.trim() && !dir.includes(' ')));
}

// metricsDir 可以是绝对路径（真机踩过：join 拼成 `<工作区>\D:\...` → 已有配置全判成没有）
{
  const root = workspace();
  project(root, 'zeta', { name: 'dsh-zeta' });
  fs.mkdirSync(path.join(root, 'metrics', 'zeta'), { recursive: true });
  fs.writeFileSync(path.join(root, 'metrics', 'zeta', 'project.json'), '{}', 'utf8');
  const absolute = path.join(root, 'metrics');
  const list = scanCandidates({ workspaces: [root], metricsDir: absolute, flowFile: 'docs/product/flow.json' });
  eq('绝对 metricsDir 也能认出已有配置', list.find((item) => item.name === 'zeta')?.missing, ['flow']);
  const written = writeProjectJson('zeta', { workspaces: [root], metricsDir: absolute });
  eq('绝对 metricsDir 下已存在仍给 exists', written.reason, 'exists');
}

/* ------------------------------------------------------------ 名称校验 */

{
  check('合法名', NAME_RE.test('dsh-product-flow'));
  check('允许点与下划线', NAME_RE.test('a_b.c-d'));
  check('拒绝 ..', !NAME_RE.test('..'));
  check('拒绝带斜杠', !NAME_RE.test('a/b'));
  check('拒绝空格', !NAME_RE.test('a b'));
  check('拒绝空串', !NAME_RE.test(''));
}

{
  const root = workspace();
  project(root, 'alpha', { name: 'dsh-alpha' });
  eq('findCandidate 真实目录', findCandidate('alpha', config(root))?.name, 'alpha');
  eq('findCandidate 拒绝穿越', findCandidate('../alpha', config(root)), null);
  eq('findCandidate 拒绝不存在', findCandidate('nope', config(root)), null);
  eq('findCandidate 拒绝非字符串', findCandidate(42, config(root)), null);
}

/* ------------------------------------------------------------ 生成文件 */

{
  const root = workspace();
  const dir = project(root, 'alpha', {
    name: 'dsh-alpha',
    version: '1.0.0',
    repository: 'https://github.com/u/dsh-alpha.git',
  });
  const options = config(root);

  const flow = writeFlowJson('alpha', options, new Date('2026-12-10T01:00:00Z'));
  eq('flow 写入成功', flow.ok, true);
  eq('flow 写好类型', flow.wrote, ['flow']);
  const flowFile = path.join(dir, 'docs', 'product', 'flow.json');
  eq('flow 落在 docs/product/flow.json', flow.file, flowFile);
  const flowData = JSON.parse(fs.readFileSync(flowFile, 'utf8'));
  eq('flow schema 固定', flowData.schema, 'product-flow/v0');
  eq('flow 项目名', flowData.project, 'alpha');
  eq('flow 阶段不猜（idle）', flowData.stage, 'idle');
  eq('flow stages 固定', flowData.stages, FLOW_TEMPLATE_STAGES);
  eq('flow 不带 current', flowData.current, null);
  eq('flow 日期取注入时间', flowData.updatedAt, '2026-12-10');

  const metrics = writeProjectJson('alpha', options);
  eq('project.json 写入成功', metrics.ok, true);
  eq('project.json 字段从 package.json 推', metrics.data, { title: 'dsh-alpha', github: 'u/dsh-alpha', npm: 'dsh-alpha' });
  check('project.json 落在 metrics/alpha/', fs.existsSync(path.join(root, 'metrics', 'alpha', 'project.json')));

  // 绝不覆盖
  const againFlow = writeFlowJson('alpha', options);
  eq('flow 已存在 → 拒绝', againFlow.reason, 'exists');
  const againMetrics = writeProjectJson('alpha', options);
  eq('project.json 已存在 → 拒绝', againMetrics.reason, 'exists');
  eq('拒绝时不改文件', JSON.parse(fs.readFileSync(flowFile, 'utf8')).project, 'alpha');
}

/* ------------------------------------------------------------ 一次补两处 */

{
  const root = workspace();
  const dir = project(root, 'alpha', { name: 'dsh-alpha', version: '2.0.0' });
  const result = onboard('alpha', config(root), new Date('2026-12-10T01:00:00Z'));
  eq('两处都补 → ok', result.ok, true);
  eq('两处都补 → 顺序 flow 先', result.wrote, ['flow', 'metrics']);
  check('flow.json 在项目里', fs.existsSync(path.join(dir, 'docs', 'product', 'flow.json')));
  check('project.json 在 metrics 里', fs.existsSync(path.join(root, 'metrics', 'alpha', 'project.json')));
  eq('没有错误', result.error, null);

  const gone = onboard('alpha', config(root));
  eq('补完之后不再是候选', gone.reason, 'not-found');
}

{
  const root = workspace();
  project(root, 'beta', { name: 'dsh-beta' });
  fs.mkdirSync(path.join(root, 'metrics', 'beta'), { recursive: true });
  fs.writeFileSync(path.join(root, 'metrics', 'beta', 'project.json'), '{"title":"人写的"}', 'utf8');

  const onlyFlow = onboard('beta', { ...config(root), only: 'flow' });
  eq('only=flow 只建 flow', onlyFlow.wrote, ['flow']);

  const root2 = workspace();
  project(root2, 'gamma', { name: 'dsh-gamma' });
  const onlyMetrics = onboard('gamma', { ...config(root2), only: 'metrics' });
  eq('only=metrics 只建 project.json', onlyMetrics.wrote, ['metrics']);
  check('only=metrics 不建 flow', !fs.existsSync(path.join(root2, 'gamma', 'docs', 'product', 'flow.json')));

  const none = onboard('gamma', { ...config(root2), only: 'metrics' });
  eq('没有可写项也算 ok（不报错）', none.ok, true);
  eq('没有可写项 wrote 为空', none.wrote, []);
}

{
  const root = workspace();
  project(root, 'alpha', { name: 'dsh-alpha' });
  // 写没写到工作区外，拿"外面那一层的文件清单"前后对比。
  // 不要用 `etc` 这类真实系统目录当哨兵：Linux 上 /tmp/../etc 就是 /etc，
  // 断言会误报（v0.2.0 的 npm 发布就因此卡了一次）。
  const outer = path.join(root, '..', '..');
  const before = fs.readdirSync(outer).sort();
  const legit = onboard('alpha', config(root));
  eq('正常项目能接入', legit.ok, true);
  const outside = onboard('../../etc', config(root));
  eq('穿越名一律拒绝', outside.reason, 'not-found');
  const after = fs.readdirSync(outer).sort();
  eq('没有任何文件被写到工作区外', after.join('|'), before.join('|'));
}

/* ------------------------------------------------------------ 结果 */

if (failures.length > 0) {
  console.error(`\nonboard-tests: ${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`onboard-tests: ${passed} 条断言全过`);
