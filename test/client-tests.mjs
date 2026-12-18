/**
 * 客户端 bundle 的运行期测试（不是"扫源码"）。
 *
 * 为什么需要它：宿主侧 345 条断言全是纯函数与源码扫描，**没有任何一条真的执行过
 * client/client.js**。而它是一个手写、零构建的 classic script，写法一旦跑偏
 * （factory 形状、require 名、注册参数、hooks 顺序），只有真机重启才会发现。
 *
 * 做法：用替身 `window.__ModuleLoader__` 接住模块，喂一个最小的 React 替身，
 * 再调用 apply(ctx) 与页面组件，把元素树拍平后断言"该有的文字在"。
 * 这样加载顺序、注册参数、多语言取值、首屏渲染都在本进程里被真跑一遍。
 *
 * 注意：替身 React 的 useState 永远返回初值、useEffect 不执行 —— 所以这里只覆盖
 * "首屏（还没拿到数据）"这一支；数据渲染仍要靠真机验证。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
const failures = [];
function ok(condition, message) {
  if (condition) passed += 1;
  else failures.push(message);
}
function eq(actual, expected, message) {
  ok(Object.is(actual, expected) || (JSON.stringify(actual) === JSON.stringify(expected)),
    `${message}（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
}

/* ---------------------------------------------------------------- 替身 React */

function flatten(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (Array.isArray(node)) {
    for (const item of node) flatten(item, out);
    return out;
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (typeof node === 'object') {
    if (typeof node.type === 'function') return flatten(node.type(node.props || {}), out);
    const children = node.children ?? node.props?.children;
    if (children !== undefined) flatten(children, out);
    return out;
  }
  return out;
}

function textOf(element) {
  return flatten(element).join('');
}

function makeFakeReact() {
  const React = {
    version: 'test-stub',
    createElement(type, props, ...children) {
      const merged = props ? { ...props } : {};
      if (children.length === 1) merged.children = children[0];
      else if (children.length > 1) merged.children = children;
      return { type, props: merged, children };
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}];
    },
    useEffect() {},
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
  };
  return React;
}

/* ---------------------------------------------------------------- 加载 bundle */

const source = fs.readFileSync(path.join(root, 'client', 'client.js'), 'utf8');

let loaded = null;
const fakeWindow = { __ModuleLoader__: { load(module) { loaded = module; } } };
const styleTags = [];
const fakeDocument = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, textContent: '' }),
  head: { appendChild(tag) { styleTags.push(tag); } },
  body: null,
};

new Function('window', 'document', source)(fakeWindow, fakeDocument);

ok(loaded !== null, '客户端脚本必须调用 window.__ModuleLoader__.load');
eq(loaded?.id, 'dsh-product-insight', '模块 id 必须是包名');
ok(typeof loaded?.factory === 'function', '模块必须提供 factory');

const React = makeFakeReact();
const requireStub = (name) => {
  if (name === 'react') return React;
  if (name === 'react-dom') return {};
  throw new Error(`客户端不应 require 别的包：${name}`);
};
const mod = loaded.factory(requireStub);

eq(mod.name, 'dsh-product-insight', 'exports.name 必须是包名');
eq(mod.inject, ['slots', 'locale'], 'inject 只声明 slots 与 locale');
ok(typeof mod.apply === 'function', 'exports.apply 必须是函数');

/* ---------------------------------------------------------------- 注册行为 */

const registered = [];
const injectedKeys = [];
const dicts = [];
const disposers = [];

const ctx = {
  locale: {
    register(ns, dict) {
      dicts.push({ ns, dict });
      const dispose = () => {};
      disposers.push(dispose);
      return dispose;
    },
    bind(ns) {
      return (key) => dicts.find((d) => d.ns === ns)?.dict?.zh?.[key] ?? key;
    },
  },
  slots: {
    inject(key, register) {
      injectedKeys.push(key);
      register();
    },
    register(registration, component) {
      registered.push({ registration, component });
      const dispose = () => {};
      disposers.push(dispose);
      return dispose;
    },
  },
  effect(fn) {
    return fn();
  },
};

mod.apply(ctx, {});

eq(injectedKeys, ['main', 'sidebar.panellist'], '必须向 main 与 sidebar.panellist 两个 seat 各注入一次');

const mainReg = registered.find((item) => item.registration.name === 'main');
const sideReg = registered.find((item) => item.registration.name === 'sidebar.panellist');

ok(Boolean(mainReg), '必须注册 main 槽');
ok(Boolean(sideReg), '必须注册 sidebar.panellist 槽');
eq(mainReg?.registration.key, 'dsh-product-insight', 'main 的 key 必须是包名');
eq(sideReg?.registration.id, 'dsh-product-insight', '侧栏的 id 必须是包名');
eq(mainReg?.registration.key, sideReg?.registration.id, '两个 seat 必须共用同一个 id');
eq(sideReg?.registration.order, 21, '侧栏图标顺序固定为 21（排在 dsh-context 的 20 之后）');
eq(sideReg?.registration.locale, 'dsh-product-insight', '注册必须带 locale 命名空间');

ok(dicts.length === 1 && dicts[0].ns === 'dsh-product-insight', '必须注册一次字典，命名空间是包名');
ok(typeof dicts[0]?.dict?.zh?.title === 'string' && dicts[0].dict.zh.title.length > 0, '字典必须有中文 title');
ok(typeof dicts[0]?.dict?.en?.title === 'string' && dicts[0].dict.en.title.length > 0, '字典必须有英文 title');
ok(typeof dicts[0]?.dict?.zh?.subtitle === 'string' && dicts[0].dict.zh.subtitle.length > 0, '字典必须有中文副标题');

/* 侧栏标签：shell 调 label() 拿本地化文字 */
const label = sideReg?.registration.label;
ok(typeof label === 'function', '侧栏 label 必须是 thunk（不能是字符串）');
eq(label?.(), '产品洞察', '侧栏标签取中文 title');

/* 图标组件：shell 可能传 size，必须是合法元素且不抛 */
let icon = null;
try {
  icon = sideReg.component({ size: 16 });
  ok(icon !== null && typeof icon === 'object', '图标组件必须返回元素');
  ok(textOf(icon).length === 0, '图标不应该带文字');
} catch (error) {
  ok(false, `图标组件渲染抛错：${error.message}`);
}
ok(Boolean(sideReg.component({})), '图标组件在缺 size 时也必须能渲染');

/* ---------------------------------------------------------------- 首屏渲染 */

const t = ctx.locale.bind('dsh-product-insight');
let page = null;
try {
  page = mainReg.component({ t });
  ok(page !== null && typeof page === 'object', '页面组件必须返回元素');
} catch (error) {
  ok(false, `页面组件渲染抛错：${error.message}`);
}

if (page) {
  const text = textOf(page);
  ok(text.includes('产品洞察'), '首屏应出现标题');
  ok(text.includes('版本 × 渠道一致性'), '首屏应出现副标题');
  ok(text.includes('正在读本机的产品指标'), '取数前应显示加载文案');
  // 手动触发是明确诉求：按钮必须常显，不能只在"上次失败"时才出现
  ok(text.includes('立即采集'), '首屏就要有「立即采集」按钮（不等失败）');
}

/* apply 必须容忍缺槽的宿主（老内核没有 sidebar.panellist） */
let threw = null;
try {
  mod.apply({ locale: { register: () => () => {} } }, {});
} catch (error) {
  threw = error;
}
ok(threw === null, `缺 slots 的宿主上 apply 不应抛：${threw ? threw.message : ''}`);

/* 样式只注入一次，且挂在文档上 */
ok(styleTags.length === 1, '样式应只注入一个 <style> 标签');
ok(String(styleTags[0]?.textContent || '').includes('.pi-root'), '样式表应包含 .pi-root 规则');

/* ---------------------------------------------------------------- 接入向导（静态） */

// 候选区渲染依赖异步取数，React 替身不跑 useEffect —— 这里钉住"该有的接线都在"。
ok(source.includes('/dsh-product-insight/onboard'), '客户端必须调接入路由');
ok(source.includes('可接入的项目'), '面板要有「可接入的项目」区块');
ok(source.includes('没有待接入的项目'), '候选为空时区块要常显并写明「没有待接入的项目」');
ok(source.includes('candsOpen ? h(CandidatesSection'), '候选区默认收起，点标题栏按钮才展开');
ok(source.includes('candidates.length'), '收起按钮上要标出可接入的项目数量');
ok(source.includes('pi-collapsed'), '项目卡片要能折叠（照产品进度面板的 ▾/▸）');
ok(source.includes('pi-versions-toggle'), '版本 × 渠道表要能折叠');
ok(source.includes('建 flow.json'), '候选行要给「建 flow.json」按钮');
ok(source.includes('建 project.json'), '候选行要给「建 project.json」按钮');
ok(/onboard\s*\(/.test(source), 'useInsightData 要暴露 onboard 动作');

/* ---------------------------------------------------------------- 撞限额横幅（静态） */

ok(source.includes('state.advice'), '页面要读后端给的 state.advice');
ok(source.includes('复制给模型处理'), '横幅要有「复制给模型处理」按钮');
ok(source.includes('怎么配'), '横幅要有「怎么配」展开');
ok(source.includes('GitHub 匿名额度用完了'), '横幅要说明匿名额度用完了');
ok(source.includes('HTTP 401'), '横幅要覆盖 token 失效（401）');
ok(source.includes('setx GITHUB_TOKEN'), '展开步骤里要有 setx 命令');
ok(source.includes('帮我配一个只读的 GITHUB_TOKEN'), '「复制给模型处理」要复制一句能直接粘给模型的话');
ok(source.includes('匿名限额 60/小时'), '页脚要有匿名限额的小字');
ok(source.includes('pi-quota'), '横幅应有自己的样式类');
ok(source.includes('navigator.clipboard'), '复制按钮优先用 navigator.clipboard');

/* ---------------------------------------------------------------- 文档弹层（静态） */

ok(source.includes("const DOC_URL = '/dsh-product-insight/doc';"), '客户端要打只读文档路由');
ok(source.includes('onOpenDoc'), '版本文档 chip 要能触发打开文档');
ok(source.includes('pi-chip-btn'), '版本文档 chip 要可点击');
ok(source.includes('pi-doc-modal'), '文档弹层应有自己的样式类');
  ok(source.includes('releases/'), '版本文档路径要拼成 releases/<版本>/<文件>');
  ok(source.includes('releaseDocs') && source.includes("'文档 '"), '版本表里要有文档列（点开该版本的文档）');
ok(source.includes("'关闭'"), '弹层要有「关闭」按钮');
ok(source.includes('requestDoc'), '要有文档请求函数');

/* ---------------------------------------------------------------- Markdown 阅读模式 */

ok(source.includes('function mdToHtml(') && source.includes("'阅读'") && source.includes("'源码'"), '文档弹层要有 Markdown 阅读/源码切换');
ok(source.includes('dangerouslySetInnerHTML') && source.includes('pi-doc-md'), '阅读模式用 dangerouslySetInnerHTML 渲染');

{
  const from = source.indexOf('function mdEscape(');
  const to = source.indexOf('function DocModal(', from);
  const md = new Function(source.slice(from, to) + '\nreturn { mdToHtml };')();
  const html = md.mdToHtml('# 标题\n\n正文 **粗** 和 `code`\n\n1. 一\n2. 二\n\n```sh\necho "hi"\n```');
  ok(html.includes('<h1>标题</h1>'), '标题渲染成 <h1>');
  ok(html.includes('<strong>粗</strong>') && html.includes('<code>code</code>'), '粗体/行内代码渲染');
  ok(html.includes('<ol><li>一</li><li>二</li></ol>'), '有序列表渲染');
  ok(html.includes('echo &quot;hi&quot;'), '代码块转义且保留');
  ok(!md.mdToHtml('<img src=x onerror=alert(1)>').includes('<img'), '危险 HTML 被转义');
}

/* ---------------------------------------------------------------- 结果 */

/* ---------------------------------------------------------------- 插件信息卡（学 dsh-context） */
{
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  ok(source.includes('function pluginInfoCard(') && source.includes("'插件信息'") && source.includes("'GitHub'") && source.includes("'插件设置'") && source.includes("'打开插件设置'"), '插件信息卡：有标题与三行信息（插件 / GitHub / 插件设置）');
  ok(source.includes("name: 'dsh-product-insight'") && source.includes("version: '" + pkg.version + "'"), '插件信息卡：插件名与版本对得上 package.json');
  ok(source.includes("github: 'lpf20200901/dsh-product-insight'") && source.includes("'https://github.com/' + PLUGIN_INFO.github"), '插件信息卡：GitHub 仓库链接正确');
  ok(source.includes("ctx.get('pluginNavigation')") && source.includes('nav.openBundle(name)'), '插件信息卡：设置按钮走 pluginNavigation.openBundle');
  ok(source.includes('pluginInfoCard(props && props.openSettings)') && source.includes('Object.assign({}, props, { openSettings })'), '插件信息卡：组件树里确实挂了它（带 openSettings）');
}

if (failures.length > 0) {
  console.error(`client-tests: ${passed} passed, ${failures.length} failed`);
  for (const item of failures) console.error('  - ' + item);
  process.exit(1);
}
console.log(`client-tests: ${passed} assertions passed`);
