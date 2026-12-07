import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { applyEdits, modify, parse } from 'jsonc-parser';
import { isPlainObject } from './shared.mjs';
import { writeFileAtomic } from './store.mjs';

async function info(path) {
  try { return await stat(path); } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
    throw new Error(`无法读取 ${path}（${error.code}）`);
  }
}

export async function readOpenCodeConfig(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return { file, text: '{}\n', data: {}, exists: false };
    throw new Error(`无法读取 ${file}（${error.code}）`);
  }
  const errors = [];
  const data = parse(text.replace(/^\uFEFF/, ' '), errors, { allowTrailingComma: true });
  if (errors.length || !isPlainObject(data)) throw new Error(`无法解析 ${file}：JSONC 格式错误`);
  return { file, text, data, exists: true };
}

export async function openCodeConfigs(target) {
  return Promise.all(target.mcpReadFiles.map(readOpenCodeConfig));
}

function serversPath(data) {
  if (data.mcp !== undefined && !isPlainObject(data.mcp)) throw new Error('OpenCode mcp 必须是对象');
  if (data.mcp && Object.hasOwn(data.mcp, 'servers') && !['local', 'remote'].includes(data.mcp.servers?.type)) {
    if (!isPlainObject(data.mcp.servers)) throw new Error('OpenCode mcp.servers 必须是对象');
    return ['mcp', 'servers'];
  }
  // 旧版直接以服务器名为键；空配置默认写 V2，不凭安装目录推断运行版本。
  return data.mcp && Object.values(data.mcp).some(value => isPlainObject(value) && ['local', 'remote'].includes(value.type))
    ? ['mcp'] : ['mcp', 'servers'];
}
function servers(doc) {
  const result = serversPath(doc.data).length === 2 ? doc.data.mcp?.servers ?? {} : doc.data.mcp;
  if (Object.values(result).some(value => !isPlainObject(value))) throw new Error('OpenCode MCP 条目必须是对象');
  return result;
}

export async function readOpenCodeMcp(target) {
  return Object.fromEntries((await openCodeConfigs(target)).flatMap(doc => Object.entries(servers(doc))));
}

export async function writeOpenCodeMcp(target, key, config) {
  const docs = await openCodeConfigs(target);
  const hits = docs.filter(doc => Object.hasOwn(servers(doc), key));
  const selected = config === undefined ? hits : [hits.at(-1) ?? docs.find(doc => doc.exists && doc.file === target.mcpFile) ?? docs.filter(doc => doc.exists).at(-1) ?? docs.at(-1)];
  const changes = selected.map(doc => ({ doc, text: applyEdits(doc.text, modify(doc.text, [...serversPath(doc.data), key], config, { formattingOptions: { insertSpaces: true, tabSize: 2 } })) }));
  for (const { doc, text } of changes) if (text !== doc.text) await writeFileAtomic(doc.file, text);
  return { action: config === undefined ? 'remove' : hits.length ? 'update' : 'add', filePath: selected.map(doc => doc.file).join('、') };
}

export async function openCodeSkillSources(paths) {
  const target = paths.opencode;
  const sources = [{ dir: target.skillsDir, maxDepth: 6 }];
  const errors = [];
  if (!target.disableClaudeSkills) sources.push({ dir: join(paths.home, '.claude', 'skills'), plugin: '~/.claude/skills', shared: true, maxDepth: 6 });
  sources.push({ dir: paths.agentsSkillsDir, plugin: '~/.agents/skills', shared: true, maxDepth: 6 });
  for (const file of target.mcpReadFiles) {
    try {
      const { data } = await readOpenCodeConfig(file);
      const extra = Array.isArray(data.skills) ? data.skills : data.skills?.paths ?? [];
      if (!Array.isArray(extra) || extra.some(value => typeof value !== 'string')) throw new Error('OpenCode skills 必须是路径数组');
      for (const value of extra) {
        // 相对路径依赖运行时工作目录，不将它猜成配置文件目录。
        if (!isAbsolute(value) && !value.startsWith('~/')) continue;
        const dir = value.startsWith('~/') ? join(paths.home, value.slice(2)) : value;
        sources.push({ dir, plugin: dir, shared: true, required: true, maxDepth: 6, override: true });
      }
    } catch (error) { errors.push(error.message); }
  }
  return { sources, errors };
}

const npmName = source => /^((?:@[a-zA-Z0-9._~-]+\/)?[a-zA-Z0-9._~-]+)(?:@([^/\s]+))?$/.exec(source);
const sanitize = text => text.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');

async function packageDirectory(source, target) {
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
    const manifest = await readOpenCodeConfig(join(active, 'package.json'));
    name = Object.keys(manifest.data.dependencies ?? {})[0];
    if (!name || !npmName(name) || name.split('/').some(part => part === '..' || part === '.')) return null;
  }
  for (const dir of [join(active, 'node_modules', name), join(target.configDir, 'node_modules', name), join(target.cacheDir, 'node_modules', name)]) {
    if (await info(join(dir, 'package.json'))) return dir;
  }
  return null;
}

export async function readOpenCodePlugins(paths) {
  const target = paths.opencode;
  const plugins = new Map();
  const errors = [];
  if (!target) return { plugins: [], errors };
  const add = async (path, source, type) => {
    const file = await info(path);
    if (!file) throw new Error('OpenCode 插件未找到本地安装文件');
    const installPath = await realpath(path);
    const manifest = await readOpenCodeConfig(join(file.isDirectory() ? path : dirname(path), 'package.json'));
    if (file.isDirectory() && !manifest.exists && !(await readdir(path)).some(name => /^(?:index|server|gui-experimental)\.(?:[cm]?js|ts)$/.test(name))) return;
    type = file.isDirectory() ? 'package' : 'extension';
    const name = typeof manifest.data.name === 'string' ? manifest.data.name : file.isDirectory() ? basename(path) : basename(path).replace(/\.(?:js|ts)$/, '');
    plugins.set(installPath, { name, version: typeof manifest.data.version === 'string' ? manifest.data.version : '', installPath, source: source === path ? installPath : source, type });
  };
  for (const dir of [join(target.configDir, 'plugin'), join(target.configDir, 'plugins')]) {
    try {
      const entries = await readdir(dir, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name.endsWith('.d.ts') || (!entry.isDirectory() && !entry.isSymbolicLink() && !/\.(js|ts)$/.test(entry.name))) continue;
        try { await add(join(dir, entry.name), join(dir, entry.name), entry.isDirectory() ? 'package' : 'extension'); } catch (error) { errors.push(error.message); }
      }
    } catch (error) { errors.push(`无法读取 OpenCode 插件目录（${error.code ?? '错误'}）`); }
  }
  for (const file of target.mcpReadFiles) {
    try {
      const { data } = await readOpenCodeConfig(file);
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
          const dir = local ?? await packageDirectory(source, target);
          if (!dir) throw new Error('OpenCode 插件未找到本地安装文件');
          // 远端凭据与 query 不进入页面；已安装资源仍以本机路径定位。
          await add(dir, local ? dir : npmName(source)?.[1] ?? 'Git 资源包', local && (await info(dir))?.isFile() ? 'extension' : 'package');
        } catch (error) { errors.push(error.message); }
      }
    } catch (error) { errors.push(error.message); }
  }
  return { plugins: [...plugins.values()], errors };
}
