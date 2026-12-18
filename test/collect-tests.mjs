#!/usr/bin/env node
/**
 * 采集层：域名白名单、市场条目解析、编排与互斥、写行。
 *
 * ⚠️ 这里**不许发出任何真实网络请求**：所有 provider 都注入假 `fetchImpl`，
 * 它还会记录调用过的地址，用来证明"只打了白名单里那五个域名"。
 *
 * 跑：node test/collect-tests.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';

import {
  ALLOWED_HOSTS,
  MARKET_RAW_BASE,
  marketEntryUrl,
  assertAllowedUrl,
  getJson,
  pinFromEntryText,
  makeProviders,
  hasRemote,
  resolveGithubToken,
} from '../src/collect/providers.mjs';
import { buildRow, appendSnapshot } from '../src/collect/append.mjs';
import { collectProjects, runExclusive, isCollecting } from '../src/collect/index.mjs';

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

/* ------------------------------------------------------------- 假 fetch */
function response(body, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      if (typeof body === 'string') return JSON.parse(body);
      return body;
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

/** 按 URL 里的片段匹配夹具；未命中直接抛（证明没有打到意料外的地址）。 */
function fakeFetch(fixtures) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    for (const [needle, value] of Object.entries(fixtures)) {
      if (url.includes(needle)) {
        return typeof value === 'function' ? value(url) : response(value);
      }
    }
    throw new Error(`没有为这个地址准备夹具：${url}`);
  };
  impl.calls = calls;
  return impl;
}

const GOOD_FIXTURES = {
  'api.github.com/repos/o/r/releases?per_page=30': [
    { tag_name: 'v1.3.4', draft: false, assets: [{ download_count: 10, size: 100 }, { download_count: 5, size: 50 }], published_at: '2026-12-01T00:00:00Z' },
    { tag_name: 'v1.0.0', draft: false, assets: [{ download_count: 7, size: 70 }], published_at: '2026-09-01T00:00:00Z' },
    { tag_name: 'v2.0.0-draft', draft: true, assets: [] },
  ],
  'api.github.com/repos/o/r': { stargazers_count: 5, forks_count: 1, subscribers_count: 2, open_issues_count: 0, pushed_at: '2026-12-03T00:00:00Z' },
  'gitee.com/api/v5/repos/o/r/releases?per_page=30': [
    { tag_name: 'v1.3.4', assets: [{ download_count: 3 }] },
    { tag_name: 'v1.0.0', assets: [] },
  ],
  'gitee.com/api/v5/repos/o/r': { stargazers_count: 9, forks_count: 0, watchers_count: 1, open_issues_count: 2 },
  'registry.npmjs.org/pkg': { 'dist-tags': { latest: '1.3.4' }, versions: { '1.0.0': {}, '1.3.4': {} }, time: { created: '2026-09-01T00:00:00Z', modified: '2026-12-01T00:00:00Z' } },
  'api.npmjs.org/downloads/point/last-day/pkg': { downloads: 4 },
  'api.npmjs.org/downloads/point/last-week/pkg': { downloads: 50 },
  'api.npmjs.org/downloads/point/last-month/pkg': { downloads: 300 },
  'raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/data/plugins/o__r.yml': 'name: r\ncategory: testing\ntarball: https://github.com/o/r/releases/download/v1.3.4/r-1.3.4.tgz\n',
  // 回退路径：raw 不计入 GitHub API 配额（首选），冷启动偶发超时/失败才退回 contents API
  'api.github.com/repos/awesome-dsh-plugin/awesome-dsh-plugin/contents/data/plugins/o__r.yml': {
    encoding: 'base64',
    content: Buffer.from('name: r\ncategory: testing\ntarball: https://github.com/o/r/releases/download/v1.3.4/r-1.3.4.tgz\n', 'utf8').toString('base64'),
  },
};

const PROJECT = {
  github: 'o/r',
  gitee: 'o/r',
  npm: 'pkg',
};

console.log('域名白名单');
{
  eq('白名单正好五个域名', ALLOWED_HOSTS.length, 5);
  eq('五个域名逐字一致', j([...ALLOWED_HOSTS].sort()),
    j(['api.github.com', 'api.npmjs.org', 'gitee.com', 'raw.githubusercontent.com', 'registry.npmjs.org']));
  for (const host of ALLOWED_HOSTS) {
    check(`https://${host} 放行`, (() => {
      try {
        assertAllowedUrl(`https://${host}/x`);
        return true;
      } catch {
        return false;
      }
    })());
  }
  const reject = (url) => {
    try {
      assertAllowedUrl(url);
      return false;
    } catch {
      return true;
    }
  };
  check('http 拒绝', reject('http://api.github.com/x'));
  check('陌生域名拒绝', reject('https://evil.example.com/x'));
  check('非 URL 拒绝', reject('not a url'));
  check('带端口的同域放行（hostname 仍一致）', !reject('https://api.github.com:443/x'));
}

console.log('marketEntryUrl');
eq('显式 marketUrl 优先', marketEntryUrl({ github: 'o/r', marketUrl: 'https://x.example/e.yml' }), 'https://x.example/e.yml');
eq('按 owner__repo 拼', marketEntryUrl({ github: 'o/r' }), `${MARKET_RAW_BASE}o__r.yml`);
eq('没有 github → null', marketEntryUrl({ gitee: 'o/r' }), null);
eq('github 不是 owner/repo → null', marketEntryUrl({ github: 'o/r/extra' }), null);
eq('null 输入 → null', marketEntryUrl(null), null);

console.log('pinFromEntryText');
eq('标准 tarball 行', pinFromEntryText('name: x\ntarball: https://github.com/o/r/releases/download/v1.1.0/x.tgz\n'), 'v1.1.0');
eq('带引号也认', pinFromEntryText('tarball: "https://github.com/o/r/releases/download/v1.2.0/x.tgz"'), 'v1.2.0');
eq('没有 tarball → null', pinFromEntryText('name: x\ncategory: testing\n'), null);
eq('大小写不同不认', pinFromEntryText('Tarball: https://github.com/o/r/releases/download/v1.0.0/x.tgz'), null);
eq('非字符串 → null', pinFromEntryText(null), null);
eq('tarball 里没有 /download/ → null', pinFromEntryText('tarball: https://example.com/x.tgz'), null);

console.log('makeProviders');
{
  const providers = makeProviders({ project: { ...PROJECT, marketUrl: `${MARKET_RAW_BASE}o__r.yml` } });
  eq('七个 provider 且顺序固定', j(providers.map((provider) => provider.key)),
    j(['github.repo', 'github.releases', 'gitee.repo', 'gitee.releases', 'npm.meta', 'npm.downloads', 'market.pin']));
  check('每个 provider 都有 label 与 run', providers.every((provider) => typeof provider.label === 'string' && typeof provider.run === 'function'));
  eq('没有 github 就没有 github provider', makeProviders({ project: { npm: 'p' } }).filter((provider) => provider.key.startsWith('github.')).length, 0);
  eq('只有市场地址也能成 provider', makeProviders({ project: { marketUrl: `${MARKET_RAW_BASE}x.yml` } }).map((provider) => provider.key).join(','), 'market.pin');
  eq('空项目 → 没有 provider', makeProviders({ project: {} }).length, 0);
}

console.log('hasRemote');
eq('有 github', hasRemote({ github: 'o/r' }), true);
eq('只有 npm 也算', hasRemote({ npm: 'p' }), true);
eq('空白不算', hasRemote({ github: '  ' }), false);
eq('只有 gitee', hasRemote({ gitee: 'o/r' }), true);
eq('null → false', hasRemote(null), false);

console.log('getJson 只在白名单内发请求');
{
  const fetchImpl = fakeFetch({ 'api.github.com/repos/o/r': { ok: 1 } });
  const data = await getJson('https://api.github.com/repos/o/r', { fetchImpl });
  eq('返回 JSON', data.ok, 1);
  await (async () => {
    const before = fetchImpl.calls.length;
    let thrown = null;
    try {
      await getJson('https://evil.example.com/x', { fetchImpl });
    } catch (error) {
      thrown = error;
    }
    check('非白名单直接抛，根本没发请求', thrown !== null && fetchImpl.calls.length === before, String(thrown?.message));
  })();
  await (async () => {
    let thrown = null;
    try {
      await getJson('https://api.github.com/x', { fetchImpl: async () => response({}, { status: 500 }) });
    } catch (error) {
      thrown = error;
    }
    check('非 2xx → 抛 HTTP 500', thrown?.message === 'HTTP 500', String(thrown?.message));
  })();
  await (async () => {
    const text = await getJson('https://api.github.com/x', {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ v: 1 }) }),
    });
    eq('自带 fetch 形态也能用', text.v, 1);
  })();
}

/* ------------------------------------------------------------------ 编排 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dpi-collect-'));
const now = new Date('2026-12-04T01:00:00.000Z');

try {
  console.log('buildRow');
  {
    const row = buildRow({ name: 'p', now });
    eq('date 是本地日期', typeof row.date, 'string');
    eq('ts 是 ISO', row.ts, now.toISOString());
    eq('拿不到的渠道写 null 不写 0', row.github, null);
    eq('releases 默认 null', row.releases, null);
    eq('errors 默认空数组', j(row.errors), '[]');
    eq('comparators 保留空对象', j(row.comparators), '{}');
    const withData = buildRow({ name: 'p', now, collected: { github: { stars: 1 }, releases: { 'v1.0.0': { downloads: 2 } } }, errors: ['x: y'] });
    eq('带数据时只放有值的字段', withData.gitee, null);
    eq('errors 透传', j(withData.errors), j(['x: y']));
  }

  console.log('appendSnapshot');
  {
    const file = path.join(root, 'metrics/p/history.jsonl');
    await appendSnapshot(file, buildRow({ name: 'p', now }));
    await appendSnapshot(file, buildRow({ name: 'p', now: new Date(now.getTime() + 86400000) }));
    const lines = (await fsp.readFile(file, 'utf8')).trim().split('\n');
    eq('一次采集追加一行', lines.length, 2);
    check('每行都是合法 JSON', lines.every((line) => {
      try {
        JSON.parse(line);
        return true;
      } catch {
        return false;
      }
    }));
    check('每一行都以换行结尾（TRUNCATE 半行不会吞掉下一条）', (await fsp.readFile(file, 'utf8')).endsWith('\n'));
    let thrown = null;
    try {
      await appendSnapshot(null, buildRow({ name: 'p' }));
    } catch (error) {
      thrown = error;
    }
    check('没有路径时抛人话', String(thrown?.message).includes('history.jsonl'), String(thrown?.message));
  }

  console.log('collectProjects — 全部成功');
  const goodHistory = path.join(root, 'metrics/good/history.jsonl');
  {
    const fetchImpl = fakeFetch(GOOD_FIXTURES);
    const result = await collectProjects(
      [{ name: 'good', project: PROJECT, historyPath: goodHistory }],
      { fetchImpl, now },
    );
    eq('一项结果', result.results.length, 1);
    const item = result.results[0];
    eq('成功', item.ok, true);
    eq('没有错误', item.errors.length, 0);
    eq('GitHub star', item.row.github.stars, 5);
    eq('Release 取件按资产求和', item.row.releases['v1.3.4'].downloads, 15);
    eq('draft 被排除', item.row.releases['v2.0.0-draft'], undefined);
    eq('Gitee 取件', item.row.giteeReleases['v1.3.4'], 3);
    eq('npm 最新版', item.row.npm.version, '1.3.4');
    eq('npm 版本列表', j(item.row.npm.versions), j(['1.0.0', '1.3.4']));
    eq('npm 周下载', item.row.npm.lastWeek, 50);
    eq('市场钉的版本', item.row.market.pin, 'v1.3.4');
    check('落盘一行', fs.existsSync(goodHistory));
    check('所有请求都在白名单域名内', fetchImpl.calls.every((url) => {
      try {
        assertAllowedUrl(url);
        return true;
      } catch {
        return false;
      }
    }), fetchImpl.calls.join(' '));
    eq('请求数 = github 2 + gitee 2 + npm 4（meta + 三个下载窗口）+ 市场 1', fetchImpl.calls.length, 9);
    check('市场先走 raw（不计入 GitHub API 配额）',
      fetchImpl.calls.some((url) => url.includes('raw.githubusercontent.com')), fetchImpl.calls.join(' '));
    check('happy path 没打 contents API（省 1 次配额）',
      !fetchImpl.calls.some((url) => url.includes('contents/data/plugins/o__r.yml')), fetchImpl.calls.join(' '));
  }

  console.log('collectProjects — raw 失败时退回 contents API');
  {
    const fixtures = { ...GOOD_FIXTURES };
    delete fixtures['raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/data/plugins/o__r.yml'];
    const file = path.join(root, 'metrics/fallback/history.jsonl');
    const fetchImpl = fakeFetch(fixtures);
    const result = await collectProjects(
      [{ name: 'fallback', project: PROJECT, historyPath: file }],
      { fetchImpl, now },
    );
    const item = result.results[0];
    eq('整体成功', item.ok, true);
    eq('市场钉版从 contents 兜底拿到', item.row.market.pin, 'v1.3.4');
    check('raw 真的被打了一次', fetchImpl.calls.filter((url) => url.includes('raw.githubusercontent.com')).length === 1, fetchImpl.calls.join(' '));
    check('contents 真的被打了一次', fetchImpl.calls.filter((url) => url.includes('contents/data/plugins/o__r.yml')).length === 1, fetchImpl.calls.join(' '));
  }

  console.log('collectProjects — 市场条目不存在（raw 404）不再打 contents API');
  {
    const fixtures = {
      ...GOOD_FIXTURES,
      'raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/data/plugins/o__r.yml': () => response('404: Not Found', { status: 404 }),
    };
    const file = path.join(root, 'metrics/missing-market/history.jsonl');
    const fetchImpl = fakeFetch(fixtures);
    const result = await collectProjects(
      [{ name: 'missing-market', project: PROJECT, historyPath: file }],
      { fetchImpl, now },
    );
    const item = result.results[0];
    eq('其余渠道成功', item.ok, true);
    eq('市场留 null（不补 0）', item.row.market, null);
    check('错误说清是条目不存在', item.errors.some((line) => line.startsWith('market.pin: 市场条目不存在')), item.errors.join(' | '));
    check('没有去打 contents API（raw 404 已确定条目不存在，不打一次也要花配额的请求）',
      !fetchImpl.calls.some((url) => url.includes('contents/data/plugins/o__r.yml')), fetchImpl.calls.join(' '));
  }

  console.log('getJson — 403 匿名配额用尽时把重置时间写进错误');
  {
    const resetSeconds = Math.floor(new Date('2026-12-14T04:02:00Z').getTime() / 1000);
    const headerMap = new Map([['x-ratelimit-remaining', '0'], ['x-ratelimit-reset', String(resetSeconds)]]);
    const fake403 = async () => ({
      ok: false,
      status: 403,
      headers: { get: (name) => headerMap.get(String(name).toLowerCase()) ?? null },
      async json() { return {}; },
      async text() { return ''; },
    });
    let message = '';
    try { await getJson('https://api.github.com/repos/o/r', { fetchImpl: fake403 }); } catch (error) { message = error.message; }
    check('错误里带「匿名限额已用尽」', message.includes('匿名限额已用尽'), message);
    check('错误里带重置时间 12:02', message.includes('12:02'), message);
    check('仍是 HTTP 403 开头（老断言不破）', message.startsWith('HTTP 403'), message);
    const plain403 = async () => ({ ok: false, status: 403, async json() { return {}; }, async text() { return ''; } });
    let plain = '';
    try { await getJson('https://api.github.com/repos/o/r', { fetchImpl: plain403 }); } catch (error) { plain = error.message; }
    eq('普通 403（没有 remaining=0）不瞎说是配额', plain, 'HTTP 403');
  }

  console.log('resolveGithubToken — 显式配置 → GITHUB_TOKEN → GH_TOKEN → 匿名');
  eq('显式配置优先', resolveGithubToken(' cfg ', { GITHUB_TOKEN: 'env' }), 'cfg');
  eq('没配读 GITHUB_TOKEN', resolveGithubToken('', { GITHUB_TOKEN: 'g1', GH_TOKEN: 'g2' }), 'g1');
  eq('再退 GH_TOKEN', resolveGithubToken(undefined, { GH_TOKEN: 'g2' }), 'g2');
  eq('都没有 → 空串（匿名）', resolveGithubToken('', {}), '');
  eq('空白串不算配了', resolveGithubToken('   ', { GITHUB_TOKEN: 'g1' }), 'g1');

  console.log('makeProviders — githubToken 只带给 api.github.com');
  {
    const inner = fakeFetch(GOOD_FIXTURES);
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url, headers: init?.headers ?? {} });
      return inner(url);
    };
    const providers = makeProviders({
      project: { ...PROJECT, marketUrl: `${MARKET_RAW_BASE}o__r.yml` },
      fetchImpl,
      githubToken: 'tok123',
    });
    for (const provider of providers) { try { await provider.run(); } catch { /* 有夹具，正常不会抛 */ } }
    const ghCalls = seen.filter((call) => call.url.startsWith('https://api.github.com/'));
    const other = seen.filter((call) => !call.url.startsWith('https://api.github.com/'));
    check('至少打了 GitHub API', ghCalls.length >= 2);
    check('GitHub API 请求带 Bearer token', ghCalls.every((call) => call.headers.authorization === 'Bearer tok123'), JSON.stringify(ghCalls.map((call) => call.headers)));
    check('非 GitHub 请求不带 authorization', other.length > 0 && other.every((call) => !('authorization' in call.headers)));
    check('raw 请求也不带 authorization', other.filter((call) => call.url.includes('raw.githubusercontent.com')).every((call) => !('authorization' in call.headers)));
    seen.length = 0;
    const anon = makeProviders({ project: { ...PROJECT, marketUrl: `${MARKET_RAW_BASE}o__r.yml` }, fetchImpl });
    for (const provider of anon) { try { await provider.run(); } catch { /* 同上 */ } }
    check('不配 token → 没有任何 authorization 头', seen.every((call) => !('authorization' in call.headers)));
  }

  console.log('collectProjects — PR status 复用同一轮 releases（省掉 per_page=5 那次）');
  {
    const fixtures = {
      ...GOOD_FIXTURES,
      'api.github.com/repos/o/r/pulls/7': {
        title: 't', html_url: 'u', state: 'open', merged: false, mergeable_state: 'clean',
        base: { ref: 'main' }, head: { sha: 'abcdef1234567890' }, updated_at: '2026-12-01T00:00:00Z',
      },
      'api.github.com/repos/o/r/commits/abcdef1234567890/check-runs': { check_runs: [] },
    };
    const fetchImpl = fakeFetch(fixtures);
    const result = await collectProjects(
      [{ name: 'prreuse', workspace: root, project: { ...PROJECT, prs: [{ label: '市场', repo: 'o/r', number: 7, version: 'v1.3.4' }] }, historyPath: path.join(root, 'metrics/prreuse/history.jsonl') }],
      { fetchImpl, now },
    );
    const item = result.results[0];
    eq('整体成功', item.ok, true);
    check('没有错误', j(item.errors) === '[]', j(item.errors));
    check('没有单独查 per_page=5 的 releases', !fetchImpl.calls.some((url) => url.includes('releases?per_page=5')), fetchImpl.calls.join(' '));
    const prJson = JSON.parse(fs.readFileSync(path.join(root, 'metrics/prreuse/pr-status.json'), 'utf8'));
    eq('pr-status 的 release 复用 ③ 的列表（v1.3.4）', prJson.release.tag, 'v1.3.4');
    eq('pr-status 的 PR 数', prJson.prs.length, 1);
  }

  console.log('collectProjects — 单点失败不拖垮');
  {
    const fixtures = {
      ...GOOD_FIXTURES,
      'gitee.com/api/v5/repos/o/r/releases?per_page=30': () => response({ error: 'not found' }, { status: 404 }),
      'gitee.com/api/v5/repos/o/r': () => response({ error: 'not found' }, { status: 404 }),
    };
    const file = path.join(root, 'metrics/partial/history.jsonl');
    const result = await collectProjects(
      [{ name: 'partial', project: PROJECT, historyPath: file }],
      { fetchImpl: fakeFetch(fixtures), now },
    );
    const item = result.results[0];
    eq('整体仍算成功（其他渠道拿到了）', item.ok, true);
    eq('两条 gitee 失败各记一条', item.errors.length, 2);
    check('错误带渠道名与状态码', item.errors.some((line) => line.startsWith('gitee.repo: HTTP 404')), item.errors.join(' | '));
    eq('gitee 没数据 → null（不补 0）', item.row.gitee, null);
    eq('giteeReleases 没数据 → null', item.row.giteeReleases, null);
    check('仍然落盘', fs.existsSync(file));
  }

  console.log('collectProjects — 全部失败不写脏行');
  {
    const file = path.join(root, 'metrics/dead/history.jsonl');
    const fetchImpl = async () => {
      throw new Error('ECONNREFUSED');
    };
    const result = await collectProjects(
      [{ name: 'dead', project: PROJECT, historyPath: file }],
      { fetchImpl, now },
    );
    const item = result.results[0];
    eq('全失败 → ok=false', item.ok, false);
    eq('说明不写快照', item.reason, '全部渠道都失败了，不写快照');
    eq('一个文件都没建', fs.existsSync(path.dirname(file)), false);
  }

  console.log('collectProjects — 下载渠道全灭（配额 403）时不写 0 值脏行');
  {
    const file = path.join(root, 'metrics/quota/history.jsonl');
    // npm 与市场条目照常成功，GitHub/Gitee 全部 403 —— 2026-12-14 真实事故形态
    const fetchImpl = fakeFetch({
      'registry.npmjs.org/pkg': { 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': {} }, time: {} },
      'api.npmjs.org/downloads/point/last-day/pkg': { downloads: 3 },
      'raw.githubusercontent.com': 'url: https://example.test/x.yml',
    });
    const result = await collectProjects(
      [{ name: 'quota', project: PROJECT, historyPath: file }],
      { fetchImpl, now },
    );
    const item = result.results[0];
    eq('下载渠道全灭 → ok=false', item.ok, false);
    check('原因写明配额/保留上一条', /下载渠道全部失败/.test(item.reason || ''));
    eq('不写快照（文件不存在）', fs.existsSync(file), false);
  }

  console.log('collectProjects — GitHub 全灭但 Gitee/npm 成功时也不写（2026-12-18 升级管家空数据事故）');
  {
    const file = path.join(root, 'metrics/gh-missing/history.jsonl');
    const fetchImpl = fakeFetch({
      'gitee.com/api/v5/repos/o/r': { stargazers_count: 1, forks_count: 0, watchers_count: 1, open_issues_count: 0 },
      'gitee.com/api/v5/repos/o/r/releases': [{ tag_name: 'v1.0.0', assets: [] }],
      'registry.npmjs.org/pkg': { 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': {} }, time: {} },
      'api.npmjs.org/downloads/point/last-day/pkg': { downloads: 3 },
      'raw.githubusercontent.com': 'url: https://example.test/x.yml',
    });
    const result = await collectProjects(
      [{ name: 'gh-missing', project: PROJECT, historyPath: file }],
      { fetchImpl, now },
    );
    const item = result.results[0];
    eq('没有 GitHub 数据 → ok=false', item.ok, false);
    check('原因写明 GitHub 渠道失败', /GitHub 渠道失败/.test(item.reason || ''), item.reason);
    eq('不写快照（文件不存在）', fs.existsSync(file), false);
  }

  console.log('collectProjects — 没配远程渠道就跳过联网');
  {
    const file = path.join(root, 'metrics/local/history.jsonl');
    const fetchImpl = fakeFetch({});
    const result = await collectProjects(
      [{ name: 'local', project: {}, historyPath: file }],
      { fetchImpl, now, write: false },
    );
    const item = result.results[0];
    eq('跳过而不是失败', item.skipped, true);
    eq('没有发任何请求', fetchImpl.calls.length, 0);
    eq('也没有落盘', fs.existsSync(file), false);
  }

  console.log('collectProjects — write:false 只回结果');
  {
    const file = path.join(root, 'metrics/dry/history.jsonl');
    const result = await collectProjects(
      [{ name: 'dry', project: PROJECT, historyPath: file }],
      { fetchImpl: fakeFetch(GOOD_FIXTURES), now, write: false },
    );
    eq('回结果成功', result.results[0].ok, true);
    eq('但不落盘', fs.existsSync(file), false);
  }

  console.log('collectProjects — 单项目内部异常也被接住');
  {
    const result = await collectProjects(
      [{ name: 'weird', project: { github: 'o/r' }, historyPath: path.join(root, 'metrics/weird/history.jsonl') }],
      { fetchImpl: async () => { throw new Error('boom'); }, now },
    );
    eq('不抛，转成 ok=false', result.results[0].ok, false);
  }

  console.log('runExclusive 互斥');
  {
    eq('空闲时 isCollecting=false', isCollecting(), false);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let runs = 0;
    const first = runExclusive(async () => {
      runs += 1;
      await gate;
      return 'done';
    });
    eq('运行中 isCollecting=true', isCollecting(), true);
    const second = runExclusive(async () => {
      runs += 1;
      return 'should-not-run';
    });
    eq('两次调用拿到同一个 Promise', first === second, true);
    release();
    eq('结果', await first, 'done');
    eq('任务只跑了一次', runs, 1);
    eq('结束后恢复空闲', isCollecting(), false);
    const third = runExclusive(async () => 'again');
    eq('结束后可以再跑', await third, 'again');
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
