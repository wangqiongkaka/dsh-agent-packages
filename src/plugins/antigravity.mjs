import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { enabledMap, portable, readContents } from './shared.mjs';

async function components(manifest) {
  const { data, file } = await manifest(['.antigravity-plugin/plugin.json', 'plugin.json']);
  return { file, version: data.version, hooks: data.hooks, defaultHooks: ['hooks.json', 'hooks/hooks.json'],
    defaultMcp: [portable(data) ? 'mcp.json' : 'mcp_config.json'] };
}

export async function readAntigravityPlugins(ctx) {
  const { pluginsDir } = ctx.target;
  const settings = await enabledMap(ctx, join(dirname(pluginsDir), 'config.json'), 'plugins');
  const entries = await readdir(pluginsDir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const plugins = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const plugin = { name: entry.name, marketplace: '', version: '', installPath: join(pluginsDir, entry.name),
      enabled: settings && settings[entry.name]?.enabled !== false };
    await readContents(plugin, ctx, components);
    plugins.push(plugin);
  }
  return plugins;
}
