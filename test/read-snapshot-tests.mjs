#!/usr/bin/env node
/**
 * 读 `metrics/<项目>/history.jsonl` —— 这份文件会被手改、被别的脚本追加、会有半截行，
 * 所以这里钉的都是"坏输入不能让整页崩"。
 *
 * 跑：node test/read-snapshot-tests.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';

import {
  parseHistoryText,
  latestPerDate,
  readHistory,
  downloadsOf,
  lastSnapshot,
} from '../src/read-snapshot.mjs';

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
function j(value) {
  return JSON.stringify(value);
}

const row = (date, total = 0, extra = {}) => ({
  ts: `${date}T01:00:00.000Z`,
  date,
  releases: { 'v1.0.0': { downloads: total } },
  ...extra,
});

console.log('parseHistoryText');
{
  const text = [
    j(row('2026-12-01', 10)),
    '',
    '   ',
    '{"broken": ',
    '[1,2,3]',
    '"just a string"',
    '{"no":"ts or date"}',
    j(row('2026-12-02', 20)),
    'not json at all',
  ].join('\n');
  const rows = parseHistoryText(text);
  eq('只有两条合法', rows.length, 2);
  eq('第一条日期', rows[0].date, '2026-12-01');
  eq('第二条日期', rows[1].date, '2026-12-02');
  check('坏行不抛', true);
  eq('空输入 → []', parseHistoryText('').length, 0);
  eq('null 输入 → []', parseHistoryText(null).length, 0);
  const crlf = parseHistoryText(`${j(row('2026-12-03'))}\r\n${j(row('2026-12-04'))}\r\n`);
  eq('CRLF 也认', crlf.length, 2);
  const tsOnly = parseHistoryText(j({ ts: '2026-12-05T00:00:00.000Z', total: 1 }));
  eq('只有 ts 也算合法（date 可回填）', tsOnly.length, 1);
  const dateOnly = parseHistoryText(j({ date: '2026-12-05' }));
  eq('只有 date 也算合法', dateOnly.length, 1);
}

console.log('latestPerDate');
{
  const rows = [
    row('2026-12-02', 10),
    row('2026-12-01', 5),
    row('2026-12-02', 30),
    { ts: '2026-12-03T00:00:00.000Z', releases: {} },
  ];
  const list = latestPerDate(rows);
  eq('同一天只留一条', list.length, 3);
  eq('同日取最后一条（不是第一条）', list[1].releases['v1.0.0'].downloads, 30);
  eq('按日期升序', j(list.map((item) => item.date)), j(['2026-12-01', '2026-12-02', '2026-12-03']));
  eq('缺 date 的从 ts 回填', list[2].date, '2026-12-03');
  eq('空输入', latestPerDate([]).length, 0);
}

console.log('downloadsOf');
{
  eq('对象形态', j(downloadsOf({ releases: { 'v1.0.0': { downloads: 3 }, 'v1.1.0': 7 } })), j({ 'v1.0.0': 3, 'v1.1.0': 7 }));
  eq('数字形态', j(downloadsOf({ releases: { 'v1.0.0': 12 } })), j({ 'v1.0.0': 12 }));
  eq('非法值跳过', j(downloadsOf({ releases: { a: null, b: {}, c: 'x', d: 5 } })), j({ d: 5 }));
  eq('没有 releases → {}', j(downloadsOf({})), '{}');
  eq('null → {}', j(downloadsOf(null)), '{}');
  eq('非对象 releases → {}', j(downloadsOf({ releases: 'x' })), '{}');
}

console.log('lastSnapshot');
{
  const list = [row('2026-12-01', 1), row('2026-12-02', 2)];
  eq('取最后一天', lastSnapshot(list).date, '2026-12-02');
  eq('空 → null', lastSnapshot([]), null);
  eq('同一天多条取最后', lastSnapshot([row('2026-12-02', 1), row('2026-12-02', 9)]).releases['v1.0.0'].downloads, 9);
}

/* ------------------------------------------------------------------ 文件 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dpi-history-'));

try {
  const missing = await readHistory(path.join(root, 'nope/history.jsonl'));
  eq('文件不存在 → ok=false（不抛）', missing.ok, false);
  eq('文件不存在 → 人话错误', missing.error, '没有历史快照');
  eq('文件不存在 → 空数组', missing.rows.length, 0);

  const file = path.join(root, 'metrics/proj/history.jsonl');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, `${[row('2026-12-01', 1), row('2026-12-02', 2)].map((item) => j(item)).join('\n')}\n`, 'utf8');
  const read = await readHistory(file);
  eq('正常读取 ok', read.ok, true);
  eq('正常读取行数', read.rows.length, 2);
  eq('没有截断', read.truncated, false);
  eq('size 是文件字节数', read.size > 0, true);

  console.log('超长文件只读尾部');
  {
    const bigFile = path.join(root, 'big/history.jsonl');
    await fsp.mkdir(path.dirname(bigFile), { recursive: true });
    const lines = [];
    for (let index = 0; index < 200; index += 1) {
      const day = String((index % 28) + 1).padStart(2, '0');
      const month = String((index % 12) + 1).padStart(2, '0');
      lines.push(j(row(`2026-${day === '01' ? month : month}-${day}`, index)));
    }
    await fsp.writeFile(bigFile, `${lines.join('\n')}\n`, 'utf8');
    const tail = await readHistory(bigFile, { maxBytes: 500 });
    eq('超限 → truncated=true', tail.truncated, true);
    check('丢弃尾部切片里的半截行后仍能解析', tail.rows.length > 0, `rows=${tail.rows.length}`);
    check('尾部行数少于 200（确实只读了尾巴）', tail.rows.length < 200, `rows=${tail.rows.length}`);
    check('每一行都能 JSON.parse', tail.rows.every((item) => typeof item.ts === 'string'));
  }

  console.log('目录当文件读');
  {
    const dirAsFile = await readHistory(path.join(root, 'metrics'));
    eq('目录 → ok=false（不抛）', dirAsFile.ok, false);
    check('目录 → 错误可读', String(dirAsFile.error).length > 0, String(dirAsFile.error));
  }

  console.log('权限/其他 IO 错误');
  {
    const unreadable = path.join(root, 'unreadable.bin');
    await fsp.writeFile(unreadable, 'x');
    const result = await readHistory(unreadable);
    check('内容不是 JSONL 时坏行跳过而不是报错', result.ok === true && result.rows.length === 0, j({ ok: result.ok, rows: result.rows.length }));
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
