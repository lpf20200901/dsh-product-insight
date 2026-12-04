#!/usr/bin/env node
/**
 * 项目发现 —— 只读文件系统，两个真实工作区形状都钉住：
 *   ① 有指标快照 (`<ws>/metrics/<项目>/history.jsonl`)
 *   ② 有产品流程 (`<ws>/<项目>/docs/product/flow.json`)
 * 两路按项目名合并；缺哪路就明确标"未接入"，不补 0、不留白。
 *
 * 跑：node test/discover-tests.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  discoverProjects,
  normalizeGates,
  readJsonSafe,
  listDirs,
  exists,
  RELEASE_DOCS,
  STAGE_LABELS,
} from '../src/discover.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(name, actual, expected) {
  check(name, Object.is(actual, expected), `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

/* ------------------------------------------------------------------ 夹具 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dpi-discover-'));
const ws = path.join(root, 'ws');

function writeFile(rel, content) {
  const target = path.join(ws, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return target;
}
function writeJson(rel, value) {
  writeFile(rel, JSON.stringify(value, null, 2));
}

// ① 只有指标快照
writeFile('metrics/only-metrics/history.jsonl', `${JSON.stringify({ ts: '2026-12-04T01:00:00.000Z', date: '2026-12-04' })}\n`);

// ② 两路都有 + project.json 给标题 + gates 有未通过项
writeJson('alpha/docs/product/flow.json', {
  schema: 'product-flow/v0',
  project: 'alpha',
  current: 'v0.2.0',
  stage: 'build',
  gates: {
    propose: { passed: true },
    verify: { missing: ['03-测试与验收.md', '独立复核（不是同一个 agent）'] },
  },
  updatedAt: '2026-12-01',
});
writeJson('metrics/alpha/project.json', {
  title: '阿尔法插件',
  github: 'someone/alpha',
  npm: 'alpha-plugin',
});
writeFile('metrics/alpha/history.jsonl', `${JSON.stringify({ ts: '2026-11-30T01:00:00.000Z', date: '2026-11-30' })}\n`);
writeFile('alpha/docs/product/vision.md', '# 愿景\n');
writeFile('alpha/docs/product/backlog.md', '# 需求池\n');
writeFile('alpha/docs/product/DECISIONS.md', '# 决策\n');
for (const doc of RELEASE_DOCS) {
  writeFile(`alpha/docs/product/releases/v0.2.0/${doc.file}`, `# ${doc.file}\n`);
}
// 当前版本缺一份（好让 complete 的分子不是满分）
fs.rmSync(path.join(ws, 'alpha/docs/product/releases/v0.2.0/03-测试与验收.md'));
// 历史版本目录只放了两份
for (const doc of RELEASE_DOCS.slice(0, 2)) {
  writeFile(`alpha/docs/product/releases/v0.1.0/${doc.file}`, `# ${doc.file}\n`);
}

// ③ 只有 flow.json，没有 metrics 目录
writeJson('beta/docs/product/flow.json', { project: 'beta', stage: 'released', current: 'v1.0.0', gates: {} });

// ④ 坏 flow.json（解析失败，页面必须说人话而不是崩）
writeFile('broken/docs/product/flow.json', '{ "project": ');

// ⑤ 目录存在但没有 history.jsonl → 不该被当成项目
fs.mkdirSync(path.join(ws, 'metrics/empty-dir'), { recursive: true });

try {
  console.log('基础工具');
  eq('listDirs 不存在的目录返回 []', JSON.stringify(listDirs(path.join(ws, 'nope'))), '[]');
  eq('exists 假路径', exists(path.join(ws, 'nope')), false);
  eq('readJsonSafe 坏 JSON 不抛', readJsonSafe(path.join(ws, 'broken/docs/product/flow.json')).ok, false);
  check('readJsonSafe 坏 JSON 的 error 是人话',
    String(readJsonSafe(path.join(ws, 'broken/docs/product/flow.json')).error).includes('解析失败'),
    String(readJsonSafe(path.join(ws, 'broken/docs/product/flow.json')).error));
  eq('readJsonSafe 缺文件', readJsonSafe(path.join(ws, 'nope.json')).error, '文件不存在');

  console.log('normalizeGates');
  {
    const gates = normalizeGates({
      propose: { passed: true },
      verify: { missing: ['a', '', 'b'] },
      design: { missing: '一份文档' },
      build: { passed: false },
    });
    const byName = Object.fromEntries(gates.map((gate) => [gate.name, gate]));
    eq('passed:true 且无 missing → 已过', byName.propose.passed, true);
    eq('数组 missing 过滤空串', JSON.stringify(byName.verify.missing), JSON.stringify(['a', 'b']));
    eq('有 missing → 未过', byName.verify.passed, false);
    eq('字符串 missing 归一成数组', JSON.stringify(byName.design.missing), JSON.stringify(['一份文档']));
    eq('passed:false 无 missing → 未过', byName.build.passed, false);
    eq('数组 gates 视为非法 → []', JSON.stringify(normalizeGates([])), '[]');
    eq('null → []', JSON.stringify(normalizeGates(null)), '[]');
    eq('字符串 → []', JSON.stringify(normalizeGates('x')), '[]');
  }

  console.log('discoverProjects');
  const projects = discoverProjects({ workspaces: [ws] });
  const names = projects.map((project) => project.name);
  check('发现 alpha / beta / broken / only-metrics', ['alpha', 'beta', 'broken', 'only-metrics'].every((name) => names.includes(name)), names.join(','));
  check('没有 history.jsonl 的空目录不算项目', !names.includes('empty-dir'), names.join(','));
  eq('结果按标题排序', JSON.stringify(projects.map((project) => project.title)),
    JSON.stringify(['beta', 'broken', 'only-metrics', '阿尔法插件']));

  const alpha = projects.find((project) => project.name === 'alpha');
  console.log('两路合并');
  eq('alpha 合并了指标路', alpha.metricsPath !== null, true);
  eq('alpha 合并了流程路', alpha.flowPath !== null, true);
  eq('alpha 标题来自 project.json', alpha.title, '阿尔法插件');
  eq('alpha 阶段标签人话', alpha.stageLabel, '开发');
  eq('alpha current 透传', alpha.current, 'v0.2.0');
  eq('alpha 未过闸门数量（按闸门数，不按 missing 条数）', alpha.openGates.length, 1);
  const verifyGate = alpha.openGates.find((gate) => gate.name === 'verify');
  eq('未过闸门的 missing 原样给', JSON.stringify(verifyGate?.missing), JSON.stringify(['03-测试与验收.md', '独立复核（不是同一个 agent）']));
  check('alpha project 配置读到了 github', alpha.project?.github === 'someone/alpha');

  console.log('文档齐备度');
  eq('五份交付文档顺序', JSON.stringify(RELEASE_DOCS.map((doc) => doc.file)),
    JSON.stringify(['01-变更说明.md', '02-设计与决策.md', '03-测试与验收.md', '04-发布记录.md', '05-复盘.md']));
  eq('vision/backlog/DECISIONS 都识别', JSON.stringify([alpha.docs.vision, alpha.docs.backlog, alpha.docs.decisions]), JSON.stringify([true, true, true]));
  eq('两个版本目录都扫到', alpha.docs.releases.length, 2);
  eq('当前版本命中 v0.2.0', alpha.docs.currentRelease?.version, 'v0.2.0');
  eq('当前版本缺 03 → have=3+4', alpha.docs.complete.have, 7);
  eq('total=3+5', alpha.docs.complete.total, 8);
  eq('历史版本文件标记正确', JSON.stringify(alpha.docs.currentRelease.files.verify), JSON.stringify(false));

  console.log('单路项目');
  const beta = projects.find((project) => project.name === 'beta');
  eq('beta 没有 metrics 路', beta.metricsPath, null);
  eq('beta historyPath 为 null', beta.historyPath, null);
  eq('beta 没有 project.json 时用 flow.project 当标题', beta.title, 'beta');
  eq('beta 阶段 released 的标签', beta.stageLabel, '已发布');

  const onlyMetrics = projects.find((project) => project.name === 'only-metrics');
  eq('only-metrics 没有 flowPath', onlyMetrics.flowPath, null);
  eq('only-metrics flowOk=false', onlyMetrics.flowOk, false);
  eq('only-metrics 状态未知', onlyMetrics.stageLabel, '未知');
  eq('only-metrics 没有 docs', onlyMetrics.docs, null);

  console.log('坏文件不拖垮');
  const broken = projects.find((project) => project.name === 'broken');
  eq('坏 flow.json → flowOk=false', broken.flowOk, false);
  check('坏 flow.json 的 error 是人话', String(broken.flowError).includes('解析失败'), String(broken.flowError));
  eq('坏 flow.json 仍被发现（有好过静默丢）', Boolean(broken), true);

  console.log('多工作区');
  const ws2 = path.join(root, 'ws2');
  fs.mkdirSync(path.join(ws2, 'metrics/gamma'), { recursive: true });
  fs.writeFileSync(path.join(ws2, 'metrics/gamma/history.jsonl'), `${JSON.stringify({ ts: '2026-12-01T00:00:00.000Z', date: '2026-12-01' })}\n`);
  const multi = discoverProjects({ workspaces: [ws, ws2] });
  check('第二个工作区的项目也出现', multi.some((project) => project.name === 'gamma'), multi.map((project) => project.name).join(','));
  eq('重复工作区不重复项目', discoverProjects({ workspaces: [ws, ws] }).length, projects.length);

  console.log('配置覆盖');
  {
    const alt = path.join(root, 'alt');
    fs.mkdirSync(path.join(alt, 'snapshots/delta'), { recursive: true });
    fs.writeFileSync(path.join(alt, 'snapshots/delta/history.jsonl'), '{}\n');
    const found = discoverProjects({ workspaces: [alt], metricsDir: 'snapshots' });
    eq('自定义 metricsDir 生效', found[0]?.name, 'delta');
    eq('自定义 metricsDir 下的 historyPath', found[0]?.historyPath, path.join(alt, 'snapshots/delta/history.jsonl'));
  }
  check('STAGE_LABELS 覆盖全部阶段', ['propose', 'design', 'build', 'verify', 'release', 'retro', 'released', 'unknown'].every((key) => typeof STAGE_LABELS[key] === 'string'));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
