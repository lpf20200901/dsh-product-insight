/**
 * 采集时点计算 —— 全部是纯函数，不碰 timers、不碰 DSH。
 *
 * 为什么不用 `setInterval` 直接跑：
 *   · 每个间隔都要"重新算到下一个 HH:MM 的毫秒数"，`setInterval` 只会按固定间隔漂移
 *     （今天 09:00，明天 09:07，一周后差一小时）；
 *   · 定时器统一由 `plugin.mjs` 用 `setTimeout` 一次一次重新武装，这里只负责"下一次是几点"。
 */

const DEFAULT_AT = '09:00';

/** `"9:05"` / `"09:05"` / `"09:05:00"` 里只认前两段；不合法返回 null。 */
export function parseAt(value) {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** 非法配置回落默认值，回读面板时给它一个稳定文本。 */
export function normalizeAt(value, fallback = DEFAULT_AT) {
  const parsed = parseAt(value);
  if (!parsed) return fallback;
  return `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`;
}

/**
 * 下一个本地时间锚点。今天这个点已经过了（或正好等于现在）就是明天。
 * @param {string} at  "HH:MM"
 * @param {Date} now
 */
export function nextRunAt(at, now = new Date()) {
  const parsed = parseAt(at) ?? parseAt(DEFAULT_AT);
  const next = new Date(now.getTime());
  next.setHours(parsed.hour, parsed.minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

/** 距 `target` 还有多少毫秒（已过期返回 0）。 */
export function delayUntil(target, now = new Date()) {
  const ms = new Date(target).getTime() - new Date(now).getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * 要不要补采。`lastTs` 是最近一次快照的时间（没有快照 = null → 一定要采）。
 * 边界按 `>` 判断：正好 20 小时**不算**超时，避免"刚到点又采一次"。
 */
export function shouldCatchUp(lastTs, now = new Date(), hours = 20) {
  const limit = Number(hours);
  if (!Number.isFinite(limit) || limit <= 0) return lastTs == null;
  if (lastTs == null) return true;
  const last = lastTs instanceof Date ? lastTs.getTime() : new Date(lastTs).getTime();
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last > limit * 3600 * 1000;
}

/**
 * 启动时该补采哪些项目（纯函数，供 `bootstrap()` 用）。
 * `entries` 形如 `{ name, hasHistory, lastTs, hasRemote }`：
 * - 有过快照：只按 `shouldCatchUp` 判断，没超时就别动它；
 * - 从没采过：只有配了远程渠道（github/gitee/npm/市场）才值得首采 —— 否则它永远采不到，
 *   反复触发只会让每次启动都白打一轮网络（2026-12-04 实测到的那次多采就是这么来的）。
 * 返回需要采集的项目名；空数组 = 不必补采。
 */
export function selectCatchUp(entries, now = new Date(), hours = 20) {
  const names = [];
  for (const entry of entries ?? []) {
    if (!entry || typeof entry.name !== 'string' || !entry.name) continue;
    if (entry.hasHistory) {
      if (shouldCatchUp(entry.lastTs, now, hours)) names.push(entry.name);
    } else if (entry.hasRemote) {
      names.push(entry.name);
    }
  }
  return names;
}

/**
 * 等工作区注册表就绪再数项目。
 * 宿主刚启动时 `workspaceRegistry.list()` 常常还是空的（2026-12-06 实测：08:36 启动、
 * 08:36 的 bootstrap 一个项目都数不到 → 补采没发生，数据断了一天），所以这里做**有界重试**，
 * 而不是拿到空数组就信。返回最后一次的结果。
 */
export async function waitForProjects(
  getProjects,
  { tries = 30, intervalMs = 1000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {},
) {
  const attempts = Number.isFinite(Number(tries)) && Number(tries) > 0 ? Math.floor(Number(tries)) : 1;
  let projects = [];
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    projects = (await getProjects()) ?? [];
    if (Array.isArray(projects) && projects.length > 0) return projects;
    if (attempt + 1 < attempts) await sleep(intervalMs);
  }
  return Array.isArray(projects) ? projects : [];
}

/** 本地日期 `YYYY-MM-DD`（快照的 `date` 字段与"今天已是哪天"都用它）。 */
export function localDate(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 一轮采集**全部失败**时，要不要在几分钟后补一次？
 * 2026-12-07 09:00 实测：宿主刚被唤起、网络还没就绪 → 七个渠道全挂、当天数据直接丢。
 * 规则：这一轮已经重试过就不再重试（网络整夜不通时不许无限空转），
 * 没有结果（0 个项目）也不重试 —— 那是"没配项目"，不是网络问题。
 */
export function needsRetry(results, retryUsed = false) {
  if (retryUsed === true) return false;
  if (!Array.isArray(results) || results.length === 0) return false;
  return results.every((item) => item?.ok !== true);
}
