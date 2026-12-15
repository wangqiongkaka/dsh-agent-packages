import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import compareBuild from 'semver/functions/compare-build.js';
import valid from 'semver/functions/valid.js';
import { parseTomlSections } from '../mcp-render.mjs';
import { portable, readContents, splitId, text } from './shared.mjs';

// 对齐 Codex active_plugin_version：local 优先，其余版本两侧都符合 SemVer 时才按版本比较。
async function activeVersion(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const versions = entries.filter(item => item.isDirectory() && /^[a-zA-Z0-9_.+-]+$/.test(item.name)).map(item => item.name);
  if (versions.includes('local')) return 'local';
  return versions.sort((a, b) => valid(a) && valid(b) ? compareBuild(a, b) : a < b ? -1 : a > b ? 1 : 0).at(-1);
}

async function components(manifest) {
  const root = await manifest(['plugin.json']);
  if (portable(root.data)) {
    const overlay = root.data.extensions?.['com.openai'];
    const { data, file } = overlay ? { data: overlay, file: root.file } : await manifest(['.codex-plugin/plugin.json']);
    return { file, version: root.data.version, hooks: data.hooks, defaultMcp: ['mcp.json'] };
  }
  const { data, file } = await manifest(['.codex-plugin/plugin.json', '.claude-plugin/plugin.json']);
  return { file, version: text(data.version) || root.data.version, skills: data.skills, hooks: data.hooks,
    mcpServers: data.mcpServers, defaultMcp: data.mcpServers == null ? ['.mcp.json'] : [] };
}

export async function readCodexPlugins(ctx) {
  const { target, read, errors } = ctx;
  const toml = await read(target.mcpFile, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw new Error(`无法读取 Codex 配置（${error.code}）`);
  });
  const { lines, sections } = parseTomlSections(toml.replace(/^\uFEFF/, ''));
  const plugins = [];
  for (const { header, start, end } of sections) {
    if (header[0] !== 'plugins' || header.length !== 2) continue;
    const { name, marketplace } = splitId(header[1]);
    if ([name, marketplace].some(part => !part || /[\\/\0]/.test(part) || part === '.' || part === '..')) {
      errors.push('Codex 插件名称或市场不合法');
      continue;
    }
    const base = join(target.configDir, 'plugins', 'cache', marketplace, name);
    try {
      const current = await activeVersion(base);
      if (!current) { errors.push(`未找到插件 ${header[1]} 的本地缓存`); continue; }
      const enabled = !lines.slice(start + 1, end).some(line => /^\s*enabled\s*=\s*false\s*(?:#.*)?$/.test(line));
      const plugin = { name, marketplace, enabled, installPath: join(base, current), version: '' };
      await readContents(plugin, ctx, components);
      plugin.version ||= current === 'local' ? '' : current;
      plugins.push(plugin);
    } catch (error) { errors.push(`无法读取插件 ${header[1]}（${error.code ?? '错误'}）`); }
  }
  return plugins;
}
