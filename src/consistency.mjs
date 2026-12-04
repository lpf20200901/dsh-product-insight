/**
 * 四渠道一致性判定 —— 本插件的核心，也是唯一"业务规则"。
 *
 * 为什么要有它：`dsh-memory-delta` 出过两次真实的发布事故 ——
 *   ① 仓库已经是 v1.3.3、市场条目还钉在 v1.1.0（2026-09-20 → 10-08），装下去的是会写
 *      自定义 `kind` 的老版；
 *   ② better-sidebar 推荐目录钉在 `#v1.0.0`，直到 2026-10-10 才对齐。
 * 两次都不是写代码出错，而是"发布这件事本身没有单一视图"。
 *
 * 这里只做纯计算：输入各渠道拿到的版本集合，输出逐版本、逐渠道的状态。
 * 抓取在 `collect/`，渲染在 `client/`，判定只有这一份。
 *
 * 版本一律**归一成不带 `v` 前缀**再比较（GitHub tag 是 `v1.3.4`、npm 是 `1.3.4`、
 * 市场 tarball 路径里又是 `v1.3.4` —— 不归一就永远判定不一致）。
 */

const TONES = { green: 'green', amber: 'amber', red: 'red', gray: 'gray' };

/** 状态 → 颜色 + 短标签 + 长说明；渲染层只认这张表，不自己拼字符串。 */
export const STATUS = {
  ok: { tone: TONES.green, label: '一致', note: '最新版在四个渠道上指向同一个版本' },
  'market-lag': { tone: TONES.red, label: '市场落后', note: '' },
  'market-ahead': { tone: TONES.red, label: '市场超前', note: '' },
  'market-unknown': { tone: TONES.gray, label: '市场未知', note: '市场条目抓取失败，无法判定' },
  'market-unconfigured': { tone: TONES.gray, label: '未配市场', note: '没有配置市场条目地址' },
  'gitee-missing': { tone: TONES.amber, label: 'Gitee 缺', note: 'GitHub 有这个版本，Gitee 没有' },
  'npm-missing': { tone: TONES.amber, label: 'npm 缺', note: 'GitHub 有这个版本，npm 上没有' },
  dev: { tone: TONES.gray, label: '本地开发中', note: '只存在于本地 docs，不参与一致性判定' },
  old: { tone: TONES.gray, label: '历史版本', note: '' },
};

function comparePre(a, b) {
  // 没有预发布 > 有预发布（1.2.3 > 1.2.3-rc.1）
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const len = Math.max(a.length, b.length);
  for (let index = 0; index < len; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const leftNum = /^\d+$/.test(left);
    const rightNum = /^\d+$/.test(right);
    if (leftNum && rightNum) {
      const diff = Number(left) - Number(right);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (leftNum !== rightNum) {
      return leftNum ? -1 : 1; // 数字标识符优先级低于字母标识符
    } else if (left !== right) {
      return left > right ? 1 : -1;
    }
  }
  return 0;
}

/** 只认 `X.Y.Z` 或 `X.Y.Z-pre`；不合法返回 null。 */
export function parseVersion(raw) {
  if (typeof raw !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : null,
  };
}

/** 版本比较：a>b → 1，a<b → -1，相等 0；任一不合法 → null（调用方必须处理 null）。 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  return comparePre(left.pre, right.pre);
}

/** `v1.3.4` / `1.3.4` → `1.3.4`；不认识的原样返回（去空白）。 */
export function canonicalVersion(raw) {
  const parsed = parseVersion(raw);
  if (!parsed) return String(raw ?? '').trim();
  const base = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  return parsed.pre ? `${base}-${parsed.pre.join('.')}` : base;
}

/** 展示用：`1.3.4` → `v1.3.4`（本地 docs 目录名通常也带 v，归一后统一补回来）。 */
export function displayVersion(canonical) {
  return canonical ? `v${canonical}` : '';
}

/**
 * npm staging 的占位版本。`npm stage publish` 会在版本列表里留下 `0.0.0-stage`，
 * 它不是任何一次真实发布，混进矩阵会让"最新版"判定和渠道对照都失真。
 */
export function isStagingVersion(canonical) {
  return /^0\.0\.0(?:-|$)/.test(String(canonical ?? ''));
}

function uniq(list) {
  return Array.from(new Set((list ?? []).filter((item) => typeof item === 'string' && item.trim()).map((s) => s.trim())));
}

/** 去重 + 归一 + 从新到旧；不合法版本排在最后（保持输入顺序）。 */
export function sortVersionsDesc(list) {
  const seen = new Set();
  const valid = [];
  const invalid = [];
  for (const raw of list ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const value = canonicalVersion(raw);
    if (seen.has(value)) continue;
    seen.add(value);
    if (parseVersion(value)) valid.push(value);
    else invalid.push(value);
  }
  valid.sort((a, b) => (compareVersions(b, a) ?? 0));
  return valid.concat(invalid);
}

/**
 * @param {object} input
 * @param {string[]} input.githubTags     GitHub Release 的 tag
 * @param {string[]} input.giteeTags      Gitee Release 的 tag
 * @param {string[]} input.npmVersions    npm 上已有版本（缺则用 npmVersion）
 * @param {string|null} input.npmVersion  npm 的 latest
 * @param {string|null} input.marketPin   市场条目里钉的版本
 * @param {boolean} input.marketConfigured 是否配置了市场条目地址
 * @param {string[]} input.localVersions 本地 docs/product/releases/ 下的版本目录名
 * @param {string|null} input.current      flow.json 的 current
 * @param {Record<string, number>} input.downloads  每个 tag 的累计取件（可缺）
 */
export function evaluateChannels(input = {}) {
  const rawByCanon = new Map();
  const canonList = (list) =>
    uniq(list).map((raw) => {
      const canonical = canonicalVersion(raw);
      if (!rawByCanon.has(canonical)) rawByCanon.set(canonical, raw);
      return canonical;
    });
  const displayOf = (canonical) => rawByCanon.get(canonical) ?? displayVersion(canonical);

  const githubTags = sortVersionsDesc(canonList(input.githubTags));
  const giteeTags = canonList(input.giteeTags);
  const npmVersions = canonList(input.npmVersions ?? (input.npmVersion ? [input.npmVersion] : []))
    // npm 的 staging 占位版本（`0.0.0-stage` / `0.0.0`）不是真实发布，会把矩阵撑出一行假版本；
    // 只有当某个真实渠道（GitHub / Gitee）也发过这个版本时才保留。
    .filter((tag) => !isStagingVersion(tag) || githubTags.includes(tag) || giteeTags.includes(tag));
  const localVersions = canonList(input.localVersions);
  const marketPinRaw = typeof input.marketPin === 'string' && input.marketPin.trim() ? input.marketPin.trim() : null;
  const marketPin = marketPinRaw ? canonicalVersion(marketPinRaw) : null;
  const marketConfigured = input.marketConfigured !== false;

  const downloads = {};
  for (const [key, value] of Object.entries(input.downloads && typeof input.downloads === 'object' ? input.downloads : {})) {
    const canonical = canonicalVersion(key);
    if (Number.isFinite(value)) downloads[canonical] = value;
  }

  // 全部出现过的版本 = GitHub ∪ Gitee ∪ npm ∪ 市场钉的 ∪ 本地
  const all = sortVersionsDesc([...githubTags, ...giteeTags, ...npmVersions, ...(marketPin ? [marketPin] : []), ...localVersions]);

  // 「最新已发布」= 渠道里真实的最高版本，**不是**数组第一项（数组里可能混进本地 docs 版本）
  const released = all.filter((tag) => githubTags.includes(tag) || giteeTags.includes(tag) || npmVersions.includes(tag));
  const stable = released.filter((tag) => !parseVersion(tag)?.pre);
  const latest = stable[0] ?? released[0] ?? null;

  // 市场钉的版本相对"最新"的关系
  let market = { state: 'unconfigured', note: STATUS['market-unconfigured'].note };
  if (marketConfigured) {
    if (!marketPin) market = { state: 'unknown', note: STATUS['market-unknown'].note };
    else if (!all.includes(marketPin)) market = { state: 'unknown', note: `市场钉 ${displayOf(marketPin)}，各渠道都没有这个版本` };
    else if (!latest) market = { state: 'unknown', note: '没有可用版本，无法判定' };
    else if (marketPin === latest) market = { state: 'pin', note: `市场钉 ${displayOf(marketPin)} = 最新` };
    else {
      const order = compareVersions(marketPin, latest);
      if (order === -1) market = { state: 'lag', note: `市场落后：钉 ${displayOf(marketPin)}，最新 ${displayOf(latest)}` };
      else if (order === 1) market = { state: 'ahead', note: `市场超前：钉 ${displayOf(marketPin)}，最新 ${displayOf(latest)}` };
      else market = { state: 'unknown', note: `市场钉 ${displayOf(marketPin)}，与 ${displayOf(latest)} 无法比较` };
    }
  }

  const rows = all.map((tag) => {
    const onGithub = githubTags.includes(tag);
    const onGitee = giteeTags.includes(tag);
    const onNpm = npmVersions.includes(tag);
    const onMarket = marketPin === tag;
    const isLatest = tag === latest;
    const isLocalOnly = !onGithub && !onGitee && !onNpm && !onMarket;

    let statusKey;
    if (isLocalOnly) statusKey = 'dev';
    else if (!onGithub && onMarket) statusKey = 'market-ahead';
    else if (!onGithub) statusKey = 'old';
    else if (!isLatest) statusKey = 'old';
    else if (market.state === 'lag') statusKey = 'market-lag';
    else if (market.state === 'ahead') statusKey = 'market-ahead';
    else if (market.state === 'unknown') statusKey = 'market-unknown';
    else if (market.state === 'unconfigured') statusKey = 'market-unconfigured';
    else if (!onGitee) statusKey = 'gitee-missing';
    else if (!onNpm) statusKey = 'npm-missing';
    else statusKey = 'ok';

    const status = STATUS[statusKey] ?? STATUS.old;
    const missing = [];
    if (!onGitee) missing.push('Gitee');
    if (!onNpm) missing.push('npm');
    const note =
      market.state === 'lag' || market.state === 'ahead'
        ? market.note
        : statusKey === 'old'
          ? missing.length
            ? `历史版本，${missing.join(' / ')} 上没有`
            : ''
          : status.note;

    const download = downloads[tag];
    return {
      tag,
      displayTag: displayOf(tag),
      isLatest: Boolean(isLatest),
      channels: {
        github: onGithub,
        gitee: onGitee,
        npm: onNpm,
        market: onMarket,
      },
      status: statusKey,
      tone: isLatest ? status.tone : TONES.gray,
      label: status.label,
      note,
      downloads: Number.isFinite(download) ? download : null,
    };
  });

  return {
    rows,
    latest,
    latestRow: rows.find((row) => row.isLatest) ?? null,
    market,
    counts: {
      total: rows.length,
      bad: rows.filter((row) => row.tone === TONES.red).length,
      warn: rows.filter((row) => row.tone === TONES.amber).length,
      ok: rows.filter((row) => row.tone === TONES.green).length,
    },
    githubTags,
    giteeTags,
    npmVersions,
    localVersions,
    current: typeof input.current === 'string' && input.current ? input.current : null,
  };
}

/** 一句话结论（面板顶部与 README 示例共用）。 */
export function summarize(result) {
  if (!result || !result.latest) return '还没有任何发布记录';
  const row = result.latestRow;
  if (!row) return `最新 ${displayVersion(result.latest)}`;
  if (row.tone === TONES.green) return `最新 ${row.displayTag}，四个渠道一致`;
  return `最新 ${row.displayTag}，${row.label}${row.note ? `：${row.note}` : ''}`;
}
