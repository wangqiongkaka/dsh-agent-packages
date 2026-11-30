import { readFile } from 'node:fs/promises';
import { isPlainObject, writeFileAtomic } from './store.mjs';
import { serializeCodexMcpSection } from './mcp-render.mjs';

export { interpolateTemplate, renderMcpConfigForHarness, serializeCodexMcpSection } from './mcp-render.mjs';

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

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BASIC_ESCAPES = { '"': '"', '\\': '\\', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const BARE_KEY_RE = /^[A-Za-z0-9_-]+/;
const NUMBER_RE = /^[+-]?\d(?:_?\d)*(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/;

const skipInlineWs = (src, i) => {
  while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++;
  return i;
};

function skipWsAndComments(src, i) {
  while (i < src.length) {
    if (src[i] === ' ' || src[i] === '\t' || src[i] === '\r' || src[i] === '\n') {
      i++;
    } else if (src[i] === '#') {
      while (i < src.length && src[i] !== '\n') i++;
    } else {
      break;
    }
  }
  return i;
}

function readTomlBasicString(src, start) {
  let i = start + 1;
  let value = '';
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') return { value, next: i + 1 };
    if (ch === '\r' || ch === '\n') return null;
    if (ch === '\\') {
      const esc = src[i + 1];
      if (!esc) return null;
      if (esc in BASIC_ESCAPES) {
        value += BASIC_ESCAPES[esc];
        i += 2;
        continue;
      }
      if (esc === 'u' || esc === 'U') {
        const len = esc === 'u' ? 4 : 8;
        const hex = src.slice(i + 2, i + 2 + len);
        if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) return null;
        const cp = Number.parseInt(hex, 16);
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
        value += String.fromCodePoint(cp);
        i += 2 + len;
        continue;
      }
      return null;
    }
    value += ch;
    i++;
  }
  return null;
}

function readTomlLiteralString(src, start) {
  let i = start + 1;
  let value = '';
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'") return { value, next: i + 1 };
    if (ch === '\r' || ch === '\n') return null;
    value += ch;
    i++;
  }
  return null;
}

function parseTomlKeySegment(src, start) {
  if (src[start] === '"') return readTomlBasicString(src, start);
  if (src[start] === "'") return readTomlLiteralString(src, start);
  const match = BARE_KEY_RE.exec(src.slice(start));
  return match ? { value: match[0], next: start + match[0].length } : null;
}

function parseTomlKeyPath(src, start) {
  const segments = [];
  let i = skipInlineWs(src, start);
  while (i < src.length) {
    const seg = parseTomlKeySegment(src, i);
    if (!seg) return null;
    segments.push(seg.value);
    i = skipInlineWs(src, seg.next);
    if (src[i] !== '.') break;
    i = skipInlineWs(src, i + 1);
    if (i >= src.length) return null;
  }
  return segments.length ? { segments, next: i } : null;
}

function assignNested(target, segments, value) {
  if (!segments.length || segments.some(seg => UNSAFE_KEYS.has(seg))) return;
  let curr = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (!isPlainObject(curr[seg])) curr[seg] = {};
    curr = curr[seg];
  }
  curr[segments[segments.length - 1]] = value;
}

function parseSectionHeader(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[') || trimmed.startsWith('[[')) return null;
  const parsed = parseTomlKeyPath(trimmed, 1);
  if (!parsed) return null;
  const end = skipInlineWs(trimmed, parsed.next);
  if (trimmed[end] !== ']') return null;
  const trailing = trimmed.slice(end + 1).trim();
  if (trailing && !trailing.startsWith('#')) return null;
  return parsed.segments;
}

function parseTomlSections(content) {
  const lines = content.length ? content.split(/\r?\n/) : [];
  const sections = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const header = parseSectionHeader(lines[i]);
    if (header) {
      if (current) current.end = i;
      current = { header, start: i, end: lines.length };
      sections.push(current);
    }
  }
  return { lines, sections };
}

function tomlBracketDelta(line) {
  let delta = 0;
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '#') break;
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') delta++;
    else if (ch === ']' || ch === '}') delta--;
  }
  return delta;
}

function parseTomlValue(src, start) {
  let i = skipInlineWs(src, start);
  if (i >= src.length) return null;
  const ch = src[i];
  if (ch === '"') return readTomlBasicString(src, i);
  if (ch === "'") return readTomlLiteralString(src, i);
  if (ch === '[') {
    const arr = [];
    i = skipWsAndComments(src, i + 1);
    while (i < src.length && src[i] !== ']') {
      const item = parseTomlValue(src, i);
      if (!item) return null;
      arr.push(item.value);
      i = skipWsAndComments(src, item.next);
      if (src[i] === ',') {
        i = skipWsAndComments(src, i + 1);
      } else if (src[i] !== ']') {
        return null;
      }
    }
    return src[i] === ']' ? { value: arr, next: i + 1 } : null;
  }
  if (ch === '{') {
    const obj = {};
    i = skipWsAndComments(src, i + 1);
    while (i < src.length && src[i] !== '}') {
      const key = parseTomlKeyPath(src, i);
      if (!key) return null;
      i = skipInlineWs(src, key.next);
      if (src[i] !== '=') return null;
      const val = parseTomlValue(src, i + 1);
      if (!val) return null;
      assignNested(obj, key.segments, val.value);
      i = skipWsAndComments(src, val.next);
      if (src[i] === ',') {
        i = skipWsAndComments(src, i + 1);
      } else if (src[i] !== '}') {
        return null;
      }
    }
    return src[i] === '}' ? { value: obj, next: i + 1 } : null;
  }
  let end = i;
  while (end < src.length && !',]}#\r\n'.includes(src[end])) end++;
  const raw = src.slice(i, end).trim();
  if (!raw) return null;
  if (raw === 'true') return { value: true, next: end };
  if (raw === 'false') return { value: false, next: end };
  if (NUMBER_RE.test(raw)) {
    const num = Number(raw.replaceAll('_', ''));
    if (Number.isFinite(num)) return { value: num, next: end };
  }
  return { value: raw, next: end };
}

export async function readCodexMcpServers(filePath) {
  let content;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw new Error(`读取 Codex 配置失败（${filePath}）：${error.message}`);
  }
  const { lines, sections } = parseTomlSections(content);
  const servers = {};
  for (const section of sections) {
    if (section.header[0] !== 'mcp_servers' || section.header.length < 2) continue;
    const serverName = section.header[1];
    if (UNSAFE_KEYS.has(serverName) || section.header.slice(2).some(seg => UNSAFE_KEYS.has(seg))) continue;
    servers[serverName] ??= {};
    let target = servers[serverName];
    for (const seg of section.header.slice(2)) {
      if (!isPlainObject(target[seg])) target[seg] = {};
      target = target[seg];
    }
    for (let i = section.start + 1; i < section.end; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      let stmt = lines[i];
      let depth = tomlBracketDelta(stmt);
      while (depth > 0 && i + 1 < section.end) {
        i++;
        stmt += `\n${lines[i]}`;
        depth += tomlBracketDelta(lines[i]);
      }
      const key = parseTomlKeyPath(stmt, 0);
      if (!key) continue;
      const eqPos = skipInlineWs(stmt, key.next);
      if (stmt[eqPos] !== '=') continue;
      const val = parseTomlValue(stmt, eqPos + 1);
      if (!val) continue;
      const trailing = skipWsAndComments(stmt, val.next);
      if (trailing < stmt.length) continue;
      assignNested(target, key.segments, val.value);
    }
  }
  return servers;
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
