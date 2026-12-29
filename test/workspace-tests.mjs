#!/usr/bin/env node
/**
 * 工作区目录解析 —— DSH 0.4.0 起 Workspace 不再有 path/root（只记 defaultEnvironmentId）。
 * 这里钉住：新形状走 environments.mainDirectory，旧形状退回 path/root，缺的/抛错的不能拖垮整张看板。
 * 跑：node test/workspace-tests.mjs
 */
import { workspacePathsOf } from '../src/workspaces.mjs';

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
function eqList(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  check(name, a === b, `期望 ${b}，实际 ${a}`);
}

console.log('DSH 0.4.0：Workspace 只有 defaultEnvironmentId');
{
  const registry = {
    list: () => [
      { id: 'w1', defaultEnvironmentId: 'env-1', title: 'ai' },
      { id: 'w2', defaultEnvironmentId: 'env-2', title: 'work' },
    ],
    environments: {
      mainDirectory: (id) => ({ 'env-1': 'D:/idea2023/ai', 'env-2': 'D:/work' }[id]),
    },
  };
  eqList('从 environments.mainDirectory 取目录（保序）', workspacePathsOf(registry), ['D:/idea2023/ai', 'D:/work']);
}

console.log('旧宿主：仍认 path / root');
eqList('path 与 root 都认', workspacePathsOf({
  list: () => [{ path: 'D:/old' }, { root: 'D:/legacy' }],
}), ['D:/old', 'D:/legacy']);

console.log('兜底与容错');
eqList('有 defaultEnvironmentId 但没有 environments → 退回 path', workspacePathsOf({
  list: () => [{ defaultEnvironmentId: 'x', path: 'D:/p' }],
}), ['D:/p']);
{
  let reported = 0;
  const registry = {
    list: () => [{ defaultEnvironmentId: 'gone' }],
    environments: { mainDirectory: () => { throw new Error('EnvironmentUnknownError'); } },
  };
  eqList('环境已删（mainDirectory 抛错）→ 跳过这一项', workspacePathsOf(registry, () => { reported += 1; }), []);
  check('错误通过 onError 报出来', reported === 1);
}
eqList('mainDirectory 抛错但有 path → 用 path', workspacePathsOf({
  list: () => [{ defaultEnvironmentId: 'gone', path: 'D:/still' }],
  environments: { mainDirectory: () => { throw new Error('gone'); } },
}), ['D:/still']);
eqList('字符串项也认', workspacePathsOf({ list: () => [' D:/s '] }), ['D:/s']);
eqList('缺字段 / 非对象 → 跳过', workspacePathsOf({
  list: () => [null, 42, { path: '' }, { path: '  ok  ' }, {}],
}), ['ok']);
eqList('空列表 → []', workspacePathsOf({ list: () => [] }), []);
check('null registry → []', JSON.stringify(workspacePathsOf(null)) === '[]');
check('没有 list → []', JSON.stringify(workspacePathsOf({})) === '[]');
check('list 不是函数 → []', JSON.stringify(workspacePathsOf({ list: 1 })) === '[]');
{
  let reported = 0;
  eqList('list() 抛错 → []', workspacePathsOf({ list: () => { throw new Error('boom'); } }, () => { reported += 1; }), []);
  check('list() 抛错会报给 onError', reported === 1);
}
eqList('list() 返回非数组 → []', workspacePathsOf({ list: () => 'x' }), []);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
