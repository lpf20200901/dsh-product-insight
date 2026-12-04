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

/** 本地日期 `YYYY-MM-DD`（快照的 `date` 字段与"今天已是哪天"都用它）。 */
export function localDate(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
