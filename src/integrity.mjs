/**
 * 发布完整性：把「这一版到底发出去没有」变成可判定的假命题。
 *
 * 来由（2026-12-07/08 两次真实事故）：
 *   · v0.1.1 的 GitHub Release 建好了，**附件漏挂** —— 市场 tarball 链接会 404；
 *   · v0.1.2 的发布工作流 success，npm 上**其实没有这版**（Trusted Publisher 只给了暂存权限）。
 * 两次都是"CI 全绿、东西没发出去"。这两件事都能从公开数据直接判出来，就不该靠人去四个网站对。
 *
 * 判定只看**已采集到的快照字段**（不额外发请求）：
 *   releases[tag]  → GitHub 上有这个 Release 吗、带没带 .tgz
 *   npm.version    → npm 的 dist-tags.latest
 *   npm.versions   → npm 上有没有这个版本号
 *   giteeReleases  → Gitee 上有没有这个版本
 *   marketPin      → 市场条目钉的是哪一版
 *
 * 缺口要如实说「没数据」，不能把"没采到"当成"没发"。
 */

export const INTEGRITY_STATUS = {
  ok: 'ok',
  bad: 'bad',
  warn: 'warn',
  unknown: 'unknown',
};

function str(v) {
  return typeof v === 'string' && v ? v : null;
}

function hasTag(map, tag) {
  return Boolean(map && typeof map === 'object' && Object.hasOwn(map, tag));
}

const canon = (v) => String(v ?? '').replace(/^v/i, '');

/**
 * 在 `{tag: value}` 里按"去掉 v 前缀"找同一个版本。
 * 快照里的 key 是原始 tag（`v1.3.5`），而 channels 给的是归一后的 `1.3.5` —— 不归一就永远对不上。
 */
function lookup(map, version) {
  if (!map || typeof map !== 'object') return null;
  if (Object.hasOwn(map, version)) return { key: version, value: map[version] };
  const want = canon(version);
  for (const key of Object.keys(map)) {
    if (canon(key) === want) return { key, value: map[key] };
  }
  return null;
}

/**
 * @param {{
 *   latest?: string|null,
 *   releases?: object|null,
 *   npm?: object|null,
 *   giteeReleases?: object|null,
 *   marketPin?: string|null,
 * }} input
 * @returns {{rows: Array<{id:string,label:string,status:string,detail:string}>,
 *            summary:{ok:number,bad:number,warn:number,unknown:number,complete:boolean}}}
 */
export function evaluateIntegrity({ latest, releases, npm, giteeReleases, marketPin } = {}) {
  const tag = str(latest);
  const rows = [];
  const row = (id, label, status, detail) => rows.push({ id, label, status, detail });

  if (!tag) {
    return {
      rows: [],
      summary: { ok: 0, bad: 0, warn: 0, unknown: 0, complete: false, note: '还没有已发布版本，先不用查' },
    };
  }

  // ① GitHub Release + 附件
  const rel = lookup(releases, tag);
  if (!releases || typeof releases !== 'object') {
    row('github-release', 'GitHub Release', INTEGRITY_STATUS.unknown, '没有 GitHub 数据');
  } else if (!rel) {
    row('github-release', 'GitHub Release', INTEGRITY_STATUS.bad, `GitHub 上没有 ${tag} 的 Release`);
  } else {
    const relValue = rel.value || {};
    // 老快照没有 hasTgz 字段：`assets` 是总数，不等于"有 tgz"，所以只能报未知
    if (typeof relValue.hasTgz === 'boolean') {
      if (relValue.hasTgz) {
        const bytes = Number.isFinite(relValue.tgzBytes) ? `（${relValue.tgzBytes.toLocaleString('en-US')} 字节）` : '';
        row('github-release', 'GitHub Release', INTEGRITY_STATUS.ok, `${rel.key} 已发布，附件在${bytes}`);
      } else {
        row('github-release', 'GitHub Release', INTEGRITY_STATUS.bad, `${rel.key} 的 Release 没有 .tgz 附件（市场会 404）`);
      }
    } else {
      row('github-release', 'GitHub Release', INTEGRITY_STATUS.unknown, '这份快照没记录附件明细（下次采集后可知）');
    }
  }

  // ② npm 上真有这版
  if (!npm || typeof npm !== 'object') {
    row('npm', 'npm', INTEGRITY_STATUS.unknown, '没有 npm 数据（或项目没配 npm）');
  } else if (!str(npm.version) && !Array.isArray(npm.versions)) {
    row('npm', 'npm', INTEGRITY_STATUS.unknown, '没有 npm 数据');
  } else if (Array.isArray(npm.versions) && npm.versions.length && !npm.versions.map(canon).includes(canon(tag))) {
    row('npm', 'npm', INTEGRITY_STATUS.bad, `npm 上没有 ${tag}（可能只是暂存，没真正发布）`);
  } else if (str(npm.version) && canon(npm.version) !== canon(tag)) {
    row('npm', 'npm', INTEGRITY_STATUS.bad, `npm latest 是 ${npm.version}，不是 ${tag}`);
  } else {
    row('npm', 'npm', INTEGRITY_STATUS.ok, `npm 上有 ${tag}`);
  }

  // ③ Gitee Release
  const gitee = lookup(giteeReleases, tag);
  if (!giteeReleases || typeof giteeReleases !== 'object') {
    row('gitee', 'Gitee Release', INTEGRITY_STATUS.unknown, '项目没配 Gitee');
  } else if (gitee) {
    row('gitee', 'Gitee Release', INTEGRITY_STATUS.ok, `Gitee 上有 ${gitee.key}`);
  } else {
    // 镜像渠道：缺了不是"发不出去"，但确实是四渠道不一致
    row('gitee', 'Gitee Release', INTEGRITY_STATUS.warn, `Gitee 还没有 ${tag}`);
  }

  // ④ 市场条目钉的版本
  const pin = str(marketPin);
  if (!pin) {
    row('market', '市场条目', INTEGRITY_STATUS.unknown, '没读到市场条目（没配 marketUrl 或抓取失败）');
  } else if (canon(pin) === canon(tag)) {
    row('market', '市场条目', INTEGRITY_STATUS.ok, `市场钉的就是 ${tag}`);
  } else {
    row('market', '市场条目', INTEGRITY_STATUS.bad, `市场钉的是 ${pin}，不是最新 ${tag}`);
  }

  const count = (s) => rows.filter((r) => r.status === s).length;
  return {
    rows,
    summary: {
      ok: count(INTEGRITY_STATUS.ok),
      bad: count(INTEGRITY_STATUS.bad),
      warn: count(INTEGRITY_STATUS.warn),
      unknown: count(INTEGRITY_STATUS.unknown),
      complete: count(INTEGRITY_STATUS.bad) === 0 && count(INTEGRITY_STATUS.warn) === 0 && count(INTEGRITY_STATUS.unknown) === 0,
    },
  };
}

/**
 * 给面板的一句话结论：有问题就说问题，没问题别占视线。
 * @param {{summary?: object}} integrity
 */
export function integrityHeadline(integrity) {
  const s = integrity?.summary;
  const total = s ? s.ok + s.bad + s.warn + s.unknown : 0;
  if (!s || total === 0) return null;
  if (s.bad) {
    const first = (integrity.rows || []).find((r) => r.status === INTEGRITY_STATUS.bad);
    return `这一版没发完整：${first ? `${first.label} —— ${first.detail}` : '有红项'}`;
  }
  if (s.warn) return '四渠道还没对齐（有黄项，不算失败）';
  if (s.unknown) return '有项查不到数据（不算失败）';
  return '这一版发齐了';
}
