import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { parseDocument } from 'yaml';

const safeName = name => typeof name === 'string' && name && !/[\\/\0]/.test(name) && name !== '.' && name !== '..';

export async function scanSkillsDir({ dir, rootOnly = false, skipSystem = false, boundary, required = false, maxDepth = Infinity }, kind, errors, read = readFile) {
  const items = [];
  const seen = new Set();
  const add = async (path, filePath, real, isSymlink, inherited, isFile = false, broken = false) => {
    let name = basename(path);
    if (!broken) {
      const content = await read(filePath, 'utf8');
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
        if (boundary) {
          const rel = relative(await realpath(boundary), await realpath(skillFile));
          if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`插件 Skills 路径越界：${skillFile}`);
        }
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
