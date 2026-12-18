/**
 * dsh-product-insight 的**宿主半边**。
 *
 * 只做四件事：读配置、发现项目、注册两条只读路由、跑每日定时采集。
 * 聚合与判定全在 `api.mjs` / `consistency.mjs`（纯函数，能脱离 DSH 测试）。
 *
 * 定时采集为什么是插件自带、而不是 DSH 的「定时任务」：
 *   后者是**会话级**机制（到点往某个会话投一条 prompt），会在用户任务列表里凭空多出东西；
 *   插件用自己的 `setTimeout` 才有"装了就有、零配置、不占会话"的体验。
 *   代价是只在宿主运行时生效 —— 所以启动时补采 + 面板永远标「数据截至 X」。
 */

import z from '@deepseek-ai/schemastery';
import { discoverProjects } from './discover.mjs';
import { buildState, compactResults, registerRoutes, makeDocOf } from './api.mjs';
import { onboard } from './onboard.mjs';
import { nextRunAt, normalizeAt, shouldCatchUp, delayUntil, selectCatchUp, waitForProjects, needsRetry } from './schedule.mjs';
import { collectProjects, runExclusive, isCollecting } from './collect/index.mjs';
import { findGit, runCommand } from './collect/local.mjs';
import { readHistory, lastSnapshot } from './read-snapshot.mjs';
import { hasRemote, resolveGithubToken } from './collect/providers.mjs';

export const name = 'product-insight';

export const Config = z.object({
  /** 看哪些工作区；留空 = 用宿主已注册的工作区列表。 */
  workspaces: z.array(z.string()).default([]),
  /** 指标快照目录（相对工作区根）。 */
  metricsDir: z.string().default('metrics'),
  /** 产品流程文件（相对项目根）。 */
  flowFile: z.string().default('docs/product/flow.json'),
  collect: z.object({
    enabled: z.boolean().default(true),
    /** 本地时间锚点 `HH:MM`；不受执行耗时漂移影响（每次重新算下一个点）。 */
    at: z.string().default('09:00'),
    /** 启动时距上次采集超过这么多小时就补采一次。 */
    catchUpHours: z.number().default(20),
  }),
  // 单次请求超时：npm downloads 接口在慢网下能到 17s+，20s 会偶发超时，留 30s 余量。
  requestTimeoutMs: z.number().default(30000),
  /**
   * 可选：GitHub 只读 token（fine-grained、0 权限即可）。
   * 不配走匿名 60 次/小时；配了变 5,000 次/小时（撞限额了再配，不是人人必填）。
   * 留空时依次读环境变量 GITHUB_TOKEN / GH_TOKEN。**绝不写进仓库/打包产物。**
   */
  githubToken: z.string().default(''),
});

function expandUser(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  if (text.startsWith('~')) {
    const home = process.env.USERPROFILE || process.env.HOME || '';
    return `${home}${text.slice(1)}`;
  }
  return text;
}

export function apply(ctx, config = {}) {
  const settings = config && typeof config === 'object' ? config : {};
  const metricsDir = typeof settings.metricsDir === 'string' && settings.metricsDir.trim() ? settings.metricsDir.trim() : 'metrics';
  const flowFile = typeof settings.flowFile === 'string' && settings.flowFile.trim() ? settings.flowFile.trim() : 'docs/product/flow.json';
  const timeoutMs = Number.isFinite(settings.requestTimeoutMs) && settings.requestTimeoutMs > 0 ? settings.requestTimeoutMs : 30000;
  const githubToken = resolveGithubToken(settings.githubToken);
  const collectEnabled = settings.collect?.enabled !== false;
  const at = normalizeAt(settings.collect?.at ?? '09:00');
  const catchUpHours = Number.isFinite(settings.collect?.catchUpHours) ? settings.collect.catchUpHours : 20;
  const configuredWorkspaces = Array.isArray(settings.workspaces)
    ? settings.workspaces.map(expandUser).filter(Boolean)
    : [];

  /** 工作区列表：配置优先，其次宿主注册表；**不跟随会话 cwd**（全局面板不该随会话漂移）。 */
  const workspaces = () => {
    if (configuredWorkspaces.length) return configuredWorkspaces;
    let registry = null;
    try {
      registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : null;
    } catch (error) {
      ctx.logger?.debug?.('product-insight: 取 workspaceRegistry 抛错 %o', error);
    }
    if (registry && typeof registry.list === 'function') {
      try {
        const list = registry.list();
        if (Array.isArray(list)) {
          return list
            .map((item) => (typeof item === 'string' ? item : item?.path ?? item?.root ?? ''))
            .filter(Boolean)
            .map(expandUser);
        }
      } catch (error) {
        ctx.logger?.debug?.('product-insight: workspaceRegistry.list() 抛错 %o', error);
      }
    }
    return [];
  };

  const projectsNow = () => discoverProjects({ workspaces: workspaces(), metricsDir, flowFile });
  // workspaces() 在 apply 那一刻可能还是空（宿主注册表尚未就绪）。文档请求必须现取，否则
  // 路由会拿着空的 workspaces 去 discoverProjects，永远「找不到项目」。
  const docOf = (name, file) => makeDocOf({ workspaces: workspaces(), metricsDir, flowFile })(name, file);

  // git 路径懒解析：启动时不做探测（4 次子进程），第一次真要采集时再找一次并记住。
  let gitPath = null;
  const git = () => {
    if (!gitPath) gitPath = findGit({ exec: runCommand });
    return gitPath;
  };

  const status = {
    at,
    enabled: collectEnabled,
    running: false,
    lastRunAt: null,
    lastError: null,
    lastResults: null,
    nextAt: null,
  };

  const stateOf = async () => buildState({
    workspaces: workspaces(),
    metricsDir,
    flowFile,
    collect: {
      at: collectEnabled ? at : null,
      enabled: collectEnabled,
      running: isCollecting(),
      lastRunAt: status.lastRunAt,
      lastError: status.lastError,
      lastResults: compactResults(status.lastResults),
      nextAt: status.nextAt,
    },
  });

  const refresh = async (projectIds) => {
    const all = projectsNow();
    const targets = projectIds && projectIds.length ? all.filter((project) => projectIds.includes(project.name)) : all;
    status.running = true;
    try {
      const summary = await runExclusive(() => collectProjects(targets, {
        fetchImpl: globalThis.fetch,
        timeoutMs,
        exec: runCommand,
        git: git(),
        githubToken,
      }));
      status.lastRunAt = summary.ranAt;
      status.lastResults = summary.results;
      status.lastError = summary.results.every((item) => !item.ok) && summary.results.length ? '全部项目采集失败' : null;
      return { ok: true, ...summary };
    } catch (error) {
      status.lastError = error?.message ?? String(error);
      return { ok: false, error: status.lastError, results: [] };
    } finally {
      status.running = false;
    }
  };

  /**
   * 接入向导：建 `docs/product/flow.json` 与 `metrics/<项目>/project.json`（已存在的跳过）。
   * 建完立刻在后台补采一次（不阻塞这次 POST）—— 人点完就能看到面板里多出一个项目，
   * 而不是"点了没反应，等明天 09:00"。
   */
  const onboardOne = async (name, options = {}) => {
    const result = onboard(name, {
      workspaces: workspaces(),
      metricsDir,
      flowFile,
      only: options?.what ?? null,
    });
    if (result.ok && result.wrote.length) {
      refresh([name]).catch((error) => ctx.logger?.warn?.('product-insight: 接入后补采失败 %o', error));
      return { ...result, collecting: true };
    }
    return { ...result, collecting: false };
  };

  /* ------------------------------------------------- 路由（webServer 可选依赖） */
  // 与 dsh-product-flow 相同的三条纪律：不写进顶层 inject（会挂) 、不用 get 一次定生死、
  // 整段读 ctx.inject 都包在 try 里（动态包门面读未暴露属性会抛）。
  const bindEffect = () => (typeof ctx.effect === 'function' ? ctx.effect.bind(ctx) : undefined);
  let injectFn = null;
  try {
    if (typeof ctx.inject === 'function') injectFn = ctx.inject.bind(ctx);
  } catch (error) {
    ctx.logger?.debug?.('product-insight: 读不到 ctx.inject %o', error);
  }
  let declared = false;
  if (injectFn) {
    try {
      injectFn(['webServer'], (forkCtx) => {
      registerRoutes(forkCtx.webServer, { state: stateOf, refresh, onboard: onboardOne, doc: docOf }, forkCtx?.effect?.bind(forkCtx) ?? bindEffect());
      });
      declared = true;
    } catch (error) {
      ctx.logger?.debug?.('product-insight: 声明 webServer 依赖失败 %o', error);
    }
  }
  if (!declared) {
    let webServer = null;
    try {
      webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : null;
    } catch (error) {
      ctx.logger?.debug?.('product-insight: 取 webServer 抛错 %o', error);
    }
    if (webServer) registerRoutes(webServer, { state: stateOf, refresh, onboard: onboardOne, doc: docOf }, bindEffect());
    else ctx.logger?.debug?.('product-insight: 现在拿不到 webServer，跳过面板路由');
  }

  /* ---------------------------------------------------------- 每日定时采集 */
  if (!collectEnabled) return;

  const runOnce = async (names) => {
    status.running = true;
    try {
      // 宿主刚启动时注册表可能还没就绪 —— 直接数会数到 0 个项目、静默跳过整轮采集。
      const all = await waitForProjects(() => projectsNow(), { tries: 3, intervalMs: 1000 });
      const targets = names && names.length ? all.filter((project) => names.includes(project.name)) : all;
      if (targets.length === 0) {
        status.lastError = '没有发现任何项目（工作区注册表可能还没就绪）';
        ctx.logger?.warn?.('product-insight: 本轮没有可采集的项目');
      }
      const summary = await runExclusive(() => collectProjects(targets, {
        fetchImpl: globalThis.fetch,
        timeoutMs,
        exec: runCommand,
        git: git(),
        githubToken,
      }));
      status.lastRunAt = summary.ranAt;
      status.lastResults = summary.results;
      if (summary.results.length) {
        status.lastError = summary.results.every((item) => !item.ok) ? '全部项目采集失败' : null;
      }
      return summary;
    } catch (error) {
      status.lastError = error?.message ?? String(error);
      ctx.logger?.warn?.('product-insight: 定时采集失败 %o', error);
      return null;
    } finally {
      status.running = false;
    }
  };

  /** 启动补采只针对"确实需要"的项目：已有快照的看是否超期，从没采过的看有没有配远程渠道。 */
  const gatherCatchUp = async (projects) => {
    const entries = [];
    for (const project of projects) {
      let lastTs = null;
      if (project.historyPath) {
        const history = await readHistory(project.historyPath, { maxBytes: 256 * 1024 });
        const last = lastSnapshot(history.rows);
        lastTs = last ? (last.ts ?? last.date) : null;
      }
      entries.push({
        name: project.name,
        hasHistory: Boolean(project.historyPath),
        lastTs,
        hasRemote: hasRemote(project.project),
      });
    }
    return selectCatchUp(entries, new Date(), catchUpHours);
  };

  const armScheduler = () => {
    if (typeof ctx.effect !== 'function') return; // 没有生命周期就没有定时器（测试桩走这条路）
    ctx.effect(() => {
      let disposed = false;
      let handle = null;
      let pendingNames = null; // 只补采这几个项目（null = 全部）
      const clear = () => {
        if (handle) {
          clearTimeout(handle);
          handle = null;
        }
      };
      const arm = (ms) => {
        clear();
        const delay = Math.max(1000, Number(ms) || 0);
        handle = setTimeout(fire, delay);
        if (typeof handle.unref === 'function') handle.unref();
      };
      const RETRY_MS = 3 * 60 * 1000;
      let retryUsed = false; // 这一轮是否已经重试过一次（网络整夜不通时不许无限重试）
      const fire = () => {
        if (disposed) return;
        handle = null;
        const names = pendingNames;
        pendingNames = null;
        runOnce(names).then((summary) => {
          if (disposed) return;
          if (needsRetry(summary?.results, retryUsed)) {
            // 唤醒瞬间网络常常还没就绪（实测 2026-12-07 09:00 全渠道失败）：3 分钟后补一次
            retryUsed = true;
            pendingNames = names;
            status.nextAt = new Date(Date.now() + RETRY_MS).toISOString();
            arm(RETRY_MS);
            return;
          }
          retryUsed = false;
          status.nextAt = nextRunAt(at).toISOString();
          arm(delayUntil(nextRunAt(at)) + 1000);
        });
      };
      const bootstrap = async () => {
        // 先把锚点排上，别让"等注册表"把今天的定时采集也拖过去
        status.nextAt = nextRunAt(at).toISOString();
        arm(delayUntil(nextRunAt(at)) + 1000);
        // 等工作区注册表就绪：启动那一刻它常是空的（实测 2026-12-06 08:36 因此少采一天）
        const projects = await waitForProjects(() => projectsNow(), { tries: 30, intervalMs: 1000 });
        if (disposed) return;
        const names = await gatherCatchUp(projects);
        if (disposed) return;
        if (!names.length) return;
        // 锚点刚刚采过（启动落在锚点前后几秒）就别再补一遍
        const lastRun = status.lastRunAt ? Date.parse(status.lastRunAt) : 0;
        if (Number.isFinite(lastRun) && Date.now() - lastRun < 120000) return;
        // 首装 / 停机太久 / 某个项目从没采过：等宿主启动稳定 5 秒再采，别抢启动期的 CPU 与网络
        pendingNames = names;
        status.nextAt = new Date(Date.now() + 5000).toISOString();
        arm(5000);
      };
      bootstrap().catch((error) => {
        ctx.logger?.warn?.('product-insight: 启动补采判断失败 %o', error);
        pendingNames = null;
        arm(5000);
      });
      return () => {
        disposed = true;
        clear();
      };
    }, 'dsh-product-insight: daily collect');
  };

  armScheduler();
}
