import { readFile } from 'node:fs/promises';
import { harnessPath, harnessIds, harnessKind } from './shared.mjs';
import { scanSkillsDir } from './skill-scan.mjs';
import { readClaudePlugins } from './plugins/claude-code.mjs';
import { readCodexPlugins } from './plugins/codex.mjs';
import { readAntigravityPlugins } from './plugins/antigravity.mjs';
import { readPiPlugins, filterPiSkills } from './plugins/pi.mjs';
import { readOpenCodePlugins } from './plugins/opencode.mjs';

const readers = {
  codex: readCodexPlugins,
  'claude-code': readClaudePlugins,
  antigravity: readAntigravityPlugins,
  pi: readPiPlugins,
  opencode: readOpenCodePlugins,
};
export const supportsPlugins = kind => Object.hasOwn(readers, kind);
const BUILTIN_MARKETPLACES = ['openai-bundled', 'openai-primary-runtime'];

// 只在本次读取中复用同一文件的内容（含正在读取的 Promise）。操作前校验和操作后刷新各自重新读取。
export function snapshotReader() {
  const pending = new Map();
  return file => {
    if (!pending.has(file)) pending.set(file, readFile(file, 'utf8'));
    return pending.get(file);
  };
}

// 每个端实例独立发现。先按插件保留实际内容，再由全局视图过滤停用项、合并同名项。
export async function discoverPlugins(paths, { read = snapshotReader(), skillsOnly = false } = {}) {
  const ids = harnessIds(paths).filter(id => supportsPlugins(harnessKind(paths, id)));
  return Object.fromEntries(await Promise.all(ids.map(async id => {
    const kind = harnessKind(paths, id);
    const ctx = { target: harnessPath(paths, id), paths, read, skillsOnly, errors: [], skillErrors: [] };
    let plugins = [];
    try {
      plugins = await readers[kind](ctx);
    } catch (error) {
      ctx.errors.push(error.message);
      ctx.skillErrors.push(error.message);
    }
    for (const plugin of plugins) {
      plugin.skills = [];
      const errors = [];
      for (const source of plugin.skillSources ?? []) {
        let items = await scanSkillsDir(source, kind, errors, read);
        if (kind === 'pi') items = filterPiSkills(items, source.filters, paths.home);
        for (const item of items) plugin.skills.push({ ...item, plugin: source.plugin || plugin.name, shared: false });
      }
      ctx.errors.push(...errors);
      if (plugin.enabled || kind === 'pi') ctx.skillErrors.push(...errors);
    }
    return [id, { kind, plugins, errors: ctx.errors, skillErrors: ctx.skillErrors, baseSkills: ctx.baseSkills }];
  })));
}

// 只向插件详情发送资源名称，过滤掉内部路径规则、Hook 命令和配置内容。
function details(plugin) {
  const { version, installPath, enabled, type, source } = plugin;
  return {
    version, installPath, enabled: enabled ?? null, type, source,
    skills: [...new Set(plugin.skills.filter(item => !item.broken).map(item => item.name))].sort(),
    hooks: [...new Set((plugin.hooks ?? []).map(hook => hook.event))].sort(),
    mcpServers: plugin.mcpServers ?? [],
  };
}

export function mergePlugins(state) {
  const rows = new Map();
  const byName = new Map();
  const errors = {};
  const entries = Object.entries(state);
  // 先建立市场行，再合并无市场的同名插件和资源包，顺序不受 provider 返回顺序影响。
  const priority = kind => ({ antigravity: 1, pi: 2, opencode: 3 })[kind] ?? 0;
  entries.sort(([, a], [, b]) => priority(a.kind) - priority(b.kind));
  for (const [harnessId, result] of entries) {
    if (result.errors.length) errors[harnessId] = [...new Set(result.errors)].join('；');
    for (const plugin of result.plugins) {
      const { name, marketplace = '', type } = plugin;
      let id = type ? `${name}@${harnessId}:${plugin.installPath}` : `${name}@${marketplace}`;
      if (result.kind === 'antigravity' || type === 'package') {
        const match = byName.get(name)?.find(row => !row.harnesses[harnessId] && (result.kind === 'antigravity' || !row.builtin));
        if (match) id = match.id;
      }
      if (!rows.has(id)) {
        const row = { id, name, marketplace, builtin: BUILTIN_MARKETPLACES.includes(marketplace), harnesses: {} };
        rows.set(id, row);
        if (type !== 'extension') {
          if (!byName.has(name)) byName.set(name, []);
          byName.get(name).push(row);
        }
      }
      rows.get(id).harnesses[harnessId] = details(plugin);
    }
  }
  return { plugins: [...rows.values()].sort((a, b) => a.id.localeCompare(b.id)), errors };
}

export async function listPlugins(paths) {
  return mergePlugins(await discoverPlugins(paths));
}
