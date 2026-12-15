import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { applyEdits, modify, parse } from 'jsonc-parser';
import { isPlainObject } from './shared.mjs';
import { writeFileAtomic } from './store.mjs';

export async function readOpenCodeConfig(file, read = readFile) {
  let text;
  try { text = await read(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return { file, text: '{}\n', data: {}, exists: false };
    throw new Error(`无法读取 ${file}（${error.code}）`);
  }
  const errors = [];
  const data = parse(text.replace(/^\uFEFF/, ' '), errors, { allowTrailingComma: true });
  if (errors.length || !isPlainObject(data)) throw new Error(`无法解析 ${file}：JSONC 格式错误`);
  return { file, text, data, exists: true };
}

export async function openCodeConfigs(target, read) {
  return Promise.all(target.mcpReadFiles.map(file => readOpenCodeConfig(file, read)));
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

export async function readOpenCodeMcp(target, read) {
  return Object.fromEntries((await openCodeConfigs(target, read)).flatMap(doc => Object.entries(servers(doc))));
}

export async function writeOpenCodeMcp(target, key, config) {
  const docs = await openCodeConfigs(target);
  const hits = docs.filter(doc => Object.hasOwn(servers(doc), key));
  const selected = config === undefined ? hits : [hits.at(-1) ?? docs.find(doc => doc.exists && doc.file === target.mcpFile) ?? docs.filter(doc => doc.exists).at(-1) ?? docs.at(-1)];
  const changes = selected.map(doc => ({ doc, text: applyEdits(doc.text, modify(doc.text, [...serversPath(doc.data), key], config, { formattingOptions: { insertSpaces: true, tabSize: 2 } })) }));
  for (const { doc, text } of changes) if (text !== doc.text) await writeFileAtomic(doc.file, text);
  return { action: config === undefined ? 'remove' : hits.length ? 'update' : 'add', filePath: selected.map(doc => doc.file).join('、') };
}

export async function openCodeSkillSources(paths, read) {
  const target = paths.opencode;
  const sources = [{ dir: target.skillsDir, maxDepth: 6 }];
  const errors = [];
  if (!target.disableClaudeSkills) sources.push({ dir: join(paths.home, '.claude', 'skills'), plugin: '~/.claude/skills', shared: true, maxDepth: 6 });
  sources.push({ dir: paths.agentsSkillsDir, plugin: '~/.agents/skills', shared: true, maxDepth: 6 });
  for (const file of target.mcpReadFiles) {
    try {
      const { data } = await readOpenCodeConfig(file, read);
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
