import { isAbsolute, join } from 'node:path';
import { isPlainObject } from '../shared.mjs';
import { array, enabledMap, readContents, readJson, splitId, text } from './shared.mjs';

async function components(manifest) {
  const { data, file } = await manifest(['.claude-plugin/plugin.json']);
  return { file, version: data.version, rootSkill: true, skills: data.skills, hooks: data.hooks,
    defaultMcp: ['.mcp.json'], mcpServers: data.mcpServers };
}

export async function readClaudePlugins(ctx) {
  const { target, read, errors } = ctx;
  const installed = await readJson(join(target.pluginsDir, 'installed_plugins.json'), read);
  const records = installed?.plugins ?? {};
  if (!isPlainObject(records)) throw new Error('installed_plugins.json 的 plugins 必须是对象');
  const enabled = await enabledMap(ctx, join(target.configDir, 'settings.json'), 'enabledPlugins');
  const plugins = [];
  for (const [id, entries] of Object.entries(records)) {
    const candidates = array(entries).filter(isPlainObject);
    const entry = candidates.find(e => e.scope === 'user') ?? candidates.find(e => e.scope === 'managed' || !e.scope);
    if (!entry) continue;
    const installPath = text(entry.installPath);
    if (installPath && !isAbsolute(installPath)) { errors.push(`插件 ${id} 的安装目录必须是绝对路径`); continue; }
    const plugin = { ...splitId(id), installPath, enabled: enabled && enabled[id] !== false,
      version: entry.version === 'unknown' ? '' : text(entry.version) };
    await readContents(plugin, ctx, components);
    plugin.version ||= text(entry.gitCommitSha).slice(0, 7);
    plugins.push(plugin);
  }
  return plugins;
}
