import { mkdir, readdir, readlink, realpath, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { HARNESS_IDS, HARNESS_META } from './shared.mjs';

async function scanSkillsDir(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const items = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    const isSymlink = entry.isSymbolicLink();
    if (!isSymlink && !entry.isDirectory()) continue;
    let real = null;
    try { real = await realpath(path); } catch { real = null; }
    items.push({
      name: entry.name,
      path,
      isSymlink,
      linkTarget: isSymlink ? await readlink(path).catch(() => '') : '',
      real,
      broken: isSymlink && !real,
    });
  }
  return items;
}

// 行 = 4 端 Skills 目录与各端已启用插件里出现过的名称；consistent 表示各端指向同一份内容（真实路径相同）
// pluginDirs：{ 端: [{ dir, plugin }] }，插件里的 Skill 带上 plugin 名；同一端 Skills 目录里已有同名的以目录为准
export async function listSkills(harnessPaths, pluginDirs = {}) {
  const rows = new Map();
  const errors = {};
  for (const harnessId of HARNESS_IDS) {
    let items = [];
    try { items = await scanSkillsDir(harnessPaths[harnessId].skillsDir); } catch (error) {
      errors[harnessId] = error.message;
    }
    for (const { dir, plugin } of pluginDirs[harnessId] ?? []) {
      try { items.push(...(await scanSkillsDir(dir)).map(item => ({ ...item, plugin }))); } catch { /* 插件目录读不了就跳过 */ }
    }
    for (const item of items) {
      if (!rows.has(item.name)) rows.set(item.name, { name: item.name, harnesses: {} });
      rows.get(item.name).harnesses[harnessId] ??= item;
    }
  }
  const list = [...rows.values()].map(row => {
    const present = Object.values(row.harnesses).filter(item => !item.broken);
    const reals = new Set(present.map(item => item.real));
    return {
      ...row,
      source: syncSource(row),
      consistent: reals.size <= 1,
      complete: HARNESS_IDS.every(h => row.harnesses[h] && !row.harnesses[h].broken),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { rows: list, errors };
}

// 同步源：只取各端 Skills 目录里能用的条目（插件带来的不算），优先实体目录；没有则返回 ''
function syncSource(row) {
  const usable = Object.values(row.harnesses).filter(item => !item.broken && !item.plugin && item.real);
  return (usable.find(item => !item.isSymlink) ?? usable[0])?.real ?? '';
}

// 只加不删：在还没有该 Skill 的端建软链指向同步源；已有的端（含插件带来的）拒绝，失效软链只删这条死链后重建。
// 返回逐端 steps，单端失败不影响其他端
export async function syncSkill({ harnessPaths, pluginDirs, name, harnesses }) {
  if (!Array.isArray(harnesses) || !harnesses.length) throw new Error('至少选择一个要同步到的端');
  const bad = harnesses.find(h => !HARNESS_IDS.includes(h));
  if (bad) throw new Error(`不支持的 Harness：${bad}`);
  // name 只认本机扫描到的目录名（不含路径分隔符、不会是 ..），拼进目标路径前不会越出 Skills 目录
  const row = (await listSkills(harnessPaths, pluginDirs)).rows.find(item => item.name === name);
  if (!row) throw new Error(`本机没有名为「${name}」的 Skill`);
  if (!row.source) throw new Error(`「${name}」只来自插件或都是失效软链，没有可同步的源目录；需要在其他端使用请在该端安装插件`);
  const steps = [];
  for (const harness of [...new Set(harnesses)]) {
    const label = HARNESS_META[harness].label;
    const entry = row.harnesses[harness];
    const dest = join(harnessPaths[harness].skillsDir, name);
    try {
      if (entry && !entry.broken) throw new Error(`${label} 已有「${name}」${entry.plugin ? `（插件 ${entry.plugin}）` : ''}，不覆盖`);
      if (entry?.plugin) throw new Error(`${label} 的「${name}」来自插件 ${entry.plugin}，请在该端处理插件`);
      if (entry?.broken) await rm(dest, { force: true });
      await mkdir(harnessPaths[harness].skillsDir, { recursive: true });
      await symlink(row.source, dest, 'dir');
      steps.push({ harness, status: 'ok', detail: `已在 ${label} 建立软链 ${dest} → ${row.source}` });
    } catch (error) {
      steps.push({ harness, status: 'error', detail: error.message });
    }
  }
  return { steps };
}
