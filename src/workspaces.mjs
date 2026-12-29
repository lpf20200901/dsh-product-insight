/**
 * 工作区目录解析 —— 兼容宿主两代 Workspace 形状。
 *
 * - DSH 0.4.0 起：`Workspace` 不再带 `path` / `root`，只记 `defaultEnvironmentId`；
 *   目录在环境记录里，只能经 `workspaceRegistry.environments.mainDirectory(id)` 取。
 * - 更早（0.2.x / 0.3.x）：`Workspace.path` 就是目录。
 *
 * 两条都认：先走新接口；新接口拿不到（没 environments / 环境已删）再退回旧字段。
 */
export function workspacePathsOf(registry, onError) {
  const report = typeof onError === 'function' ? onError : () => {};
  if (!registry || typeof registry.list !== 'function') return [];
  let list;
  try {
    list = registry.list();
  } catch (error) {
    report(error);
    return [];
  }
  if (!Array.isArray(list)) return [];
  const environments = registry.environments;
  const paths = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const text = item.trim();
      if (text) paths.push(text);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    let path = '';
    const id = item.defaultEnvironmentId;
    if (typeof id === 'string' && id && environments && typeof environments.mainDirectory === 'function') {
      try {
        path = environments.mainDirectory(id);
      } catch (error) {
        report(error);
      }
    }
    if (typeof path !== 'string' || !path.trim()) path = item.path ?? item.root ?? '';
    if (typeof path === 'string' && path.trim()) paths.push(path.trim());
  }
  return paths;
}
