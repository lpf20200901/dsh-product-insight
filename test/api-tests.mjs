/**
 * api.mjs 的可序列化摘要（compactResults）—— 面板只该看到"哪个项目、成没成、错在哪"。
 */
import { compactResults } from '../src/api.mjs';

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

// 非数组一律给空数组（面板拿到 undefined 会炸）
eq('null -> []', compactResults(null), []);
eq('undefined -> []', compactResults(undefined), []);
eq('对象 -> []', compactResults({ ok: true }), []);

// 正常项目：只留四类字段，丢掉 data/row 之类的体积
eq('精简字段', compactResults([
  {
    name: 'dsh-memory-delta',
    ok: true,
    skipped: false,
    errors: [],
    row: { ts: '2026-12-07T01:00:00.000Z', github: { stars: 3 } },
  },
]), [{ name: 'dsh-memory-delta', ok: true, skipped: false, errors: [] }]);

// 失败项目：错误按字符串保留，最多 5 条（面板不需要一整串堆栈）
eq('失败 + 错误截断', compactResults([
  { name: 'broken', ok: false, errors: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] },
]), [{ name: 'broken', ok: false, skipped: false, errors: ['a', 'b', 'c', 'd', 'e'] }]);

// 字段缺失 / 类型不对：给安全默认值
eq('缺字段有默认', compactResults([{ name: 'x' }]), [{ name: 'x', ok: false, skipped: false, errors: [] }]);
eq('名字不是字符串', compactResults([{ name: 42, ok: true }]), [{ name: '未知项目', ok: true, skipped: false, errors: [] }]);
eq('错误不是数组', compactResults([{ name: 'x', ok: false, errors: 'boom' }]), [
  { name: 'x', ok: false, skipped: false, errors: [] },
]);
eq('错误项转字符串', compactResults([{ name: 'x', errors: [1, { a: 1 }] }]), [
  { name: 'x', ok: false, skipped: false, errors: ['1', '[object Object]'] },
]);

// 跳过（没配 project.json）要能单独看出来，和失败不是一回事
eq('skipped 保留', compactResults([{ name: 'y', ok: true, skipped: true, errors: [] }]), [
  { name: 'y', ok: true, skipped: true, errors: [] },
]);

// 只认 true：非真值的 ok 一律算失败（宁可误报，也别让面板显示"成功"）
eq('ok 只认 true', compactResults([{ name: 'z', ok: 1 }]), [{ name: 'z', ok: false, skipped: false, errors: [] }]);

// 多项目保序
eq('多项目保序', compactResults([
  { name: 'b', ok: false, errors: ['x'] },
  { name: 'a', ok: true, errors: [] },
]), [
  { name: 'b', ok: false, skipped: false, errors: ['x'] },
  { name: 'a', ok: true, skipped: false, errors: [] },
]);

// 结果必须是可 JSON 序列化的纯数据（/state 直接 JSON.stringify）
const roundTrip = JSON.parse(JSON.stringify(compactResults([{ name: 'n', ok: true, errors: [] }])));
eq('可 JSON 往返', roundTrip, [{ name: 'n', ok: true, skipped: false, errors: [] }]);

if (failures.length) {
  console.error(`\n${failures.length} 条失败 / ${passed + failures.length} 条断言`);
  process.exit(1);
}
console.log(`api-tests: ${passed} 条断言全过`);
