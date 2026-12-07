/**
 * 读 `metrics/<项目>/history.jsonl` —— 只读、容错、永不抛。
 *
 * 这份文件是 `tools/bin/product-metrics.mjs` 与采集器共用的数据契约：
 * 一行一个 JSON 快照，字段见 `docs/product/releases/v0.1.0/02-设计与决策.md` §3.3。
 * 现场经验：这份文件会被手改、被别的脚本追加、会有半截行（进程被 kill），
 * 所以**坏行必须跳过而不是让整页崩**。
 */

import fs from 'node:fs/promises';

/** 默认只读尾部 2 MB：历史再长，面板也只画最近几十条。 */
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

/** 解析 JSONL 文本；坏行、空行、非对象都跳过。 */
export function parseHistoryText(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.length < 8) continue; // 半截行
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    if (typeof parsed.ts !== 'string' && typeof parsed.date !== 'string') continue;
    rows.push(parsed);
  }
  return rows;
}

/** 有 `project` 字段 = 本插件（或新采集器）写的行；旧 tools/bin/product-metrics.mjs 不写它。 */
function hasProject(row) {
  return typeof row?.project === 'string' && row.project.trim() !== '';
}

/**
 * 同一天采了多次就取最后一条（文件顺序 = 时间顺序），结果按日期升序。
 *
 * `options.preferProject: true` 时，同一天里**优先取带 `project` 字段的行**：
 * 旧采集器每天还会往同一批文件追加一行（无 project、带 comparators），
 * 它常常比插件的 09:00 更晚，不这样挑就会一直拿到旧格式的「最新快照」。
 */
export function latestPerDate(rows, options = {}) {
  const preferProject = options.preferProject === true;
  const byDate = new Map();
  for (const row of rows ?? []) {
    const date = typeof row.date === 'string' && row.date ? row.date : String(row.ts ?? '').slice(0, 10);
    if (!date) continue;
    const prev = byDate.get(date);
    if (preferProject && prev && hasProject(prev) && !hasProject(row)) continue;
    byDate.set(date, row);
  }
  return Array.from(byDate.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, row]) => ({ ...row, date }));
}

/** 数一数文件里有几行是旧格式（没有 `project` 字段）——只用于在面板上如实提示。 */
export function countForeignRows(rows) {
  let count = 0;
  for (const row of rows ?? []) if (!hasProject(row)) count += 1;
  return count;
}

/**
 * @returns {Promise<{ok:boolean, rows:object[], error:string|null, truncated:boolean, size:number}>}
 */
export async function readHistory(filePath, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : DEFAULT_MAX_BYTES;
  try {
    const stat = await fs.stat(filePath);
    let text;
    let truncated = false;
    if (stat.size > maxBytes) {
      const handle = await fs.open(filePath, 'r');
      try {
        const buffer = Buffer.alloc(maxBytes);
        await handle.read(buffer, 0, maxBytes, stat.size - maxBytes);
        text = buffer.toString('utf8');
        // 尾部切片的第一行可能是半行，丢掉
        const firstBreak = text.indexOf('\n');
        text = firstBreak >= 0 ? text.slice(firstBreak + 1) : '';
        truncated = true;
      } finally {
        await handle.close();
      }
    } else {
      text = await fs.readFile(filePath, 'utf8');
    }
    return { ok: true, rows: parseHistoryText(text), error: null, truncated, size: stat.size };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ok: false, rows: [], error: '没有历史快照', truncated: false, size: 0 };
    }
    return { ok: false, rows: [], error: `读取失败：${error?.message ?? String(error)}`, truncated: false, size: 0 };
  }
}

/** 一份快照里各 tag 的累计取件：{ v1.3.4: 1433, ... }。 */
export function downloadsOf(row) {
  const releases = row?.releases;
  if (!releases || typeof releases !== 'object') return {};
  const out = {};
  for (const [tag, value] of Object.entries(releases)) {
    const downloads = typeof value === 'number' ? value : Number(value?.downloads);
    if (Number.isFinite(downloads)) out[tag] = downloads;
  }
  return out;
}

/** 最新一条快照（同一天多条取最后）。 */
export function lastSnapshot(rows) {
  const list = latestPerDate(rows);
  return list.length ? list[list.length - 1] : null;
}
