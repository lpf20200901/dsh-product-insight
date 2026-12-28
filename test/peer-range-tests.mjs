#!/usr/bin/env node
/**
 * 兼容声明与打包契约测试 —— 防"改了版本范围 / 客户端 id / 测试清单但没同步"的静默回归。
 *
 * 背景：DSH 0.2.x 启动期预检按 semver 的 tuple 规则算 peer 范围，写错就整行 disabled；
 * `engines.dsh` 内核**不看**（只给人/npm 看），两处必须同时改。客户端模块 id
 * 与包名不一致时页签会**静默**不出现 —— 这类错误只能靠测试钉。
 *
 * 跑：node test/peer-range-tests.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require_ = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const client = fs.readFileSync(path.join(root, 'client', 'client.js'), 'utf8');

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

console.log('包身份');
check('包名是 dsh-product-insight', pkg.name === 'dsh-product-insight', pkg.name);
check('ESM 模块', pkg.type === 'module', pkg.type);
check('main 指向 src/plugin.mjs', pkg.main === './src/plugin.mjs', pkg.main);
check('声明了 dsh.client.platform = web', pkg.dsh?.client?.platform === 'web');
check('声明了 dsh.bundle.patch', pkg.dsh?.bundle?.patch === './cordis.patch.yml', String(pkg.dsh?.bundle?.patch));
check('零运行时依赖', !pkg.dependencies || Object.keys(pkg.dependencies).length === 0);
check('files 里没有 assets（图片不进包）', !(pkg.files ?? []).includes('assets'), JSON.stringify(pkg.files));
check('files 含 client 与 cordis.patch.yml', (pkg.files ?? []).includes('client') && (pkg.files ?? []).includes('cordis.patch.yml'));

console.log('兼容声明');
const peerRange = pkg.peerDependencies?.['@deepseek-ai/dsh'];
const enginesRange = pkg.engines?.dsh;
check('peer 声明了 @deepseek-ai/dsh', typeof peerRange === 'string' && peerRange.length > 0);
check('engines.dsh 存在', typeof enginesRange === 'string' && enginesRange.length > 0);
check('开放下界：从 0.2.3 起（该版起 DSH 路由默认要准入）', String(peerRange).includes('>=0.2.3'), String(peerRange));
check('只抬下限、不带预发布子句', peerRange === '>=0.2.3', String(peerRange));
check('开放上界：不写上界', !String(peerRange).includes('<'), String(peerRange));
check('engines.dsh 与 peer 一致（>=0.2.3）', enginesRange === '>=0.2.3', String(enginesRange));
check('engines 也没有上界', !String(enginesRange).includes('<'), String(enginesRange));
check('三个 peer 都标 optional', ['@deepseek-ai/dsh', '@deepseek-ai/cordis', '@deepseek-ai/schemastery']
  .every((name) => pkg.peerDependenciesMeta?.[name]?.optional === true));

console.log('客户端 bundle');
check('用 __ModuleLoader__ 注册（classic script）', client.includes('__ModuleLoader__.load('));
check('模块 id 与包名一致（页签才不静默）', client.includes(`id: '${pkg.name}'`), pkg.name);
check('导出了 name', /name:\s*(['"]dsh-product-insight['"]|PLUGIN_ID)/.test(client));
check('声明了 slots 与 locale 注入', /inject:\s*\[[^\]]*'slots'/.test(client) && /inject:\s*\[[^\]]*'locale'/.test(client));
check('注册了全屏页 main 槽', client.includes("name: 'main'") || client.includes('name: "main"'));
check('注册了侧栏图标 sidebar.panellist', client.includes('sidebar.panellist'));
check('主页面与侧栏图标共用一个 id', /key:\s*PLUGIN_ID/.test(client) && /id:\s*PLUGIN_ID/.test(client));
check('面板不 iframe', !client.includes('<iframe'));
check('没有 import/export 语句（classic script 不能有）', !/^\s*(import|export)\s/m.test(client));
check('CSS 里没有反引号（模板字符串提前闭合的老坑）', !/\[[\s\S]*?`[\s\S]*?\]\.join\('\\n'\)/.test(client));

console.log('宿主侧 src');
{
  const srcFiles = fs.readdirSync(path.join(root, 'src')).filter((name) => name.endsWith('.mjs'));
  const collectFiles = fs.readdirSync(path.join(root, 'src', 'collect')).filter((name) => name.endsWith('.mjs'));
  check('src 六个核心模块齐全', ['plugin.mjs', 'api.mjs', 'consistency.mjs', 'discover.mjs', 'read-snapshot.mjs', 'schedule.mjs'].every((name) => srcFiles.includes(name)), srcFiles.join(','));
  check('collect 至少 3 个模块', collectFiles.length >= 3, collectFiles.join(','));
  check('存在 collect/index.mjs', collectFiles.includes('index.mjs'));
  const all = [...srcFiles.map((name) => `src/${name}`), ...collectFiles.map((name) => `src/collect/${name}`)];
  const offenders = [];
  for (const rel of all) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const match of text.matchAll(/from\s+'([^']+)'/g)) {
      const target = match[1];
      if (!target.startsWith('.') && !target.startsWith('node:') && target !== '@deepseek-ai/schemastery') offenders.push(`${rel} → ${target}`);
    }
  }
  check('源码只依赖 node: 内置与 schemastery（不 import 别人的运行时）', offenders.length === 0, offenders.join(' | '));
}

console.log('测试清单');
for (const name of ['schedule-tests.mjs', 'consistency-tests.mjs', 'discover-tests.mjs', 'read-snapshot-tests.mjs', 'collect-tests.mjs', 'peer-range-tests.mjs']) {
  check(`test 脚本包含 ${name}`, String(pkg.scripts?.test).includes(name), String(pkg.scripts?.test));
}
for (const name of ['plugin.mjs', 'api.mjs', 'discover.mjs', 'read-snapshot.mjs', 'consistency.mjs', 'schedule.mjs', 'collect/index.mjs', 'collect/providers.mjs', 'collect/append.mjs']) {
  check(`test 脚本对 src/${name} 做语法检查`, String(pkg.scripts?.test).includes(`node --check src/${name}`), String(pkg.scripts?.test));
}
check('test 脚本对 client 做语法检查', String(pkg.scripts?.test).includes('node --check client/client.js'));

const semver = await (async () => {
  const dir = process.env.DSH_SEMVER_DIR;
  if (dir) {
    for (const candidate of [path.join(dir, 'semver'), path.join(dir, 'node_modules', 'semver'), dir]) {
      try {
        return require_(candidate);
      } catch {
        /* 试下一个 */
      }
    }
  }
  try {
    return (await import('semver')).default;
  } catch {
    return null;
  }
})();

if (!semver) {
  if (process.env.DSH_REQUIRE_SEMVER) {
    check('DSH_REQUIRE_SEMVER=1 时必须能 import semver', false, '没找到 semver');
  } else {
    console.log('\nSKIP 语义检查：没找到 semver（设 DSH_REQUIRE_SEMVER=1 可让 SKIP 变红）');
  }
} else {
  const okHosts = ['0.2.3', '0.2.4', '0.3.0-rc.1', '0.3.0-rc.4', '0.4.0-rc.1', '0.4.0'];
  const badHosts = ['0.1.7-rc.2', '0.2.0-rc.2', '0.2.2-rc.5', '0.2.3-alpha.2'];
  for (const host of okHosts) {
    check(`peer 覆盖 ${host}`, semver.satisfies(host, peerRange, { includePrerelease: true }), `${peerRange} !~ ${host}`);
  }
  for (const host of badHosts) {
    check(`peer 不误收 ${host}`, !semver.satisfies(host, peerRange, { includePrerelease: true }), `${peerRange} 误收 ${host}`);
  }
  check('engines 覆盖 0.2.3', semver.satisfies('0.2.3', enginesRange, { includePrerelease: true }), enginesRange);
  check('engines 排除 0.2.2-rc.5', !semver.satisfies('0.2.2-rc.5', enginesRange, { includePrerelease: true }), enginesRange);
  check('engines 覆盖 0.3.0-rc.1（上界敞开）', semver.satisfies('0.3.0-rc.1', enginesRange, { includePrerelease: true }), enginesRange);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
