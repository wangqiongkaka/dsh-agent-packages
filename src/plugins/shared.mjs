import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isPlainObject } from '../shared.mjs';
import { flattenHooks } from '../hooks.mjs';

export const text = value => typeof value === 'string' ? value.trim() : '';
export const array = value => value == null ? [] : Array.isArray(value) ? value : [value];

export function splitId(id) {
  const at = id.lastIndexOf('@');
  return at > 0 ? { name: id.slice(0, at), marketplace: id.slice(at + 1) } : { name: id, marketplace: '' };
}

// 不向前端回传解析器可能附带的配置正文。
export async function readJson(file, read) {
  let raw;
  try { raw = await read(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`无法读取 ${file}（${error.code}）`);
  }
  let data;
  try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { throw new Error(`无法解析 ${file}：JSON 格式错误`); }
  if (!isPlainObject(data)) throw new Error(`${file} 必须是 JSON 对象`);
  return data;
}

// 启用配置独立于安装记录。文件不存在时沿用默认启用，解析失败时无法确认启用状态。
export async function enabledMap(ctx, file, key) {
  try {
    const settings = await readJson(file, ctx.read);
    if (!settings || !Object.hasOwn(settings, key)) return {};
    if (!isPlainObject(settings[key])) throw new Error(`${file} 的 ${key} 必须是对象`);
    return settings[key];
  } catch (error) {
    ctx.errors.push(error.message);
    ctx.skillErrors.push(error.message);
    return null;
  }
}

export async function info(path) {
  try { return await stat(path); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw new Error(`无法读取 ${path}（${error.code}）`);
  }
}

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

// 清单声明的文件只从插件内读取。检查真实路径，避免目录或文件软链绕过限制。
async function resourceFile(root, path, read, optional = false) {
  if (!text(path) || isAbsolute(path) || /^(?:[a-z]+:|[\\/])/i.test(path)) throw new Error('插件资源必须是本地相对路径');
  const file = resolve(root, path);
  if (!inside(root, file)) throw new Error('插件资源路径越界');
  if (/\.(mcpb|dxt)$/i.test(path)) throw new Error('仅支持读取本地 JSON 声明，无法解析 MCP 安装包');
  let real;
  try { real = await realpath(file); } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw new Error(`无法读取插件文件 ${file}（${error.code}）`);
  }
  if (!inside(await realpath(root), real)) throw new Error('插件资源软链越界');
  if (!(await stat(real)).isFile()) throw new Error(`插件资源不是文件 ${file}`);
  const data = await readJson(file, read);
  return data && { data, file };
}

export const portable = data => typeof data.$schema === 'string' && /^https:\/\/agent-plugins\.org\/schemas\//.test(data.$schema);

// 各端指定自己的清单优先级和默认文件，这里只负责展开已经选定的来源。
// 默认文件不存在时忽略，显式声明缺失或损坏时只影响该来源。
export async function readContents(plugin, ctx, select) {
  const { read, skillsOnly, errors, skillErrors } = ctx;
  const root = plugin.installPath;
  if (!root || (skillsOnly && !plugin.enabled)) return;
  const report = (error, skill = false) => {
    const message = `插件 ${plugin.name}：${error.message}`;
    errors.push(message);
    if (skill && plugin.enabled) skillErrors.push(message);
  };
  const manifest = async paths => {
    for (const path of paths) {
      try {
        const doc = await resourceFile(root, path, read, true);
        if (doc) return doc;
      } catch (error) {
        // 已存在但损坏的专用清单不回退到其他端的清单，独立来源仍可读。
        report(error, true);
        break;
      }
    }
    return { data: {} };
  };
  const config = await select(manifest);
  plugin.version ||= text(config.version);
  const sources = new Map();
  for (const path of ['./skills', ...array(config.skills)]) {
    if (!text(path)) { report(new Error('skills 必须是路径或路径数组'), true); continue; }
    const dir = resolve(root, path);
    if (!inside(root, dir)) { report(new Error('Skills 路径越界'), true); continue; }
    sources.set(dir, { dir, boundary: root });
  }
  if (config.rootSkill && config.skills === undefined) {
    try {
      const dir = await info(join(root, 'skills'));
      if (!dir?.isDirectory()) sources.set(root, { dir: root, rootOnly: true, boundary: root });
    } catch (error) { report(error, true); }
  }
  plugin.skillSources = [...sources.values()];
  if (skillsOnly) return;

  const readSources = async (defaults, declared, consume) => {
    const files = new Set();
    const inputs = [...defaults, ...array(declared)];
    for (const [index, source] of inputs.entries()) {
      try {
        if (isPlainObject(source)) { consume(source, config.file); continue; }
        const doc = await resourceFile(root, source, read, index < defaults.length);
        if (!doc || files.has(doc.file)) continue;
        files.add(doc.file);
        consume(doc.data, doc.file);
      } catch (error) { report(error); }
    }
  };
  plugin.hooks = [];
  await readSources(config.hooks == null ? config.defaultHooks ?? ['hooks/hooks.json'] : [], config.hooks, (data, file) => {
    plugin.hooks.push(...flattenHooks(isPlainObject(data.hooks) ? data.hooks : data, { source: `插件 ${plugin.name}`, file }));
  });
  const names = new Set();
  await readSources(config.defaultMcp ?? [], config.mcpServers, data => {
    const servers = Object.hasOwn(data, 'mcpServers') ? data.mcpServers : data;
    if (!isPlainObject(servers)) throw new Error('mcpServers 必须是对象');
    for (const [key, value] of Object.entries(servers)) {
      if (key !== '$schema' && key.trim() && isPlainObject(value)) names.add(key);
    }
  });
  plugin.mcpServers = [...names].sort();
}
