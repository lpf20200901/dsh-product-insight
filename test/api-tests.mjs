/**
 * api.mjs 的可序列化摘要（compactResults）—— 面板只该看到"哪个项目、成没成、错在哪"。
 */
import { compactResults, createOnboardRoute, registerRoutes, quotaAdviceOf, ONBOARD_PATH, STATE_PATH, REFRESH_PATH } from '../src/api.mjs';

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

// ---------------------------------------------------------------- 撞限额横幅判定

eq('没错误 → null', quotaAdviceOf([], { lastResults: [] }), null);
eq('匿名限额（内存里的采集结果）', quotaAdviceOf([], {
  lastResults: [{ name: 'a', errors: ['github.repo: HTTP 403（匿名限额已用尽，约 11:30 重置）'] }],
}), { kind: 'quota', reset: '11:30' });
eq('匿名限额（落盘的 history.errors 也看）', quotaAdviceOf([
  { history: { errors: ['github.releases: HTTP 403（匿名限额已用尽，约 09:05 重置）'] } },
], null), { kind: 'quota', reset: '09:05' });
eq('有「匿名限额已用尽」但没写重置时间 → 无 reset', quotaAdviceOf([
  { history: { errors: ['匿名限额已用尽'] } },
], null), { kind: 'quota' });
eq('401 → token 失效', quotaAdviceOf([], {
  lastResults: [{ errors: ['github.repo: HTTP 401'] }],
}), { kind: 'token' });
eq('401 优先于限额', quotaAdviceOf([], {
  lastResults: [{ errors: ['HTTP 403（匿名限额已用尽，约 10:00 重置）', 'github.repo: HTTP 401'] }],
}), { kind: 'token' });
eq('lastError 里带限额也算', quotaAdviceOf([], {
  lastError: 'github.repo: HTTP 403（匿名限额已用尽，约 12:00 重置）',
}), { kind: 'quota', reset: '12:00' });
eq('普通错误不触发', quotaAdviceOf([
  { history: { errors: ['github.repo: HTTP 500'] } },
], { lastError: '网络错误', lastResults: [{ errors: ['npm: timeout'] }] }), null);
eq('异常输入不抛', quotaAdviceOf(null, null), null);
eq('可 JSON 往返', JSON.parse(JSON.stringify(quotaAdviceOf([], {
  lastResults: [{ errors: ['HTTP 403（匿名限额已用尽，约 08:00 重置）'] }],
}))), { kind: 'quota', reset: '08:00' });

// ---------------------------------------------------------------- 接入向导路由

function fakeReq(bodyText, { method = 'POST', remoteAddress = '127.0.0.1' } = {}) {
  return {
    method,
    socket: { remoteAddress },
    async *[Symbol.asyncIterator]() {
      if (bodyText) yield Buffer.from(bodyText, 'utf8');
    },
  };
}

function fakeRes() {
  const res = { statusCode: 0, headers: {}, body: '' };
  res.writeHead = (status, headers) => {
    res.statusCode = status;
    Object.assign(res.headers, headers || {});
  };
  res.end = (text) => {
    res.body += String(text ?? '');
  };
  return res;
}

async function callOnboard(route, bodyText, options) {
  const res = fakeRes();
  await route.handler(fakeReq(bodyText, options), res);
  let payload = null;
  try {
    payload = JSON.parse(res.body);
  } catch {
    payload = null;
  }
  return { status: res.statusCode, payload };
}

eq('路由路径固定', ONBOARD_PATH, '/dsh-product-insight/onboard');

const onboardCalls = [];
const onboardRoute = createOnboardRoute(async (name, options) => {
  onboardCalls.push({ name, options });
  return { ok: true, wrote: [name], steps: [] };
});

const okCall = await callOnboard(onboardRoute, JSON.stringify({ name: 'demo', what: 'metrics' }));
eq('正常接入 → 200', okCall.status, 200);
eq('正常接入 → ok 透传', okCall.payload?.ok, true);
eq('name 原样传给接入函数', onboardCalls[0]?.name, 'demo');
eq('what=metrics 原样传', onboardCalls[0]?.options?.what, 'metrics');

await callOnboard(onboardRoute, JSON.stringify({ name: 'demo2', what: 'bogus' }));
eq('非法 what 归一为 null（两处都补）', onboardCalls[1]?.options?.what, null);

const before = onboardCalls.length;
const noName = await callOnboard(onboardRoute, JSON.stringify({ what: 'flow' }));
eq('缺 name → ok:false', noName.payload?.ok, false);
eq('缺 name 不调用接入函数', onboardCalls.length, before);

const whitespace = await callOnboard(onboardRoute, JSON.stringify({ name: '   ' }));
eq('空白 name 也拒绝', whitespace.payload?.ok, false);

const forbidden = await callOnboard(onboardRoute, JSON.stringify({ name: 'demo' }), { remoteAddress: '10.0.0.7' });
eq('非本机来源 → 403', forbidden.status, 403);

const wrongMethod = await callOnboard(onboardRoute, '', { method: 'GET' });
eq('非 POST → 405', wrongMethod.status, 405);

const brokenRoute = createOnboardRoute(async () => {
  throw new Error('磁盘满了');
});
const broken = await callOnboard(brokenRoute, JSON.stringify({ name: 'demo' }));
eq('接入抛错 → 500', broken.status, 500);
check('接入抛错带可读原因', String(broken.payload?.error || '').includes('磁盘满了'));

// registerRoutes：三条路由，顺序固定 state → refresh → onboard
const seen = [];
const seenAuth = [];
const fakeWebServer = { register(route) { seen.push(route.path); seenAuth.push(route.auth); return () => {}; } };
registerRoutes(fakeWebServer, {
  state: async () => ({ ok: true }),
  refresh: async () => ({ ok: true }),
  onboard: async () => ({ ok: true }),
});
eq('注册三条路由（含接入）', seen, [STATE_PATH, REFRESH_PATH, ONBOARD_PATH]);
eq('三条路由都声明了宿主路由准入 auth: required', seenAuth, ['required', 'required', 'required']);

if (failures.length) {
  console.error(`\n${failures.length} 条失败 / ${passed + failures.length} 条断言`);
  process.exit(1);
}
console.log(`api-tests: ${passed} 条断言全过`);
