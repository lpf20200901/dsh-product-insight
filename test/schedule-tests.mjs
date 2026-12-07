#!/usr/bin/env node
/**
 * 采集时点计算 —— 纯函数，不需要 DSH、不需要联网。
 *
 * 这里钉的都是**会真的算错时间**的地方：跨天、正好到点、停机补采的 20 小时边界。
 *
 * 跑：node test/schedule-tests.mjs
 */

import {
  parseAt,
  normalizeAt,
  nextRunAt,
  delayUntil,
  shouldCatchUp,
  selectCatchUp,
  waitForProjects,
  needsRetry,
  localDate,
} from '../src/schedule.mjs';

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
/** 数组按内容比：`Object.is` 比的是引用，永远不相等。 */
function eqList(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  check(name, a === b, `期望 ${b}，实际 ${a}`);
}
function local(y, m, d, hh = 0, mm = 0, ss = 0) {
  return new Date(y, m - 1, d, hh, mm, ss, 0);
}

console.log('parseAt');
eq('09:00 → {9,0}', JSON.stringify(parseAt('09:00')), JSON.stringify({ hour: 9, minute: 0 }));
eq('9:05 也认', JSON.stringify(parseAt('9:05')), JSON.stringify({ hour: 9, minute: 5 }));
eq('09:05:00 只取前两段', JSON.stringify(parseAt('09:05:00')), JSON.stringify({ hour: 9, minute: 5 }));
eq('前后空白容忍', JSON.stringify(parseAt('  23:59  ')), JSON.stringify({ hour: 23, minute: 59 }));
eq('24:00 非法', parseAt('24:00'), null);
eq('09:60 非法', parseAt('09:60'), null);
eq('23:59:59.999 多段非法', parseAt('23:59:59.999'), null);
eq('空串非法', parseAt(''), null);
eq('null 非法', parseAt(null), null);
eq('对象非法', parseAt({}), null);
eq('负数非法', parseAt('-1:00'), null);

console.log('normalizeAt');
eq('09:00 原样', normalizeAt('09:00'), '09:00');
eq('9:0 不合法 → 默认 09:00', normalizeAt('9:0'), '09:00');
eq('非法回落自定义默认值', normalizeAt('25:00', '07:30'), '07:30');
eq('null 回落', normalizeAt(null), '09:00');

console.log('nextRunAt');
{
  const now = local(2026, 12, 4, 10, 0);
  const next = nextRunAt('09:00', now);
  eq('今天 09:00 已过 → 明天 09:00', local(2026, 12, 5, 9, 0).getTime(), next.getTime());
}
{
  const now = local(2026, 12, 4, 8, 0);
  const next = nextRunAt('09:00', now);
  eq('今天 09:00 还没到 → 今天', local(2026, 12, 4, 9, 0).getTime(), next.getTime());
}
{
  const now = local(2026, 12, 4, 9, 0, 0);
  const next = nextRunAt('09:00', now);
  eq('正好到点 → 明天（不在整点重复触发）', local(2026, 12, 5, 9, 0).getTime(), next.getTime());
}
{
  const now = local(2026, 12, 31, 23, 30);
  const next = nextRunAt('09:00', now);
  eq('跨年 → 次年 1 月 1 日', local(2027, 1, 1, 9, 0).getTime(), next.getTime());
}
{
  const now = local(2026, 12, 4, 10, 0);
  const next = nextRunAt('99:99', now);
  eq('非法 at 回落 09:00（明天）', local(2026, 12, 5, 9, 0).getTime(), next.getTime());
}
{
  const now = local(2026, 12, 4, 10, 0);
  const next = nextRunAt('09:00', now);
  eq('秒与毫秒清零', next.getSeconds() + next.getMilliseconds(), 0);
}

console.log('delayUntil');
{
  const now = local(2026, 12, 4, 10, 0);
  eq('一小时后 = 3600000', delayUntil(local(2026, 12, 4, 11, 0), now), 3600000);
  eq('已过期 → 0（不返回负数给 setTimeout）', delayUntil(local(2026, 12, 4, 9, 0), now), 0);
  eq('非法目标 → 0', delayUntil('不是日期', now), 0);
}

console.log('shouldCatchUp');
{
  const now = local(2026, 12, 4, 10, 0);
  eq('没有快照 → 一定要采', shouldCatchUp(null, now), true);
  eq('非法 ts → 采（宁可多采一次）', shouldCatchUp('garbage', now), true);
  eq('正好 20 小时 → 不补采（边界按 >）', shouldCatchUp(local(2026, 12, 3, 14, 0), now), false);
  eq('20 小时多一分钟 → 补采', shouldCatchUp(local(2026, 12, 3, 13, 59), now), true);
  eq('刚采过 → 不补采', shouldCatchUp(local(2026, 12, 4, 9, 30), now), false);
  eq('Date 对象同样支持', shouldCatchUp(new Date(local(2026, 12, 1, 9, 0).getTime()), now), true);
  eq('ISO 字符串支持', shouldCatchUp(local(2026, 12, 3, 9, 0).toISOString(), now), true);
  eq('hours<=0 只按"有没有快照"判', shouldCatchUp(local(2026, 12, 4, 9, 59), now, 0), false);
  eq('hours=NaN 同 hours<=0', shouldCatchUp(null, now, Number.NaN), true);
  eq('自定义 1 小时阈值', shouldCatchUp(local(2026, 12, 4, 8, 0), now, 1), true);
}

console.log('selectCatchUp');
{
  const now = local(2026, 12, 4, 10, 0);
  const fresh = local(2026, 12, 4, 9, 30);
  const stale = local(2026, 12, 3, 9, 0);
  eqList('没有项目 → 空数组', selectCatchUp([], now), []);
  eqList('undefined → 空数组', selectCatchUp(undefined, now), []);
  eqList(
    '刚采过的项目不补采',
    selectCatchUp([{ name: 'a', hasHistory: true, lastTs: fresh, hasRemote: true }], now),
    [],
  );
  eqList(
    '超期的项目补采',
    selectCatchUp([{ name: 'a', hasHistory: true, lastTs: stale, hasRemote: true }], now),
    ['a'],
  );
  eqList(
    '超期但没配远程渠道 → 也补采（它本来就有快照，说明以前能采）',
    selectCatchUp([{ name: 'a', hasHistory: true, lastTs: stale, hasRemote: false }], now),
    ['a'],
  );
  eqList(
    '从没采过且没远程 → 跳过（永远采不到，不该反复触发）',
    selectCatchUp([{ name: 'a', hasHistory: false, lastTs: null, hasRemote: false }], now),
    [],
  );
  eqList(
    '从没采过但配了远程 → 首采',
    selectCatchUp([{ name: 'a', hasHistory: false, lastTs: null, hasRemote: true }], now),
    ['a'],
  );
  eqList(
    '混合：只返回需要采的，保持原顺序',
    selectCatchUp(
      [
        { name: 'fresh', hasHistory: true, lastTs: fresh, hasRemote: true },
        { name: 'stale', hasHistory: true, lastTs: stale, hasRemote: true },
        { name: 'brand-new', hasHistory: false, lastTs: null, hasRemote: true },
        { name: 'empty', hasHistory: false, lastTs: null, hasRemote: false },
      ],
      now,
    ),
    ['stale', 'brand-new'],
  );
  eqList(
    '有历史但快照行读不出来（lastTs=null）→ 视为要采',
    selectCatchUp([{ name: 'a', hasHistory: true, lastTs: null, hasRemote: true }], now),
    ['a'],
  );
  eqList(
    '非法条目与空名跳过',
    selectCatchUp(
      [null, {}, { name: '' }, { name: 'ok', hasHistory: true, lastTs: stale, hasRemote: true }],
      now,
    ),
    ['ok'],
  );
  eqList(
    '自定义阈值生效（0.4 小时阈值 → 25 分钟前也补采）',
    selectCatchUp([{ name: 'a', hasHistory: true, lastTs: local(2026, 12, 4, 9, 35), hasRemote: true }], now, 0.4),
    ['a'],
  );
}

console.log('waitForProjects');
{
  const fakeSleep = () => Promise.resolve();
  let calls = 0;
  const first = await waitForProjects(() => { calls += 1; return calls >= 3 ? ['a'] : []; }, { tries: 5, intervalMs: 1, sleep: fakeSleep });
  eqList('等第 3 次才拿到项目 → 返回项目', first, ['a']);
  eq('重试到有项目就停（调了 3 次）', calls, 3);

  let sleeps = 0;
  const empty = await waitForProjects(() => [], { tries: 4, intervalMs: 1, sleep: () => { sleeps += 1; return Promise.resolve(); } });
  eqList('一直拿不到 → 返回空数组', empty, []);
  eq('重试用尽：sleep 次数 = tries - 1', sleeps, 3);

  const immediate = await waitForProjects(() => ['x'], { tries: 9, sleep: fakeSleep });
  eqList('一次就有 → 不睡', immediate, ['x']);

  const nothing = await waitForProjects(() => null, { tries: 2, sleep: fakeSleep });
  eqList('getProjects 返回 null 也不抛', nothing, []);
}

console.log('localDate');
eq('2026-01-05 补零', localDate(local(2026, 1, 5, 0, 30)), '2026-01-05');
eq('2026-12-04', localDate(local(2026, 12, 4, 23, 59)), '2026-12-04');

console.log('needsRetry');
eq('没有结果 → 不重试', needsRetry([]), false);
eq('null → 不重试', needsRetry(null), false);
eq('undefined → 不重试', needsRetry(undefined), false);
eq('全部失败 → 重试', needsRetry([{ ok: false }, { ok: false }]), true);
eq('有成功的 → 不重试', needsRetry([{ ok: false }, { ok: true }]), false);
eq('全成功 → 不重试', needsRetry([{ ok: true }]), false);
eq('已用过重试 → 不再重试', needsRetry([{ ok: false }], true), false);
eq('非真值 ok 视为失败', needsRetry([{ ok: 1 }, {}]), true);
eq('跳过（skipped 但 ok）不算失败', needsRetry([{ ok: true, skipped: true }]), false);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
