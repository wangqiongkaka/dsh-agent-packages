import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { parseDocument } from 'yaml';
import { harnessPath, harnessIds, harnessKind, harnessMeta, skillOriginLabel } from './shared.mjs';
import { filterPiSkills, readPiSkillSources } from './pi-plugins.mjs';
import { dshSkillSources } from './dsh-skills.mjs';
import { openCodeSkillSources } from './opencode.mjs';

const safeName = name => typeof name === 'string' && name && !/[\\/\0]/.test(name) && name !== '.' && name !== '..';

async function scanSkillsDir({ dir, rootOnly = false, skipSystem = false, boundary, required = false, maxDepth = Infinity }, kind, errors) {
  const items = [];
  const seen = new Set();
  const add = async (path, filePath, real, isSymlink, inherited, isFile = false, broken = false) => {
    let name = basename(path);
    if (!broken) {
      const content = await readFile(filePath, 'utf8');
      const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|[ \t]*$)/.exec(content);
      if (!match && /^\uFEFF?---[ \t]*\r?\n/.test(content)) throw new Error(`Skill ${filePath} 的 frontmatter 格式错误`);
      let metadata = {};
      if (match) {
        try {
          const doc = parseDocument(match[1], { prettyErrors: false, logLevel: 'silent' });
          if (doc.errors.length) throw new Error();
          metadata = doc.toJS({ maxAliasCount: 50 }) ?? {};
        } catch { throw new Error(`Skill ${filePath} 的 frontmatter 格式错误`); }
      }
      if (isFile && kind !== 'opencode' && (typeof metadata.description !== 'string' || !metadata.description.trim())) return;
      if (typeof metadata.name === 'string' && metadata.name.trim()) name = metadata.name.trim();
    }
    if (!safeName(name)) throw new Error(`Skill ${filePath} 的名称不合法`);
    items.push({ name, path, filePath, real, isSymlink, isFile, broken,
      linkTarget: isSymlink ? await readlink(path).catch(() => '') : '',
      ...(inherited ? { plugin: inherited, shared: true } : {}),
    });
  };
  const visit = async (path, root = false, inherited = '', allowFile = root, depth = 0) => {
    try {
      let file;
      try { file = await lstat(path); } catch (error) { if (error.code === 'ENOENT' && root && !required) return; throw error; }
      const isSymlink = file.isSymbolicLink();
      let real;
      try { real = await realpath(path); } catch (error) {
        if (isSymlink && !root && ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) {
          await add(path, join(path, 'SKILL.md'), null, true, inherited, false, true);
          return;
        }
        throw error;
      }
      if (boundary) {
        const rel = relative(await realpath(boundary), real);
        if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`插件 Skills 路径越界：${path}`);
      }
      if (isSymlink) file = await stat(path);
      if (file.isFile()) {
        if (['pi', 'dsh', 'opencode'].includes(kind) && allowFile && path.endsWith('.md')) {
          if (kind === 'pi' && basename(path) === 'SKILL.md') await add(dirname(path), path, await realpath(dirname(path)), false, inherited || dirname(path));
          else await add(path, path, real, isSymlink, inherited, true);
        }
        return;
      }
      if (!file.isDirectory() || seen.has(real)) return;
      seen.add(real);
      const skillFile = join(path, 'SKILL.md');
      const declared = await stat(skillFile).catch(error => { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null; throw error; });
      if (declared?.isFile() && !(kind === 'dsh' && root)) {
        await add(path, skillFile, real, isSymlink, inherited || (root ? path : ''));
        return;
      }
      if (rootOnly || (kind === 'dsh' && !root) || depth >= maxDepth) return;
      // 目录软链可以是资源集合；其子项只读，不能穿过祖先软链删除包内文件。
      const origin = inherited || (isSymlink ? path : '');
      for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        if ((entry.name.startsWith('.') && kind !== 'dsh') || entry.name === 'node_modules' || (skipSystem && root && entry.name === '.system')) continue;
        if (entry.isDirectory() || entry.isSymbolicLink() || (['pi', 'dsh', 'opencode'].includes(kind) && root && entry.isFile() && entry.name.endsWith('.md'))) {
          await visit(join(path, entry.name), false, origin, root, depth + 1);
        }
      }
    } catch (error) { errors.push(error.message); }
  };
  await visit(dir, true);
  return items;
}

// 同一端普通目录优先于只读来源；坏链不会遮住后续来源里真正存在的同名 Skill。
export async function listSkills(harnessPaths, pluginDirs = {}) {
  const rows = new Map();
  const errors = { ...pluginDirs.errors };
  for (const harnessId of harnessIds(harnessPaths)) {
    const harness = harnessPath(harnessPaths, harnessId);
    const kind = harnessKind(harnessPaths, harnessId);
    let sources = [{ dir: harness.skillsDir }];
    const messages = errors[harnessId] ? [errors[harnessId]] : [];
    if (kind === 'opencode') {
      const opencode = await openCodeSkillSources(harnessPaths);
      sources = opencode.sources;
      messages.push(...opencode.errors);
    } else if (kind === 'pi') {
      const pi = await readPiSkillSources(harnessPaths);
      sources = pi.sources;
      messages.push(...pi.errors);
    } else if (kind === 'codex') {
      for (const dir of [join(harness.home || harnessPaths.home, '.agents', 'skills'), harness.adminSkillsDir, join(harness.skillsDir, '.system')].filter(Boolean)) {
        sources.push({ dir, plugin: dir, shared: true });
      }
    } else if (kind === 'dsh') {
      sources = dshSkillSources(harnessPaths);
    } else if (kind === 'antigravity' && harness.legacySkillsDir) {
      sources.push({ dir: harness.legacySkillsDir, plugin: harness.legacySkillsDir, shared: true });
    }
    sources.push(...(pluginDirs[harnessId] ?? []));
    for (const source of sources) {
      let items = await scanSkillsDir(source, kind, messages);
      if (kind === 'pi') items = filterPiSkills(items, source.filters, harnessPaths.home);
      for (const item of items) {
        if (source.plugin) Object.assign(item, { plugin: source.plugin, shared: Boolean(source.shared) });
        if (!rows.has(item.name)) rows.set(item.name, { name: item.name, harnesses: {} });
        const row = rows.get(item.name);
        if (!row.harnesses[harnessId] || source.override || (row.harnesses[harnessId].broken && !item.broken)) row.harnesses[harnessId] = item;
      }
    }
    if (messages.length) errors[harnessId] = [...new Set(messages)].join('；');
  }
  const list = [...rows.values()].map(row => {
    const present = Object.values(row.harnesses).filter(item => !item.broken);
    const reals = new Set(present.map(item => item.real));
    return {
      ...row,
      source: syncSource(row),
      consistent: reals.size <= 1,
      complete: harnessIds(harnessPaths).every(h => row.harnesses[h] && !row.harnesses[h].broken),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { rows: list, errors };
}

// 同步源：只取各端 Skills 目录里能用的条目（插件带来的不算），优先实体目录；没有则返回 ''
function syncSource(row) {
  const usable = Object.values(row.harnesses).filter(item => !item.broken && !item.plugin && !item.isFile && item.real);
  return (usable.find(item => !item.isSymlink) ?? usable[0])?.real ?? '';
}

async function checkManagedPath(root, path) {
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Skill 路径不在可管理目录内');
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const file = await lstat(parent).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (file?.isSymbolicLink()) throw new Error(`${parent} 是软链目录，请直接在来源目录管理`);
    if (parent === root) break;
  }
}

// 只加不删：在还没有该 Skill 的端建软链指向同步源；已有的端（含插件带来的）拒绝，失效软链只删这条死链后重建。
// 返回逐端 steps，单端失败不影响其他端
export async function syncSkill({ harnessPaths, pluginDirs, name, harnesses }) {
  if (!Array.isArray(harnesses) || !harnesses.length) throw new Error('至少选择一个要同步到的端');
  const bad = harnesses.find(h => !harnessIds(harnessPaths).includes(h));
  if (bad) throw new Error(`不支持的 Harness：${bad}`);
  // 扫描已校验名称不能越界；名称和真实目录名可以不同，实际条目路径另存。
  const row = (await listSkills(harnessPaths, pluginDirs)).rows.find(item => item.name === name);
  if (!row) throw new Error(`本机没有名为「${name}」的 Skill`);
  if (!row.source) throw new Error(`「${name}」只来自插件、共享目录、平铺文件或失效软链，没有可同步的源目录；请在来源目录或对应端管理`);
  const steps = [];
  for (const harness of [...new Set(harnesses)]) {
    const label = harnessMeta(harnessPaths, harness).label;
    const entry = row.harnesses[harness];
    const dest = entry?.broken ? entry.path : join(harnessPath(harnessPaths, harness).skillsDir, name);
    try {
      if (entry && !entry.broken) throw new Error(`${label} 已有「${name}」${entry.plugin ? `（${skillOriginLabel(entry)}）` : ''}，不覆盖`);
      if (entry?.plugin) throw new Error(`${label} 的「${name}」来自${skillOriginLabel(entry)}，请在该处管理`);
      if (harnessKind(harnessPaths, harness) === 'dsh' && !dshSkillSources(harnessPaths).some(source => !source.plugin)) throw new Error('DSH 默认 Skills 目录未启用，请在来源目录管理');
      await checkManagedPath(harnessPath(harnessPaths, harness).skillsDir, dest);
      if (entry?.broken) {
        const current = await realpath(dest).catch(error => { if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null; throw error; });
        if (current || !(await lstat(dest)).isSymbolicLink() || await readlink(dest) !== entry.linkTarget) throw new Error(`${dest} 已变更，请刷新后重试`);
        await unlink(dest);
      }
      await mkdir(dirname(dest), { recursive: true });
      await symlink(row.source, dest, 'dir');
      steps.push({ harness, status: 'ok', detail: `已在 ${label} 建立软链 ${dest} → ${row.source}` });
    } catch (error) {
      steps.push({ harness, status: 'error', detail: error.message });
    }
  }
  return { steps };
}

async function pathExists(p) {
  try { await lstat(p); return true; } catch { return false; }
}

async function moveToTrash(path, trashDir, harnessId, name) {
  if (!trashDir) throw new Error('未配置回收目录');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let target = join(trashDir, stamp, harnessId, name);
  for (let n = 2; await pathExists(target); n++) target = join(trashDir, stamp, harnessId, `${name}-${n}`);
  await mkdir(dirname(target), { recursive: true });
  try {
    await rename(path, target);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    try {
      await cp(path, target, { recursive: true, verbatimSymlinks: true });
      await rm(path, { recursive: true, force: true });
    } catch (copyError) {
      await rm(target, { recursive: true, force: true }).catch(() => {});
      throw copyError;
    }
  }
  return target;
}

// 移除某端的一个 Skill：软链与失效软链直接删除（不动源目录）；实体目录若被其他端软链指向则拒绝，无依赖则移入回收目录
export async function removeSkill({ harnessPaths, pluginDirs = {}, name, harness, trashDir }) {
  if (!harnessIds(harnessPaths).includes(harness)) throw new Error(`不支持的 Harness：${harness}`);
  if (typeof name !== 'string' || !name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw new Error(`Skill 名称不合法：${name}`);
  }
  const label = harnessMeta(harnessPaths, harness).label;
  const { rows } = await listSkills(harnessPaths, pluginDirs);
  const row = rows.find(item => item.name === name);
  const entry = row?.harnesses[harness];
  if (!entry) return { detail: `${label} 没有「${name}」，无需操作` };
  if (entry.plugin) throw new Error(`${label} 的「${name}」来自${skillOriginLabel(entry)}，请在该处管理`);

  const dest = entry.path;
  await checkManagedPath(harnessPath(harnessPaths, harness).skillsDir, dest);
  let stat;
  try { stat = await lstat(dest); } catch (error) {
    if (error?.code === 'ENOENT') return { detail: `${label} 没有「${name}」，无需操作` };
    throw error;
  }
  if (stat.isSymbolicLink()) {
    if (!entry.isSymlink || await readlink(dest) !== entry.linkTarget) throw new Error(`${dest} 已变更，请刷新后重试`);
    await unlink(dest);
    return { detail: entry.broken ? `已删除 ${label} 的失效软链 ${dest}` : `已删除 ${label} 的软链 ${dest}` };
  }
  if (!stat.isDirectory() && !(entry.isFile && stat.isFile())) throw new Error(`${dest} 不是 Skill 目录、文件或软链，未删除`);

  const self = await realpath(dest);
  if (self !== entry.real) throw new Error(`${dest} 已变更，请刷新后重试`);
  const dependents = harnessIds(harnessPaths).filter(h => h !== harness && rows.some(item => item.harnesses[h]?.real === self && item.harnesses[h].path !== dest));
  if (dependents.length) {
    throw new Error(`${dependents.map(h => harnessMeta(harnessPaths, h).label).join('、')} 的软链指向这个目录，请先移除这些端再删除 ${label}`);
  }
  const moved = await moveToTrash(dest, trashDir, harness, name);
  return { detail: `已把 ${label} 的「${name}」移入回收目录 ${moved}` };
}
