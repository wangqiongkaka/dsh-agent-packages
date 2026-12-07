import { harnessPath, harnessIds, harnessKind } from './shared.mjs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readPiPlugins } from './pi-plugins.mjs';
import { readOpenCodePlugins } from './opencode.mjs';

export const PLUGIN_HARNESSES = ['codex', 'claude-code', 'antigravity', 'pi', 'opencode'];
// Codex 随应用自带的市场，插件归入单独的折叠组
export const BUILTIN_MARKETPLACES = ['openai-bundled', 'openai-primary-runtime'];

async function readJsonQuiet(filePath) {
  try { return JSON.parse(await readFile(filePath, 'utf8')); } catch { return null; }
}

async function readTextQuiet(filePath) {
  try { return await readFile(filePath, 'utf8'); } catch { return ''; }
}

async function manifestVersion(dir) {
  if (!dir) return '';
  for (const rel of [['.claude-plugin', 'plugin.json'], ['.codex-plugin', 'plugin.json'], ['plugin.json']]) {
    const manifest = await readJsonQuiet(join(dir, ...rel));
    if (typeof manifest?.version === 'string' && manifest.version.trim()) return manifest.version.trim();
  }
  return '';
}

function splitId(id) {
  const at = id.lastIndexOf('@');
  return at > 0 ? [id.slice(0, at), id.slice(at + 1)] : [id, ''];
}

// 供 Skills / Hooks 复用的三端插件清单；Pi 独立解析资源，避免误读其他端的 hooks。
export async function readPluginState(harnessPaths) {
  const state = {};

  for (const id of harnessIds(harnessPaths)) {
    const kind = harnessKind(harnessPaths, id);
    if (kind === 'claude-code') {
      const claudeDir = harnessPath(harnessPaths, id).pluginsDir;
      const claudeInstalled = await readJsonQuiet(join(claudeDir, 'installed_plugins.json'));
      // 停用的插件在 enabledPlugins 里记为 false；没有记录视为启用
      const claudeEnabled = (await readJsonQuiet(join(harnessPath(harnessPaths, id).configDir, 'settings.json')))?.enabledPlugins ?? {};
      state[id] = {
        plugins: await Promise.all(Object.entries(claudeInstalled?.plugins ?? {}).map(async ([id, entries]) => {
          const [name, marketplace] = splitId(id);
          const entry = Array.isArray(entries) ? (entries.find(e => e?.scope === 'user') ?? entries.find(e => e?.scope === 'managed' || !e?.scope) ?? entries[0]) : entries;
          let version = typeof entry?.version === 'string' && entry.version !== 'unknown' ? entry.version.trim() : '';
          if (!version) version = await manifestVersion(entry?.installPath);
          if (!version && typeof entry?.gitCommitSha === 'string') version = entry.gitCommitSha.slice(0, 7);
          return { name, marketplace, version, installPath: entry?.installPath || '', scope: entry?.scope, enabled: claudeEnabled[id] !== false };
        })),
      };
    } else if (kind === 'codex') {
      const codexHome = dirname(harnessPath(harnessPaths, id).mcpFile);
      const toml = await readTextQuiet(harnessPath(harnessPaths, id).mcpFile);
      const codexPlugins = [];
      for (const m of toml.matchAll(/^\[plugins\."([^"]+)"\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/gm)) {
        const [name, marketplace] = splitId(m[1]);
        let installPath = '';
        let version = '';
        try {
          const cacheRoot = join(codexHome, 'plugins', 'cache', marketplace, name);
          const latest = (await readdir(cacheRoot)).filter(v => !v.startsWith('.')).sort().pop() || '';
          if (latest) {
            installPath = join(cacheRoot, latest);
            version = await manifestVersion(installPath) || (latest === 'local' ? '' : latest);
          }
        } catch { /* 没有缓存目录时版本留空 */ }
        codexPlugins.push({ name, marketplace, version, installPath, enabled: !/^\s*enabled\s*=\s*false\b/m.test(m[2]) });
      }
      state[id] = { plugins: codexPlugins };
    }
  }

  const agyPlugins = [];
  if (!harnessIds(harnessPaths).includes('antigravity')) return state;
  // agy 停用记在 config.json 的 plugins.<名称>.enabled；没有记录视为启用
  const agyConfig = (await readJsonQuiet(join(dirname(harnessPaths.antigravity.pluginsDir), 'config.json')))?.plugins ?? {};
  try {
    for (const entry of await readdir(harnessPaths.antigravity.pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = join(harnessPaths.antigravity.pluginsDir, entry.name);
      agyPlugins.push({ name: entry.name, marketplace: '', version: await manifestVersion(dir), installPath: dir, enabled: agyConfig[entry.name]?.enabled !== false });
    }
  } catch { /* 目录不存在即没有插件 */ }
  state.antigravity = { plugins: agyPlugins };
  return state;
}

// 各端已启用插件的默认/清单 Skills 路径；单个来源失败保留其他插件并回传诊断。
export async function pluginSkillDirs(harnessPaths) {
  const state = await readPluginState(harnessPaths);
  const dirs = { errors: {} };
  for (const [id, { plugins }] of Object.entries(state)) {
    dirs[id] = [];
    const kind = harnessKind(harnessPaths, id);
    for (const plugin of plugins.filter(plugin => plugin.enabled && plugin.installPath && !['project', 'local'].includes(plugin.scope))) {
      try {
        const root = resolve(plugin.installPath);
        const manifests = kind === 'codex' ? ['.codex-plugin/plugin.json', '.claude-plugin/plugin.json'] : kind === 'claude-code' ? ['.claude-plugin/plugin.json'] : ['plugin.json'];
        let manifest = {};
        for (const rel of manifests) {
          let raw;
          try { raw = await readFile(join(root, rel), 'utf8'); } catch (error) {
            if (error.code === 'ENOENT') continue;
            throw new Error(`无法读取插件清单 ${join(root, rel)}（${error.code}）`);
          }
          try { manifest = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { throw new Error(`插件清单 ${join(root, rel)} 的 JSON 格式错误`); }
          if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error(`插件清单 ${join(root, rel)} 必须是 JSON 对象`);
          break;
        }
        const extra = kind === 'antigravity' || manifest.skills === undefined ? [] : Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills];
        const entries = [];
        for (const path of new Set(['./skills', ...extra])) {
          if (typeof path !== 'string' || !path.trim()) throw new Error('插件 skills 必须是路径或路径数组');
          const dir = resolve(root, path);
          const rel = relative(root, dir);
          if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`插件 ${plugin.name} 的 Skills 路径越界`);
          entries.push({ dir, plugin: plugin.name, boundary: root });
        }
        const defaultDir = await stat(join(root, 'skills')).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (kind === 'claude-code' && manifest.skills === undefined && !defaultDir?.isDirectory()) entries.push({ dir: root, plugin: plugin.name, rootOnly: true, boundary: root });
        dirs[id].push(...entries);
      } catch (error) {
        dirs.errors[id] = [dirs.errors[id], error.message].filter(Boolean).join('；');
      }
    }
  }
  return dirs;
}

// 已装插件按「名称@市场」合并；Antigravity 没有市场名，并入第一个同名行
export async function listPlugins(harnessPaths) {
  const state = await readPluginState(harnessPaths);
  const rows = new Map();
  for (const harnessId of Object.keys(state).filter(id => harnessKind(harnessPaths, id) !== 'antigravity')) {
    for (const plugin of state[harnessId].plugins) {
      const id = `${plugin.name}@${plugin.marketplace}`;
      if (!rows.has(id)) rows.set(id, { id, name: plugin.name, marketplace: plugin.marketplace, harnesses: {} });
      rows.get(id).harnesses[harnessId] = { version: plugin.version, installPath: plugin.installPath };
    }
  }
  for (const plugin of state.antigravity?.plugins ?? []) {
    const id = [...rows.keys()].find(key => rows.get(key).name === plugin.name) || `${plugin.name}@`;
    if (!rows.has(id)) rows.set(id, { id, name: plugin.name, marketplace: '', harnesses: {} });
    rows.get(id).harnesses.antigravity = { version: plugin.version, installPath: plugin.installPath };
  }
  const pi = harnessIds(harnessPaths).includes('pi') ? await readPiPlugins(harnessPaths) : { plugins: [], errors: [] };
  for (const plugin of pi.plugins) {
    const sameName = plugin.type === 'package' && [...rows.keys()].find(key => rows.get(key).name === plugin.name && !rows.get(key).harnesses.pi && !BUILTIN_MARKETPLACES.includes(rows.get(key).marketplace));
    const id = sameName || `${plugin.name}@pi:${plugin.installPath}`;
    if (!rows.has(id)) rows.set(id, { id, name: plugin.name, marketplace: '', harnesses: {} });
    const { name, ...entry } = plugin;
    rows.get(id).harnesses.pi = entry;
  }
  const opencode = harnessIds(harnessPaths).includes('opencode') ? await readOpenCodePlugins(harnessPaths) : { plugins: [], errors: [] };
  for (const plugin of opencode.plugins) {
    const sameName = plugin.type === 'package' && [...rows.keys()].find(key => rows.get(key).name === plugin.name && !rows.get(key).harnesses.opencode && !BUILTIN_MARKETPLACES.includes(rows.get(key).marketplace));
    const id = sameName || `${plugin.name}@opencode:${plugin.installPath}`;
    if (!rows.has(id)) rows.set(id, { id, name: plugin.name, marketplace: '', harnesses: {} });
    const { name, ...entry } = plugin;
    rows.get(id).harnesses.opencode = entry;
  }
  const sortBy = key => (a, b) => a[key].localeCompare(b[key]);
  return {
    plugins: [...rows.values()].map(row => ({ ...row, builtin: BUILTIN_MARKETPLACES.includes(row.marketplace) })).sort(sortBy('id')),
    errors: { ...(pi.errors.length ? { pi: pi.errors.join('；') } : {}), ...(opencode.errors.length ? { opencode: opencode.errors.join('；') } : {}) },
  };
}
