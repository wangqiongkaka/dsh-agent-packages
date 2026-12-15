import { readFile } from 'node:fs/promises';
import { isPlainObject, writeFileAtomic } from './store.mjs';
import { parseCodexMcpToml, parseTomlSections, serializeCodexMcpSection } from './mcp-render.mjs';

export { interpolateTemplate, parseTomlSections, renderMcpConfigForHarness, serializeCodexMcpSection } from './mcp-render.mjs';

// ── JSON MCP 局部编辑器（Claude Code ~/.claude.json & Antigravity ~/.gemini/config/mcp_config.json）──

export async function readJsonConfig(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) throw new Error('根节点必须是 JSON 对象');
    return { exists: true, data: parsed };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, data: {} };
    throw new Error(`解析 JSON 配置失败（${filePath}）：${error.message}`);
  }
}

export async function readJsonMcpServers(filePath) {
  const { exists, data } = await readJsonConfig(filePath);
  if (!exists || !isPlainObject(data.mcpServers)) return {};
  return data.mcpServers;
}

export async function upsertJsonMcpServer(filePath, serverKey, serverConfig, options = {}) {
  const { data } = await readJsonConfig(filePath);
  const currentServers = isPlainObject(data.mcpServers) ? data.mcpServers : {};
  const previous = currentServers[serverKey];
  const changed = JSON.stringify(previous) !== JSON.stringify(serverConfig);
  const next = {
    ...data,
    mcpServers: {
      ...currentServers,
      [serverKey]: serverConfig,
    },
  };
  if (!options.dryRun && changed) {
    await writeFileAtomic(filePath, JSON.stringify(next, null, 2) + '\n');
  }
  return {
    filePath,
    serverKey,
    action: previous === undefined ? 'add' : changed ? 'update' : 'unchanged',
    changed,
    config: serverConfig,
  };
}

export async function removeJsonMcpServer(filePath, serverKey, options = {}) {
  const { exists, data } = await readJsonConfig(filePath);
  if (!exists || !isPlainObject(data.mcpServers) || !(serverKey in data.mcpServers)) {
    return { filePath, serverKey, action: 'unchanged', changed: false };
  }
  const nextServers = { ...data.mcpServers };
  delete nextServers[serverKey];
  const next = { ...data, mcpServers: nextServers };
  if (!options.dryRun) {
    await writeFileAtomic(filePath, JSON.stringify(next, null, 2) + '\n');
  }
  return { filePath, serverKey, action: 'remove', changed: true };
}

// ── TOML 保留格式局部编辑器（Codex ~/.codex/config.toml）────────────────────────────────────────────

export async function readCodexMcpServers(filePath, read = readFile) {
  let content;
  try {
    content = await read(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw new Error(`读取 Codex 配置失败（${filePath}）：${error.message}`);
  }
  return parseCodexMcpToml(content);
}

export async function upsertCodexMcpServer(filePath, serverKey, serverConfig, options = {}) {
  let content = '';
  let exists = true;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') exists = false;
    else throw new Error(`读取 Codex 配置失败（${filePath}）：${error.message}`);
  }
  const rendered = serializeCodexMcpSection(serverKey, serverConfig);
  const { lines, sections } = parseTomlSections(content);
  const matching = sections.filter(s => s.header[0] === 'mcp_servers' && s.header[1] === serverKey);

  let nextContent;
  let action;
  if (matching.length) {
    const existingText = matching.map(s => lines.slice(s.start, s.end).join('\n').trim()).join('\n\n');
    const keptLines = [];
    const removedRanges = matching.map(s => [s.start, s.end]);
    const insertAt = matching[0].start;
    let inserted = false;
    for (let i = 0; i < lines.length; i++) {
      if (i === insertAt && !inserted) {
        keptLines.push(...rendered.split('\n'), '');
        inserted = true;
      }
      if (removedRanges.some(([start, end]) => i >= start && i < end)) continue;
      keptLines.push(lines[i]);
    }
    nextContent = keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
    action = existingText === rendered.trim() ? 'unchanged' : 'update';
  } else {
    action = 'add';
    const lastMcp = [...sections].reverse().find(s => s.header[0] === 'mcp_servers');
    if (lastMcp && exists) {
      const before = lines.slice(0, lastMcp.end).join('\n').trimEnd();
      const after = lines.slice(lastMcp.end).join('\n').replace(/^\n+/, '');
      nextContent = `${before}\n\n${rendered}${after ? `\n\n${after}` : ''}`.trimEnd() + '\n';
    } else {
      const prefix = content.trimEnd();
      nextContent = `${prefix ? `${prefix}\n\n` : ''}${rendered}\n`;
    }
  }

  const changed = action !== 'unchanged';
  if (!options.dryRun && changed) {
    await writeFileAtomic(filePath, nextContent);
  }
  return { filePath, serverKey, action, changed, config: serverConfig, preview: rendered };
}

export async function removeCodexMcpServer(filePath, serverKey, options = {}) {
  let content;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { filePath, serverKey, action: 'unchanged', changed: false };
    throw new Error(`读取 Codex 配置失败（${filePath}）：${error.message}`);
  }
  const { lines, sections } = parseTomlSections(content);
  const matching = sections.filter(s => s.header[0] === 'mcp_servers' && s.header[1] === serverKey);
  if (!matching.length) return { filePath, serverKey, action: 'unchanged', changed: false };
  const removedRanges = matching.map(s => [s.start, s.end]);
  const keptLines = lines.filter((_, i) => !removedRanges.some(([start, end]) => i >= start && i < end));
  const nextContent = keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + (keptLines.some(Boolean) ? '\n' : '');
  if (!options.dryRun) {
    await writeFileAtomic(filePath, nextContent);
  }
  return { filePath, serverKey, action: 'remove', changed: true };
}
