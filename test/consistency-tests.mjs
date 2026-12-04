#!/usr/bin/env node
/**
 * 四渠道一致性判定 —— 本插件唯一的"业务规则"，两个真实事故就是它要抓的东西：
 *   ① 市场条目钉在 v1.1.0、仓库已到 v1.3.3；
 *   ② 推荐目录钉在 #v1.0.0。
 *
 * 跑：node test/consistency-tests.mjs
 */

import {
  STATUS,
  parseVersion,
  compareVersions,
  canonicalVersion,
  displayVersion,
  isStagingVersion,
  sortVersionsDesc,
  evaluateChannels,
  summarize,
} from '../src/consistency.mjs';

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
function rowOf(result, tag) {
  return result.rows.find((row) => row.tag === tag) ?? null;
}

console.log('parseVersion / canonicalVersion');
eq('v1.3.4 归一为 1.3.4', canonicalVersion('v1.3.4'), '1.3.4');
eq('1.3.4 原样', canonicalVersion('1.3.4'), '1.3.4');
eq('预发布保留', canonicalVersion('v2.0.0-rc.1'), '2.0.0-rc.1');
eq('不带 v 的预发布', canonicalVersion('2.0.0-rc.1'), '2.0.0-rc.1');
eq('build 元数据被剥掉', canonicalVersion('1.3.4+build.7'), '1.3.4');
eq('脏字符串原样（去空白）', canonicalVersion('  latest  '), 'latest');
eq('null → 空串', canonicalVersion(null), '');
eq('两位版本号不合法', parseVersion('1.3'), null);
eq('前缀 v 的大小写只认小写', parseVersion('V1.3.4'), null);
eq('displayVersion 补 v', displayVersion('1.3.4'), 'v1.3.4');
eq('displayVersion 空值', displayVersion(''), '');

console.log('compareVersions');
eq('1.2.3 < 1.2.10（按数字比，不按字符串）', compareVersions('1.2.3', '1.2.10'), -1);
eq('1.10.0 > 1.9.0', compareVersions('1.10.0', '1.9.0'), 1);
eq('v 前缀不影响', compareVersions('v1.3.4', '1.3.4'), 0);
eq('正式版 > 预发布', compareVersions('1.2.3', '1.2.3-rc.1'), 1);
eq('rc.2 > rc.1', compareVersions('1.2.3-rc.2', '1.2.3-rc.1'), 1);
eq('alpha < beta', compareVersions('1.2.3-alpha', '1.2.3-beta'), -1);
eq('非法版本返回 null（调用方必须处理）', compareVersions('garbage', '1.0.0'), null);

console.log('sortVersionsDesc');
eq('去重 + 从新到旧', JSON.stringify(sortVersionsDesc(['v1.0.0', '1.2.0', 'v1.0.0', '1.10.0', '0.9.9'])),
  JSON.stringify(['1.10.0', '1.2.0', '1.0.0', '0.9.9']));
{
  const sorted = sortVersionsDesc(['abc', '1.0.0', 'abc']);
  eq('非法版本去重且排最后', JSON.stringify(sorted), JSON.stringify(['1.0.0', 'abc']));
}
eq('空输入', JSON.stringify(sortVersionsDesc([])), '[]');
eq('null 输入', JSON.stringify(sortVersionsDesc(null)), '[]');

console.log('evaluateChannels — 一致');
{
  const result = evaluateChannels({
    githubTags: ['v1.0.0', 'v1.3.4'],
    giteeTags: ['v1.0.0', 'v1.3.4'],
    npmVersions: ['1.0.0', '1.3.4'],
    npmVersion: '1.3.4',
    marketPin: 'v1.3.4',
    marketConfigured: true,
    localVersions: ['v1.0.0', 'v1.3.4'],
    current: 'v1.3.4',
    downloads: { 'v1.3.4': 1433, 'v1.0.0': 171 },
  });
  eq('四渠道一致时 latest=1.3.4', result.latest, '1.3.4');
  eq('latestRow 状态 ok', result.latestRow.status, 'ok');
  eq('latestRow 绿色', result.latestRow.tone, 'green');
  eq('latestRow 显示 v 前缀', result.latestRow.displayTag, 'v1.3.4');
  eq('历史版本是灰的', rowOf(result, '1.0.0').tone, 'gray');
  eq('历史版本标"历史版本"', rowOf(result, '1.0.0').label, STATUS.old.label);
  eq('downloads 按归一后的版本对上', result.latestRow.downloads, 1433);
  eq('counts.ok = 1', result.counts.ok, 1);
  eq('counts.total = 2', result.counts.total, 2);
  check('summarize 说四渠道一致', summarize(result).includes('四个渠道一致'), summarize(result));
}

console.log('evaluateChannels — 市场落后（真实事故 ①）');
{
  const result = evaluateChannels({
    githubTags: ['v1.1.0', 'v1.3.3'],
    giteeTags: ['v1.1.0', 'v1.3.3'],
    npmVersions: ['1.1.0', '1.3.3'],
    npmVersion: '1.3.3',
    marketPin: 'v1.1.0',
    marketConfigured: true,
    localVersions: ['v1.1.0', 'v1.3.3'],
    current: 'v1.3.3',
  });
  eq('市场落后 → 红', result.latestRow.tone, 'red');
  eq('市场落后 → 状态 market-lag', result.latestRow.status, 'market-lag');
  eq('market.state = lag', result.market.state, 'lag');
  check('说明里同时出现钉的版本与最新版', result.market.note.includes('v1.1.0') && result.market.note.includes('v1.3.3'), result.market.note);
  eq('市场钉的那行标"钉"', rowOf(result, '1.1.0').channels.market, true);
  check('summarize 点名市场落后', summarize(result).includes('市场落后'), summarize(result));
}

console.log('evaluateChannels — 市场超前');
{
  const result = evaluateChannels({
    githubTags: ['v1.3.4'],
    giteeTags: ['v1.3.4'],
    npmVersions: ['1.3.4'],
    marketPin: 'v1.4.0',
    marketConfigured: true,
  });
  eq('market.state = ahead', result.market.state, 'ahead');
  eq('只在市场的行标「市场超前」', rowOf(result, '1.4.0').status, 'market-ahead');
  eq('非最新行统一灰色（红色只标在最新行，避免一屏红）', rowOf(result, '1.4.0').tone, 'gray');
  eq('最新行的判定也是红', result.latestRow.tone, 'red');
  eq('最新行状态 = market-ahead', result.latestRow.status, 'market-ahead');
  eq('latest 仍取已发布里的最高版', result.latest, '1.3.4');
}

console.log('evaluateChannels — 缺渠道');
{
  const gitee = evaluateChannels({
    githubTags: ['v1.3.4'], giteeTags: [], npmVersions: ['1.3.4'], marketPin: 'v1.3.4', marketConfigured: true,
  });
  eq('Gitee 没有 → amber', gitee.latestRow.tone, 'amber');
  eq('Gitee 没有 → gitee-missing', gitee.latestRow.status, 'gitee-missing');
  eq('计一个 warn', gitee.counts.warn, 1);

  const npm = evaluateChannels({
    githubTags: ['v1.3.4'], giteeTags: ['v1.3.4'], npmVersions: [], npmVersion: null, marketPin: 'v1.3.4', marketConfigured: true,
  });
  eq('npm 没有 → npm-missing', npm.latestRow.status, 'npm-missing');
}

console.log('evaluateChannels — 市场未知 / 未配置');
{
  const unknown = evaluateChannels({
    githubTags: ['v1.3.4'], giteeTags: ['v1.3.4'], npmVersions: ['1.3.4'], marketPin: null, marketConfigured: true,
  });
  eq('抓不到市场 → 灰', unknown.latestRow.tone, 'gray');
  eq('抓不到市场 → market-unknown', unknown.latestRow.status, 'market-unknown');

  const unconfigured = evaluateChannels({
    githubTags: ['v1.3.4'], giteeTags: ['v1.3.4'], npmVersions: ['1.3.4'], marketPin: null, marketConfigured: false,
  });
  eq('没配市场 → market-unconfigured', unconfigured.latestRow.status, 'market-unconfigured');
  eq('没配市场 → 灰（不是错）', unconfigured.latestRow.tone, 'gray');

  const garbage = evaluateChannels({
    githubTags: ['v1.3.4'], giteeTags: ['v1.3.4'], npmVersions: ['1.3.4'], marketPin: 'not-a-version', marketConfigured: true,
  });
  eq('市场钉了认不出的东西 → unknown', garbage.market.state, 'unknown');
}

console.log('evaluateChannels — 只在本地（开发中）');
{
  const result = evaluateChannels({
    githubTags: ['v1.3.4'], giteeTags: ['v1.3.4'], npmVersions: ['1.3.4'], marketPin: 'v1.3.4', marketConfigured: true,
    localVersions: ['v1.3.4', 'v1.4.0'], current: 'v1.4.0',
  });
  eq('本地 docs 的 v1.4.0 单列一行', rowOf(result, '1.4.0').label, '本地开发中');
  eq('本地版本是灰的', rowOf(result, '1.4.0').tone, 'gray');
  eq('本地版本不参与"最新已发布"', result.latest, '1.3.4');
  eq('current 原样透传', result.current, 'v1.4.0');
  eq('localVersions 保留', JSON.stringify(result.localVersions), JSON.stringify(['1.3.4', '1.4.0']));
}

console.log('evaluateChannels — 最新版判定');
{
  const prerelease = evaluateChannels({
    githubTags: ['v1.9.0', 'v2.0.0-rc.1'], giteeTags: ['v1.9.0', 'v2.0.0-rc.1'], npmVersions: ['1.9.0', '2.0.0-rc.1'],
    marketPin: 'v1.9.0', marketConfigured: true,
  });
  eq('有正式版就不拿预发布当最新', prerelease.latest, '1.9.0');

  const onlyPre = evaluateChannels({
    githubTags: ['v2.0.0-rc.1'], giteeTags: [], npmVersions: [], marketConfigured: false,
  });
  eq('只有预发布时才退到预发布', onlyPre.latest, '2.0.0-rc.1');
}

console.log('evaluateChannels — 空输入与混乱输入');
{
  const empty = evaluateChannels({});
  eq('没有任何版本 → latest null', empty.latest, null);
  eq('没有任何版本 → latestRow null', empty.latestRow, null);
  eq('没有任何版本 → summarize 说没有发布记录', summarize(empty), '还没有任何发布记录');
  eq('rows 为空数组', empty.rows.length, 0);

  const dirty = evaluateChannels({
    githubTags: ['v1.0.0', 'v1.0.0', '', null, '1.0.0+meta'],
    giteeTags: null,
    npmVersions: undefined,
    marketPin: '   ',
    marketConfigured: true,
  });
  eq('去重后只有一行', dirty.rows.length, 1);
  eq('同一版本归一后 tag 一致', dirty.rows[0].tag, '1.0.0');
  eq('空白 marketPin 视为抓不到', dirty.market.state, 'unknown');
}

console.log('evaluateChannels — 真实 npm 里混着 staging 占位版本');
{
  // 真实快照：npm 版本列表 = ['0.0.0-stage', '0.1.0']。0.0.0-stage 是 npm stage 留下的，不该进矩阵。
  const result = evaluateChannels({
    githubTags: ['v0.1.0'], giteeTags: ['v0.1.0'], npmVersions: ['0.0.0-stage', '0.1.0'], marketConfigured: false,
  });
  eq('staging 占位版不进矩阵', result.rows.length, 1);
  eq('矩阵里只剩真发布', result.rows[0].tag, '0.1.0');
  eq('最新版不受 staging 影响', result.latest, '0.1.0');
  eq('npmVersions 回报里也剔掉了', result.npmVersions.join(','), '0.1.0');
  check('isStagingVersion 认 0.0.0 与 0.0.0-*', isStagingVersion('0.0.0') && isStagingVersion('0.0.0-stage') && !isStagingVersion('0.0.1'));

  // 反过来：GitHub 真的发过 0.0.0，那就不能再当成占位丢掉。
  const real = evaluateChannels({ githubTags: ['v0.0.0'], npmVersions: ['0.0.0'], marketConfigured: false });
  eq('GitHub 发过的 0.0.0 保留', real.rows.length, 1);
}

console.log('summarize');
{
  const lag = evaluateChannels({
    githubTags: ['v1.3.4'], giteeTags: ['v1.3.4'], npmVersions: ['1.3.4'], marketPin: 'v1.3.3', marketConfigured: true,
  });
  check('落后时 summarize 说市场落后并带说明', summarize(lag).includes('市场落后') && summarize(lag).includes('v1.3.3'), summarize(lag));
  eq('summarize(null)', summarize(null), '还没有任何发布记录');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
