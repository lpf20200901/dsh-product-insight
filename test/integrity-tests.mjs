/**
 * 发布完整性判定 —— 钉住「这一版到底发出去没有」的四条断言。
 *
 * 两个真实事故就是这里的判据来源：
 *   · v0.1.1：GitHub Release 建好、**附件漏挂** → hasTgz=false 必须是红；
 *   · v0.1.2：工作流 success、npm 上**没有这版** → npm.versions 缺版本号 / latest 落后都必须红。
 * 另外要防"没采到"被当成"没发"：缺数据一律 unknown，不算失败，也不许静默变绿。
 *
 * 跑：node test/integrity-tests.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluateIntegrity, integrityHeadline, INTEGRITY_STATUS } from '../src/integrity.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
const section = (t) => console.log(`\n${t}`);
const status = (res, id) => res.rows.find((r) => r.id === id)?.status;

const good = () => ({
  latest: 'v1.3.5',
  releases: { 'v1.3.5': { hasTgz: true, tgzBytes: 212015, assets: 1 } },
  npm: { version: '1.3.5', versions: ['0.0.0-stage', '1.3.5'] },
  giteeReleases: { 'v1.3.5': 3 },
  marketPin: 'v1.3.5',
});

section('四渠道齐全');
const okRes = evaluateIntegrity(good());
check('四项全 ok', okRes.rows.every((r) => r.status === INTEGRITY_STATUS.ok), JSON.stringify(okRes.rows.map((r) => r.status)));
check('summary.complete', okRes.summary.complete === true);
check('ok 计数 4', okRes.summary.ok === 4);
check('headline 说发齐了', integrityHeadline(okRes) === '这一版发齐了');

section('没有已发布版本');
const none = evaluateIntegrity({});
check('无版本时没有行', none.rows.length === 0);
check('无版本时 complete=false', none.summary.complete === false);
check('无版本时 headline 为空', integrityHeadline(none) === null);

section('GitHub Release');
const noRelease = evaluateIntegrity({ ...good(), releases: { 'v1.3.4': { hasTgz: true } } });
check('Release 缺失 → bad', status(noRelease, 'github-release') === 'bad');
check('headline 点出没发完整', String(integrityHeadline(noRelease)).includes('没发完整'));

const noTgz = evaluateIntegrity({ ...good(), releases: { 'v1.3.5': { hasTgz: false, assets: 1 } } });
check('有 Release 无 .tgz → bad', status(noTgz, 'github-release') === 'bad');
check('detail 提到 .tgz', String(noTgz.rows.find((r) => r.id === 'github-release').detail).includes('.tgz'));

const oldRow = evaluateIntegrity({ ...good(), releases: { 'v1.3.5': { assets: 2 } } });
check('老快照无 hasTgz → unknown', status(oldRow, 'github-release') === 'unknown');
check('unknown 不算失败', oldRow.summary.bad === 0);

const noGhData = evaluateIntegrity({ ...good(), releases: null });
check('没有 GitHub 数据 → unknown', status(noGhData, 'github-release') === 'unknown');

section('npm');
const npmBehind = evaluateIntegrity({ ...good(), npm: { version: '1.3.4', versions: ['1.3.4'] } });
check('npm latest 落后 → bad', status(npmBehind, 'npm') === 'bad');

const npmVersionMissing = evaluateIntegrity({ ...good(), npm: { version: '1.3.5', versions: ['1.3.4'] } });
check('npm 版本列表里没有这版 → bad', status(npmVersionMissing, 'npm') === 'bad');

const npmStaged = evaluateIntegrity({ ...good(), npm: { version: null, versions: ['1.3.5'] } });
check('版本列表有、latest 空 → 不算红', status(npmStaged, 'npm') === 'ok');

const npmNull = evaluateIntegrity({ ...good(), npm: null });
check('没有 npm 数据 → unknown', status(npmNull, 'npm') === 'unknown');

section('Gitee 与市场');
const noGitee = evaluateIntegrity({ ...good(), giteeReleases: null });
check('没配 Gitee → unknown', status(noGitee, 'gitee') === 'unknown');

const giteeBehind = evaluateIntegrity({ ...good(), giteeReleases: { 'v1.3.4': 1 } });
check('Gitee 缺这版 → warn（镜像渠道）', status(giteeBehind, 'gitee') === 'warn');
check('warn 不算失败，但 complete=false', giteeBehind.summary.bad === 0 && giteeBehind.summary.complete === false);

const marketBehind = evaluateIntegrity({ ...good(), marketPin: 'v1.3.4' });
check('市场钉旧版 → bad', status(marketBehind, 'market') === 'bad');

const marketMoney = evaluateIntegrity({ ...good(), marketPin: null });
check('市场没读到 → unknown', status(marketMoney, 'market') === 'unknown');

section('大小写与 v 前缀');
const bareTag = evaluateIntegrity({ ...good(), latest: '1.3.5' });
check('latest 不带 v 也能对 npm', status(bareTag, 'npm') === 'ok', JSON.stringify(bareTag.rows.find((r) => r.id === 'npm')));

section('接线（宿主与客户端）');
const apiSrc = fs.readFileSync(path.join(HERE, '..', 'src', 'api.mjs'), 'utf8');
const clientSrc = fs.readFileSync(path.join(HERE, '..', 'client', 'client.js'), 'utf8');
const provSrc = fs.readFileSync(path.join(HERE, '..', 'src', 'collect', 'providers.mjs'), 'utf8');
check('api.mjs 引用 evaluateIntegrity', apiSrc.includes("from './integrity.mjs'") && apiSrc.includes('evaluateIntegrity({'));
check('api.mjs 把 integrity 放进项目状态', /\bintegrity,\n/.test(apiSrc) || apiSrc.includes('integrity,'));
check('client.js 渲染 IntegrityBlock', clientSrc.includes('IntegrityBlock') && clientSrc.includes('发布完整性'));
check('providers 记录 hasTgz', provSrc.includes('hasTgz:'));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exitCode = 1;
}
