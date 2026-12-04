/**
 * 把一次采集追加成一行 JSON —— 形状与 `tools/bin/product-metrics.mjs` 完全一致，
 * 两边的 `history.jsonl` 可以混着读（谁采的都一样）。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { localDate } from '../schedule.mjs';

/** 一行快照。拿不到的字段写 null（**不写 0**：0 在图表里会变成假事实）。 */
export function buildRow({ name, collected = {}, errors = [], now = new Date() }) {
  return {
    ts: new Date(now).toISOString(),
    date: localDate(now),
    project: name,
    errors: Array.isArray(errors) ? errors.slice() : [],
    github: collected.github ?? null,
    releases: collected.releases ?? null,
    gitee: collected.gitee ?? null,
    giteeReleases: collected.giteeReleases ?? null,
    npm: collected.npm ?? null,
    comparators: {},
    market: collected.market ?? null,
  };
}

export async function appendSnapshot(historyPath, row) {
  if (typeof historyPath !== 'string' || !historyPath) throw new Error('没有 history.jsonl 路径');
  await fs.mkdir(path.dirname(historyPath), { recursive: true });
  await fs.appendFile(historyPath, `${JSON.stringify(row)}\n`, 'utf8');
  return historyPath;
}
