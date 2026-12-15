import { readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { info } from './shared.mjs';
import { readOpenCodeConfig } from '../opencode.mjs';

const npmName = source => /^((?:@[a-zA-Z0-9._~-]+\/)?[a-zA-Z0-9._~-]+)(?:@([^/\s]+))?$/.exec(source);
const sanitize = text => text.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');

async function packageDirectory(source, target, read) {
  const match = npmName(source);
  let root;
  if (match && !match[1].split('/').some(part => part === '.' || part === '..')) {
    root = join(target.cacheDir, 'npm', sanitize(`${match[1]}@${match[2] || 'latest'}`));
  } else if (/^(?:git\+|git:|github:|gitlab:|bitbucket:|https?:|ssh:|git@)/.test(source)) {
    const suffix = createHash('sha256').update(source).digest('hex').slice(0, 12);
    const names = await readdir(join(target.cacheDir, 'npm')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const name = names.find(name => name.startsWith('git-') && name.endsWith(`-${suffix}`));
    if (!name) return null;
    root = join(target.cacheDir, 'npm', name);
  } else return null;
  const entries = await readdir(root).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const generation = entries.filter(name => /^\d+$/.test(name) && !entries.includes(`${name}.rejected`)).sort((a, b) => Number(a) - Number(b)).at(-1);
  const active = generation ? join(root, generation) : root;
  let name = match?.[1];
  if (!name) {
    const manifest = await readOpenCodeConfig(join(active, 'package.json'), read);
    name = Object.keys(manifest.data.dependencies ?? {})[0];
    if (!name || !npmName(name) || name.split('/').some(part => part === '..' || part === '.')) return null;
  }
  for (const dir of [join(active, 'node_modules', name), join(target.configDir, 'node_modules', name), join(target.cacheDir, 'node_modules', name)]) {
    if (await info(join(dir, 'package.json'))) return dir;
  }
  return null;
}

export async function readOpenCodePlugins({ target, paths, errors, read, skillsOnly }) {
  if (skillsOnly) return [];
  const plugins = new Map();
  const add = async (path, source) => {
    const file = await info(path);
    if (!file) throw new Error('OpenCode 插件未找到本地安装文件');
    const installPath = await realpath(path);
    const manifest = await readOpenCodeConfig(join(file.isDirectory() ? path : dirname(path), 'package.json'), read);
    if (file.isDirectory() && !manifest.exists && !(await readdir(path)).some(name => /^(?:index|server|gui-experimental)\.(?:[cm]?js|ts)$/.test(name))) return;
    const type = file.isDirectory() ? 'package' : 'extension';
    const name = typeof manifest.data.name === 'string' ? manifest.data.name : file.isDirectory() ? basename(path) : basename(path).replace(/\.(?:js|ts)$/, '');
    plugins.set(installPath, { name, version: typeof manifest.data.version === 'string' ? manifest.data.version : '', installPath, source: source === path ? installPath : source, type });
  };
  for (const dir of [join(target.configDir, 'plugin'), join(target.configDir, 'plugins')]) {
    try {
      const entries = await readdir(dir, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name.endsWith('.d.ts') || (!entry.isDirectory() && !entry.isSymbolicLink() && !/\.(js|ts)$/.test(entry.name))) continue;
        try { await add(join(dir, entry.name), join(dir, entry.name)); } catch (error) { errors.push(error.message); }
      }
    } catch (error) { errors.push(`无法读取 OpenCode 插件目录（${error.code ?? '错误'}）`); }
  }
  for (const file of target.mcpReadFiles) {
    try {
      const { data } = await readOpenCodeConfig(file, read);
      const entries = data.plugins ?? data.plugin ?? [];
      if (!Array.isArray(entries)) throw new Error('OpenCode plugins 必须是数组');
      for (const entry of entries) {
        try {
          const source = typeof entry === 'string' ? entry : entry?.package;
          if (typeof source !== 'string' || !source.trim()) throw new Error('OpenCode 插件来源格式错误');
          if (source.startsWith('-')) {
            const pattern = source.slice(1);
            for (const [id, plugin] of plugins) if (pattern === '*' || plugin.name === pattern || (pattern.endsWith('.*') && plugin.name.startsWith(pattern.slice(0, -1)))) plugins.delete(id);
            continue;
          }
          if (source === '*' || source.endsWith('.*')) continue;
          const local = source.startsWith('file://') ? fileURLToPath(source) : /^(?:\.{1,2}\/|\/|~\/)/.test(source) ? resolve(dirname(file), source.replace(/^~\//, `${paths.home}/`)) : null;
          const dir = local ?? await packageDirectory(source, target, read);
          if (!dir) throw new Error('OpenCode 插件未找到本地安装文件');
          // 远端凭据与 query 不进入页面；已安装资源仍以本机路径定位。
          await add(dir, local ? dir : npmName(source)?.[1] ?? 'Git 资源包');
        } catch (error) { errors.push(error.message); }
      }
    } catch (error) { errors.push(error.message); }
  }
  return [...plugins.values()];
}
