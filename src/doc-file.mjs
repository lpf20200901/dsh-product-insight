/**
 * 产品流程文档只读：把「项目目录 + docs/product 下相对路径」解析成可读文本。
 *
 * 只接受 docs/product 直接下的 .md，或 docs/product/releases/<版本>/<文件>.md；
 * 任何 `..`、绝对路径、非 .md 一律拒绝。前端只有点开文档时才调用，不参与采集。
 */
import fs from 'node:fs';
import path from 'node:path';

export const DOC_MAX_BYTES = 256 * 1024;

/** 归一化并校验相对路径；不合法返回 null。 */
export function normalizeDocPath(file) {
  if (typeof file !== 'string') return null;
  const raw = file.replace(/\\/g, '/').trim();
  if (!raw || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null;
  const parts = raw.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) return null;
  if (parts.length === 1) return /\.md$/i.test(parts[0]) ? parts[0] : null;
  if (parts.length === 3 && parts[0] === 'releases' && /\.md$/i.test(parts[2])) return parts.join('/');
  return null;
}

export function readProductDoc(projectDir, file) {
  const rel = normalizeDocPath(file);
  if (!rel) return { ok: false, error: '只支持 docs/product 下的 .md 文档' };
  if (typeof projectDir !== 'string' || !projectDir) return { ok: false, error: '找不到项目目录' };
  const base = path.join(projectDir, 'docs', 'product');
  const abs = path.join(base, ...rel.split('/'));
  if (!abs.startsWith(base + path.sep)) return { ok: false, error: '只支持 docs/product 下的 .md 文档' };
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile()) return { ok: false, error: '不是文件：' + rel };
    if (stat.size > DOC_MAX_BYTES) return { ok: false, error: '文档太大（超过 256KB），请直接在编辑器里看' };
    return { ok: true, file: rel, content: fs.readFileSync(abs, 'utf8'), bytes: stat.size };
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: false, error: '文档不存在：' + rel };
    return { ok: false, error: '读取文档失败：' + (error && error.message ? error.message : String(error)) };
  }
}
