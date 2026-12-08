/**
 * 联网采集的 provider 层：**只读公开接口、只用 GET、只带一个 User-Agent**。
 *
 * 域名白名单是硬约束（测试里钉死）：插件不埋点、不上传任何东西，
 * 这五个域名就是它全部的对外网络面。
 */

/** 唯一允许联网的五个域名（`collect-tests.mjs` 会逐条核对）。 */
export const ALLOWED_HOSTS = [
  'api.github.com',
  'gitee.com',
  'registry.npmjs.org',
  'api.npmjs.org',
  'raw.githubusercontent.com',
];

export const MARKET_RAW_BASE = 'https://raw.githubusercontent.com/awesome-dsh-plugin/awesome-dsh-plugin/main/data/plugins/';

/** 市场条目地址：显式配置优先，否则按「owner__repo.yml」拼。 */
export function marketEntryUrl(project) {
  if (!project || typeof project !== 'object') return null;
  if (typeof project.marketUrl === 'string' && project.marketUrl.trim()) return project.marketUrl.trim();
  if (typeof project.github === 'string' && /^[^/\s]+\/[^/\s]+$/.test(project.github.trim())) {
    return `${MARKET_RAW_BASE}${project.github.trim().replace('/', '__')}.yml`;
  }
  return null;
}

export function assertAllowedUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`不是合法地址：${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`只允许 https：${url}`);
  if (!ALLOWED_HOSTS.includes(parsed.hostname)) throw new Error(`不在白名单内的域名：${parsed.hostname}`);
  return parsed;
}

/**
 * GET 一个 JSON。失败一律抛，由编排层记进 `errors[]`。
 * `fetchImpl` 可注入 —— 测试里不许真的发请求。
 */
export async function getJson(url, options = {}) {
  assertAllowedUrl(url);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('当前环境没有 fetch');
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30000;
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: {
      accept: 'application/json',
      'user-agent': 'dsh-product-insight',
      ...(options.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response || !response.ok) throw new Error(`HTTP ${response?.status ?? '???'}`);
  return response.json();
}

async function getText(url, options = {}) {
  assertAllowedUrl(url);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30000;
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { 'user-agent': 'dsh-product-insight' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response || !response.ok) throw new Error(`HTTP ${response?.status ?? '???'}`);
  return response.text();
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 市场条目里只有一行能认：`tarball: https://…/releases/download/<tag>/<file>`。 */
export function pinFromEntryText(text) {
  if (typeof text !== 'string') return null;
  const match = /^\s*tarball:\s*(\S+)\s*$/m.exec(text);
  if (!match) return null;
  const url = match[1].replace(/^['"]|['"]$/g, '');
  const version = /\/download\/([^/]+)\//.exec(url);
  return version ? version[1] : null;
}

/**
 * 读市场条目原文。
 *
 * 为什么不用单一路径：`raw.githubusercontent.com` 在本机实测**冷启动会挂住**
 * （第一次请求 10s 不返回，之后才快）——只走 raw 会让市场钉版经常性地变成"未知"。
 * 所以先走 GitHub contents API（同一台机器上稳定），失败再退回 raw 并重试一次。
 * 两条路径都在白名单内，且都是公开只读 GET。
 */
async function readMarketEntry(entryUrl, opts) {
  const raw = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+?)(?:\?.*)?$/.exec(entryUrl);
  let lastError = null;
  if (raw) {
    const [, owner, repo, ref, path] = raw;
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${ref}`;
    try {
      const data = await getJson(apiUrl, opts);
      const content = typeof data?.content === 'string' ? data.content.replace(/\s+/g, '') : '';
      if (content) return Buffer.from(content, 'base64').toString('utf8');
      lastError = new Error('GitHub contents 没给 content');
    } catch (error) {
      // 404 = 条目确实不存在（还没被市场收录）。此时的 raw 一定也没有，别再等它超时。
      if (String(error?.message ?? '').includes('HTTP 404')) throw new Error('市场条目不存在（HTTP 404）');
      lastError = error;
    }
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await getText(entryUrl, opts);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('读不到市场条目');
}

/**
 * 造一组 provider。每个 provider 返回 `{ label, run }`；
 * `run()` 成功返回归一化数据，失败抛错（编排层负责转成一条 `errors[]`）。
 */
export function makeProviders({ project, fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  const repo = typeof project?.github === 'string' ? project.github.trim() : '';
  const gitee = typeof project?.gitee === 'string' ? project.gitee.trim() : '';
  const npm = typeof project?.npm === 'string' ? project.npm.trim() : '';
  const entryUrl = marketEntryUrl(project);
  const opts = { fetchImpl, timeoutMs };
  const list = [];

  if (repo) {
    list.push({
      key: 'github.repo',
      label: 'GitHub 仓库',
      run: async () => {
        const data = await getJson(`https://api.github.com/repos/${repo}`, opts);
        return {
          stars: num(data?.stargazers_count),
          forks: num(data?.forks_count),
          watchers: num(data?.subscribers_count ?? data?.watchers_count),
          openIssues: num(data?.open_issues_count),
          pushedAt: typeof data?.pushed_at === 'string' ? data.pushed_at : null,
        };
      },
    });
    list.push({
      key: 'github.releases',
      label: 'GitHub Release',
      run: async () => {
        const data = await getJson(`https://api.github.com/repos/${repo}/releases?per_page=30`, opts);
        if (!Array.isArray(data)) return {};
        const releases = {};
        for (const item of data) {
          if (!item || item.draft || typeof item.tag_name !== 'string') continue;
          const assets = Array.isArray(item.assets) ? item.assets : [];
          // 发布完整性要用「有没有 .tgz 附件」判：v0.1.1 就是 Release 建好、附件漏挂，
          // 市场条目里的 tarball 链接直接 404，而当时 CI 全绿。
          const tgz = assets.find((asset) => /\.tgz$/i.test(String(asset?.name || '')));
          releases[item.tag_name] = {
            downloads: assets.reduce((sum, asset) => sum + (num(asset?.download_count) ?? 0), 0),
            size: assets.reduce((sum, asset) => sum + (num(asset?.size) ?? 0), 0),
            published: typeof item.published_at === 'string' ? item.published_at : null,
            assets: assets.length,
            hasTgz: Boolean(tgz),
            tgzBytes: tgz ? num(tgz.size) : null,
          };
        }
        return releases;
      },
    });
  }

  if (gitee) {
    list.push({
      key: 'gitee.repo',
      label: 'Gitee 仓库',
      run: async () => {
        const data = await getJson(`https://gitee.com/api/v5/repos/${gitee}`, opts);
        return {
          stars: num(data?.stargazers_count),
          forks: num(data?.forks_count),
          watches: num(data?.watchers_count),
          openIssues: num(data?.open_issues_count),
        };
      },
    });
    list.push({
      key: 'gitee.releases',
      label: 'Gitee Release',
      run: async () => {
        const data = await getJson(`https://gitee.com/api/v5/repos/${gitee}/releases?per_page=30`, opts);
        if (!Array.isArray(data)) return {};
        const releases = {};
        for (const item of data) {
          if (!item || typeof item.tag_name !== 'string') continue;
          const attachments = Array.isArray(item.assets) ? item.assets : Array.isArray(item.attach_files) ? item.attach_files : [];
          releases[item.tag_name] = attachments.reduce((sum, asset) => sum + (num(asset?.download_count ?? asset?.downloads) ?? 0), 0);
        }
        return releases;
      },
    });
  }

  if (npm) {
    list.push({
      key: 'npm.meta',
      label: 'npm 版本',
      run: async () => {
        const data = await getJson(`https://registry.npmjs.org/${encodeURIComponent(npm)}`, opts);
        return {
          version: typeof data?.['dist-tags']?.latest === 'string' ? data['dist-tags'].latest : null,
          versions: data?.versions && typeof data.versions === 'object' ? Object.keys(data.versions) : [],
          created: typeof data?.time?.created === 'string' ? data.time.created : null,
          modified: typeof data?.time?.modified === 'string' ? data.time.modified : null,
        };
      },
    });
    list.push({
      key: 'npm.downloads',
      label: 'npm 下载量',
      run: async () => {
        const windows = ['last-day', 'last-week', 'last-month'];
        const out = {};
        for (const window of windows) {
          const data = await getJson(`https://api.npmjs.org/downloads/point/${window}/${encodeURIComponent(npm)}`, opts);
          out[window === 'last-day' ? 'lastDay' : window === 'last-week' ? 'lastWeek' : 'lastMonth'] = num(data?.downloads);
        }
        return out;
      },
    });
  }

  if (entryUrl) {
    list.push({
      key: 'market.pin',
      label: '市场条目',
      run: async () => {
        const text = await readMarketEntry(entryUrl, opts);
        return { pin: pinFromEntryText(text), entryUrl };
      },
    });
  }

  return list;
}

/** 这个项目有没有配置任何远程渠道（没有就跳过联网）。 */
export function hasRemote(project) {
  return Boolean(
    project && typeof project === 'object'
      && ((typeof project.github === 'string' && project.github.trim())
        || (typeof project.gitee === 'string' && project.gitee.trim())
        || (typeof project.npm === 'string' && project.npm.trim())),
  );
}
