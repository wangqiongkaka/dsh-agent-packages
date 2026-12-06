import { glob, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, matchesGlob, normalize, relative, resolve, sep } from 'node:path';

async function readJson(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`无法读取 ${file}（${error.code}）`);
  }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch {
    // JSON 的原始报错可能带出配置内容，不回传给页面。
    throw new Error(`无法解析 ${file}：JSON 格式错误`);
  }
}

async function info(path) {
  try { return await stat(path); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw new Error(`无法读取 ${path}（${error.code}）`);
  }
}

const localPath = (source, base, home) => resolve(base, source === '~' ? home : source.replace(/^~[/\\]/, () => `${home}/`));
const text = value => typeof value === 'string' ? value.trim() : '';
const extensionFile = name => /\.(js|ts)$/.test(name) && !name.endsWith('.d.ts') && !name.startsWith('.');

function packageSource(source, configDir, home) {
  if (source.startsWith('npm:')) {
    const match = /^npm:((?:@[a-zA-Z0-9._~-]+\/)?[a-zA-Z0-9._~-]+)(?:@[^/\s]+)?$/.exec(source);
    if (!match || match[1].split('/').some(part => part === '.' || part === '..')) throw new Error('无法识别 Pi npm 资源包来源');
    // shortcut: 仅读 Pi 托管 npm 目录，接入旧版全局 npm 安装时补只读路径解析。
    return { path: join(configDir, 'npm', 'node_modules', match[1]), name: match[1], source: `npm:${match[1]}` };
  }
  if (/^(git:|https?:\/\/|ssh:\/\/)/.test(source)) {
    let raw = source.replace(/^git:(?!\/\/)/, '').trim();
    // 在 URL 规范化前拒绝越界段，避免把恶意路径当成另一个已安装包。
    if (decodeURIComponent(raw).split(/[/\\]/).includes('..')) throw new Error('Pi Git 资源包路径不合法');
    raw = raw.replace(/^git@([^:]+):/, '$1/');
    if (!raw.includes('://')) raw = `https://${raw}`;
    const url = new URL(raw);
    const repo = decodeURIComponent(url.pathname).replace(/^\/+/, '').split('@')[0].replace(/\.git\/?$/, '').replace(/\/$/, '');
    const parts = repo.split('/');
    if (!/^[a-zA-Z0-9.-]+$/.test(url.hostname) || parts.length < 2 || parts.some(part => !/^[a-zA-Z0-9._-]+$/.test(part) || part === '.' || part === '..')) {
      throw new Error('Pi Git 资源包路径不合法');
    }
    return { path: join(configDir, 'git', url.hostname, ...parts), name: parts.at(-1), source: `git:${url.hostname}/${repo}` };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) throw new Error('不支持的 Pi 资源包来源协议');
  return { path: localPath(source, configDir, home), name: '', source: localPath(source, configDir, home) };
}

async function extensionManifest(path, isDirectory) {
  let dir = isDirectory ? path : dirname(path);
  while (true) {
    const manifest = await readJson(join(dir, 'package.json'));
    if (manifest) return manifest;
    const parent = dirname(dir);
    if (parent === dir) return {};
    dir = parent;
  }
}

// 只读全局配置与已安装文件；不执行 Pi、包入口或扩展代码。
export async function readPiPlugins(harnessPaths) {
  const configDir = harnessPaths.pi?.configDir;
  if (!configDir) return { plugins: [], errors: [] };
  const home = harnessPaths.home;
  const plugins = new Map();
  const errors = [];
  const attempt = async run => { try { await run(); } catch (error) { errors.push(error.message); } };
  let settings = {};
  await attempt(async () => {
    settings = await readJson(join(configDir, 'settings.json')) ?? {};
    if (typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Pi settings.json 必须是 JSON 对象');
  });

  const add = async (path, type, fallbackName = '', source = path) => {
    const file = await info(path);
    if (!file) throw new Error(`Pi 未找到本地资源：${path}`);
    const canonical = await realpath(path);
    if (file.isFile()) type = 'extension';
    const manifest = type === 'package'
      ? await readJson(join(canonical, 'package.json')) ?? {}
      : await extensionManifest(canonical, file.isDirectory());
    let identity = canonical;
    if (type === 'extension' && file.isDirectory() && !Array.isArray(manifest.pi?.extensions)) {
      for (const name of ['index.ts', 'index.js']) {
        if ((await info(join(canonical, name)))?.isFile()) {
          identity = await realpath(join(canonical, name));
          break;
        }
      }
    }
    if (plugins.has(identity)) return;
    let name;
    if (type === 'package') {
      for (const rel of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', 'plugin.json']) {
        name = text((await readJson(join(canonical, rel)))?.name);
        if (name) break;
      }
      name ||= fallbackName || text(manifest.name) || basename(canonical);
    } else {
      const fallback = file.isDirectory() ? basename(canonical)
        : /^index\.(js|ts)$/.test(basename(canonical)) ? basename(dirname(canonical)) : basename(canonical).replace(/\.(js|ts)$/, '');
      name = text(manifest.name).split('/').at(-1) || fallback;
    }
    plugins.set(identity, { name, version: text(manifest.version), installPath: canonical, type, source: /^(npm:|git:)/.test(source) ? source : canonical });
  };

  for (const field of ['packages', 'extensions']) {
    if (settings[field] !== undefined && !Array.isArray(settings[field])) errors.push(`Pi settings.json 的 ${field} 必须是数组`);
  }
  for (const entry of Array.isArray(settings.packages) ? settings.packages : []) {
    await attempt(async () => {
      const source = text(typeof entry === 'string' ? entry : entry?.source);
      if (!source) throw new Error('Pi 资源包缺少 source');
      const parsed = packageSource(source, configDir, home);
      await add(parsed.path, 'package', parsed.name, parsed.source);
    });
  }

  const extensionsDir = join(configDir, 'extensions');
  await attempt(async () => {
    if (await info(extensionsDir)) {
      for (const entry of await readdir(extensionsDir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        await attempt(async () => {
          const path = join(extensionsDir, entry.name);
          const file = await info(path);
          if (file?.isFile() && extensionFile(entry.name)) await add(path, 'extension');
          if (file?.isDirectory()) {
            const manifest = await readJson(join(path, 'package.json'));
            if ((Array.isArray(manifest?.pi?.extensions) && manifest.pi.extensions.length) || await info(join(path, 'index.ts')) || await info(join(path, 'index.js'))) {
              await add(path, 'extension');
            }
          }
        });
      }
    }
  });
  for (const entry of Array.isArray(settings.extensions) ? settings.extensions : []) {
    await attempt(async () => {
      const source = text(entry);
      if (!source) throw new Error('Pi extensions 只能包含路径字符串');
      if (/^(builtin:|[!+-])/.test(source)) return;
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) throw new Error('Pi 本地扩展仅支持本地路径');
      const path = localPath(source, configDir, home);
      if (/[*?]/.test(path)) {
        for await (const match of glob(path)) await add(match, 'extension');
      } else {
        await add(path, 'extension');
      }
    });
  }
  return { plugins: [...plugins.values()], errors };
}

// 与插件页共用包来源解析，但不扫描或执行扩展；只返回全局 Skills 来源及其启停规则。
export async function readPiSkillSources(harnessPaths) {
  const { configDir, skillsDir } = harnessPaths.pi;
  const home = harnessPaths.home;
  const sources = [{ dir: skillsDir }];
  if (harnessPaths.agentsSkillsDir) sources.push({ dir: harnessPaths.agentsSkillsDir, plugin: '~/.agents/skills', shared: true });
  const errors = [];
  const strings = (value, label) => {
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) throw new Error(`${label} 必须是非空路径字符串数组`);
    return value;
  };
  const attempt = async run => { try { await run(); } catch (error) { errors.push(error.message); } };
  let settings = {};
  await attempt(async () => {
    settings = await readJson(join(configDir, 'settings.json')) ?? {};
    if (typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Pi settings.json 必须是 JSON 对象');
  });
  let configured = [];
  await attempt(async () => { configured = strings(settings.skills ?? [], 'Pi settings.json 的 skills'); });
  const overrides = configured.filter(path => /^[!+-]/.test(path));
  for (const source of sources) source.filters = [{ patterns: overrides, baseDir: source.shared ? dirname(source.dir) : configDir }];
  // settings 的普通路径增加来源；glob 和 !/+/- 是已发现资源的筛选规则。
  for (const path of configured.filter(path => !/^[!+-]|[*?]/.test(path))) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) { errors.push('Pi Skills 仅支持本地路径'); continue; }
    sources.push({ dir: localPath(path, configDir, home), plugin: 'Pi skills 配置', shared: true, required: true, filters: [{ patterns: configured.filter(path => /^[!+-]|[*?]/.test(path)), baseDir: configDir }] });
  }
  await attempt(async () => { if (settings.packages !== undefined && !Array.isArray(settings.packages)) throw new Error('Pi settings.json 的 packages 必须是数组'); });
  for (const entry of Array.isArray(settings.packages) ? settings.packages : []) {
    await attempt(async () => {
      const source = text(typeof entry === 'string' ? entry : entry?.source);
      if (!source) throw new Error('Pi 资源包缺少 source');
      const parsed = packageSource(source, configDir, home);
      const file = await info(parsed.path);
      if (!file) throw new Error(`Pi 未找到本地资源：${parsed.path}`);
      if (!file.isDirectory()) return;
      const manifest = await readJson(join(parsed.path, 'package.json')) ?? {};
      const pi = manifest.pi;
      const explicit = pi && ['skills', 'extensions', 'prompts', 'themes'].some(key => pi[key] !== undefined);
      const entries = strings(pi?.skills ?? (explicit && typeof entry === 'string' ? [] : ['./skills']), 'Pi 包清单的 skills');
      const patterns = entries.filter(path => /^[!+-]/.test(path));
      const filters = [{ patterns, baseDir: parsed.path }];
      if (entry?.skills !== undefined) {
        const selected = strings(entry.skills, 'Pi 资源包的 skills 筛选');
        if (!selected.length) return;
        filters.push({ patterns: selected, baseDir: parsed.path, delta: entry.autoload === false });
      } else if (entry?.autoload === false) return;
      for (const path of entries.filter(path => !/^[!+-]/.test(path))) {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) throw new Error('Pi 包的 Skills 仅支持本地路径');
        const dir = resolve(parsed.path, path);
        const rel = relative(parsed.path, dir);
        if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Pi 包的 Skills 路径越界');
        const dirs = /[*?]/.test(path) ? await Array.fromAsync(glob(dir)) : [dir];
        for (const match of dirs.sort()) {
          if (/[*?]/.test(path) && relative(parsed.path, match).split(/[\\/]/).some(part => part.startsWith('.'))) continue;
          sources.push({ dir: match, plugin: text(manifest.name) || parsed.name || basename(parsed.path), filters, required: pi?.skills !== undefined });
        }
      }
    });
  }
  return { sources, errors };
}

export function filterPiSkills(items, filters = [], home) {
  return items.filter(item => filters.every(({ patterns, baseDir, delta = false }) => {
    const file = item.filePath;
    const paths = [file, relative(baseDir, file), basename(file)];
    const exactPaths = [file, relative(baseDir, file)];
    if (basename(file) === 'SKILL.md') {
      const dir = dirname(file);
      paths.push(dir, relative(baseDir, dir), basename(dir));
      exactPaths.push(dir, relative(baseDir, dir));
    }
    const matches = (pattern, exact = false) => {
      const normalized = normalize(pattern === '~' ? home : pattern.replace(/^~[/\\]/, () => `${home}/`));
      return (exact ? exactPaths : paths).some(path => exact ? normalize(path) === normalized : matchesGlob(normalize(path), normalized));
    };
    if (delta) {
      let enabled = false;
      for (const pattern of patterns) {
        const sign = /^[!+-]/.test(pattern) ? pattern[0] : '';
        if (matches(sign ? pattern.slice(1) : pattern, sign === '+' || sign === '-')) enabled = sign !== '!' && sign !== '-';
      }
      return enabled;
    }
    const includes = patterns.filter(pattern => !/^[!+-]/.test(pattern));
    let enabled = !includes.length || includes.some(pattern => matches(pattern));
    if (patterns.some(pattern => pattern.startsWith('!') && matches(pattern.slice(1)))) enabled = false;
    if (patterns.some(pattern => pattern.startsWith('+') && matches(pattern.slice(1), true))) enabled = true;
    if (patterns.some(pattern => pattern.startsWith('-') && matches(pattern.slice(1), true))) enabled = false;
    return enabled;
  }));
}
