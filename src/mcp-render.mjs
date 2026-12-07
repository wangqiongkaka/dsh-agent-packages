// 纯函数：不依赖 Node 内置模块，服务端写入与前端「将写入」编辑/预览共用同一份渲染与解析逻辑
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { isPlainObject } from './shared.mjs';

export const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// DSH 补丁里允许写回的宿主机环境变量引用格式，禁止任意 !!js 表达式
export const DSH_JS_TAG = {
  tag: 'tag:yaml.org,2002:js',
  resolve: source => `!!js ${source}`,
  identify: () => false,
  stringify: item => String(item.value).replace(/^!!js /, ''),
};
export const SAFE_DSH_JS_RE = /^!!js process\.env\.[A-Za-z_][A-Za-z0-9_]*(?: \?\? (?:'[^']*'|""|''))?$/;

export function interpolateTemplate(text, vars = {}) {
  return String(text ?? '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => {
    const value = vars[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

export function renderMcpConfigForHarness(harnessId, mcpSpec, vars = {}) {
  if (!isPlainObject(mcpSpec)) throw new Error('缺少 MCP 配置定义');
  const transport = mcpSpec.transport === 'http' ? 'http' : 'stdio';
  const env = {};
  if (isPlainObject(mcpSpec.env)) {
    for (const [key, value] of Object.entries(mcpSpec.env)) {
      const trimmedKey = key.trim();
      if (trimmedKey && typeof value === 'string' && value !== '') {
        env[trimmedKey] = interpolateTemplate(value, vars);
      }
    }
  }
  const envRefs = Array.isArray(mcpSpec.envRefs)
    ? [...new Set(mcpSpec.envRefs.map(item => String(item).trim()).filter(key => key && !(key in env)))]
    : [];
  const headers = {};
  if (isPlainObject(mcpSpec.headers)) {
    for (const [key, value] of Object.entries(mcpSpec.headers)) {
      headers[key] = interpolateTemplate(value, vars);
    }
  }
  const override = isPlainObject(mcpSpec.overrides?.[harnessId]) ? mcpSpec.overrides[harnessId] : {};
  const warnings = [];

  if (transport === 'stdio') {
    const command = interpolateTemplate(mcpSpec.command, vars).trim();
    if (!command) throw new Error('stdio 类型 MCP 必须指定 command');
    const args = (Array.isArray(mcpSpec.args) ? mcpSpec.args : []).map(arg => interpolateTemplate(arg, vars));

    if (harnessId === 'opencode') {
      const environment = Object.fromEntries(envRefs.map(name => [name, `{env:${name}}`]));
      for (const [key, value] of Object.entries(env)) environment[key] = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, '{env:$1}');
      return { warnings, config: { type: 'local', command: [command, ...args], ...(Object.keys(environment).length ? { environment } : {}), ...override } };
    }
    if (harnessId === 'codex') {
      return {
        warnings,
        config: {
          command,
          ...(args.length ? { args } : {}),
          ...(envRefs.length ? { env_vars: envRefs } : {}),
          ...(Object.keys(env).length ? { env } : {}),
          ...override,
        },
      };
    }

    if (harnessId === 'dsh') {
      // DSH 补丁里引用宿主机变量写成 !!js 表达式；加载时会执行，变量名必须是合法标识符。
      // 变量缺失时取空串：dsh-mcp-client 的 env 只收字符串，undefined 会让整条配置校验失败
      const dshEnv = {};
      for (const name of envRefs) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`环境变量名不合法：${name}`);
        dshEnv[name] = `!!js process.env.${name} ?? ''`;
      }
      Object.assign(dshEnv, env);
      return {
        warnings,
        config: {
          transport: 'stdio',
          command,
          args,
          ...(Object.keys(dshEnv).length ? { env: dshEnv } : {}),
          ...override,
        },
      };
    }

    const mergedEnv = {};
    for (const name of envRefs) mergedEnv[name] = `\${${name}}`;
    Object.assign(mergedEnv, env);
    const hasEnv = Object.keys(mergedEnv).length > 0;
    if (harnessId === 'claude-code') {
      return {
        warnings,
        config: {
          type: 'stdio',
          command,
          args,
          ...(hasEnv ? { env: mergedEnv } : {}),
          ...override,
        },
      };
    }
    // Pi 由 command 推断 stdio，type 可省略
    if (harnessId === 'antigravity' || harnessId === 'pi') {
      return {
        warnings,
        config: {
          command,
          args,
          ...(hasEnv ? { env: mergedEnv } : {}),
          ...override,
        },
      };
    }
  }

  const url = interpolateTemplate(mcpSpec.url, vars).trim();
  if (!url) throw new Error('http 类型 MCP 必须指定 url');

  if (harnessId === 'opencode') {
    const converted = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, '{env:$1}')]));
    return { warnings, config: { type: 'remote', url, ...(Object.keys(converted).length ? { headers: converted } : {}), ...override } };
  }
  if (harnessId === 'codex') {
    return {
      warnings,
      config: {
        url,
        ...(Object.keys(headers).length ? { http_headers: headers } : {}),
        ...override,
      },
    };
  }
  if (harnessId === 'claude-code') {
    return {
      warnings,
      config: {
        type: 'http',
        url,
        ...(Object.keys(headers).length ? { headers } : {}),
        ...override,
      },
    };
  }
  if (harnessId === 'dsh') {
    return {
      warnings,
      config: {
        transport: 'streamable-http',
        url,
        ...(Object.keys(headers).length ? { headers } : {}),
        ...override,
      },
    };
  }
  if (harnessId === 'antigravity' || harnessId === 'pi') {
    if (/\/sse\/?(\?|$)/i.test(url)) {
      warnings.push(`${harnessId === 'pi' ? 'Pi' : 'Antigravity'} 仅支持 Streamable HTTP（非旧版 SSE），如连接失败请改用 /mcp 地址或 mcp-remote 桥接`);
    }
    return {
      warnings,
      config: {
        url,
        ...(Object.keys(headers).length ? { headers } : {}),
        ...override,
      },
    };
  }

  throw new Error(`Harness ${harnessId} 不支持原生 MCP 配置文件写入`);
}

// 写回某端时保留该端原有的未建模字段（如 alwaysLoad）
export const MODELED_KEYS = ['command', 'args', 'env', 'environment', 'env_vars', 'url', 'headers', 'http_headers'];

export function extractMcpExtras(raw) {
  return Object.fromEntries(
    Object.entries(raw ?? {}).filter(([field]) => !MODELED_KEYS.includes(field) && field !== 'type' && field !== 'transport'),
  );
}

export function renderMcpForHarness(harnessId, spec, existingRaw) {
  const { config } = renderMcpConfigForHarness(harnessId, spec);
  return { ...config, ...extractMcpExtras(existingRaw) };
}

// 某端原始配置 → 统一定义；"${KEY}"、DSH 的 "!!js process.env.KEY"（可带 ?? ''）与 Codex env_vars 视为宿主机环境变量引用
export function specFromRaw(raw = {}) {
  const env = {};
  const envRefs = Array.isArray(raw.env_vars) ? raw.env_vars.map(String) : [];
  const rawEnv = raw.environment ?? raw.env;
  if (isPlainObject(rawEnv)) {
    for (const [key, value] of Object.entries(rawEnv)) {
      const ref = /^(?:\$\{([A-Za-z_][A-Za-z0-9_]*)\}|!!js process\.env\.([A-Za-z_][A-Za-z0-9_]*)(?: \?\? '')?|\{env:([A-Za-z_][A-Za-z0-9_]*)\})$/.exec(String(value));
      if (ref && (ref[1] ?? ref[2] ?? ref[3]) === key) envRefs.push(key);
      else if (typeof value === 'string') env[key] = raw.environment ? value.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, '${$1}') : value;
    }
  }
  const headers = {};
  for (const source of [raw.headers, raw.http_headers]) {
    if (!isPlainObject(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined && value !== null && typeof value !== 'object') headers[key] = ['local', 'remote'].includes(raw.type) ? String(value).replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, '${$1}') : String(value);
    }
  }
  return {
    transport: raw.url ? 'http' : 'stdio',
    command: Array.isArray(raw.command) ? raw.command[0] ?? '' : typeof raw.command === 'string' ? raw.command : '',
    args: Array.isArray(raw.command) ? raw.command.slice(1).map(String) : Array.isArray(raw.args) ? raw.args.map(String) : [],
    url: typeof raw.url === 'string' ? raw.url : '',
    env,
    envRefs: [...new Set(envRefs)].sort(),
    headers,
  };
}

export function formatTomlKey(key) {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

function formatTomlValue(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(item => formatTomlValue(item)).join(', ')}]`;
  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null);
    return entries.length ? `{ ${entries.map(([k, v]) => `${formatTomlKey(k)} = ${formatTomlValue(v)}`).join(', ')} }` : '{}';
  }
  throw new Error(`不支持的 TOML 值类型：${typeof value}`);
}

export function serializeCodexMcpSection(serverKey, config) {
  const keySegment = formatTomlKey(serverKey);
  const scalarLines = [];
  const subTables = [];
  for (const [field, value] of Object.entries(config)) {
    if (value === undefined || value === null) continue;
    if (isPlainObject(value)) {
      const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null);
      if (entries.length) subTables.push([field, entries]);
    } else {
      scalarLines.push(`${formatTomlKey(field)} = ${formatTomlValue(value)}`);
    }
  }
  const blocks = [[`[mcp_servers.${keySegment}]`, ...scalarLines].join('\n')];
  for (const [subName, entries] of subTables) {
    const lines = [`[mcp_servers.${keySegment}.${formatTomlKey(subName)}]`];
    for (const [k, v] of entries) lines.push(`${formatTomlKey(k)} = ${formatTomlValue(v)}`);
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

// ── TOML 段落与键值解析（Codex config.toml 读取与前端编辑共用）──────────────────────────────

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
  if (!segments.length || segments.some(seg => UNSAFE_KEYS.has(seg))) return false;
  let curr = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (!isPlainObject(curr[seg])) curr[seg] = {};
    curr = curr[seg];
  }
  curr[segments[segments.length - 1]] = value;
  return true;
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

export function parseTomlSections(content) {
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

function parseTomlValue(src, start, strict = false) {
  let i = skipInlineWs(src, start);
  if (i >= src.length) return null;
  const ch = src[i];
  if (ch === '"') return readTomlBasicString(src, i);
  if (ch === "'") return readTomlLiteralString(src, i);
  if (ch === '[') {
    const arr = [];
    i = skipWsAndComments(src, i + 1);
    while (i < src.length && src[i] !== ']') {
      const item = parseTomlValue(src, i, strict);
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
      const val = parseTomlValue(src, i + 1, strict);
      if (!val) return null;
      if (!assignNested(obj, key.segments, val.value) && strict) return null;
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
  // 严格模式拒绝裸字面量（如未加引号的 url / command），防止写出 Codex 无法解析的 TOML
  return strict ? null : { value: raw, next: end };
}

export function parseCodexMcpToml(content, { strict = false, expectedKey = '' } = {}) {
  const { lines, sections } = parseTomlSections(content);
  if (strict) {
    if (!sections.length) throw new Error(`TOML 必须包含 [mcp_servers.${formatTomlKey(expectedKey || '<key>')}] 段`);
    for (let i = 0; i < sections[0].start; i++) {
      const trimmed = lines[i].trim();
      if (trimmed && !trimmed.startsWith('#')) throw new Error(`第 ${i + 1} 行必须在 [mcp_servers.${formatTomlKey(expectedKey || '<key>')}] 段内`);
    }
  }
  const servers = {};
  for (const section of sections) {
    if (section.header[0] !== 'mcp_servers' || section.header.length < 2) {
      if (strict) throw new Error(`只能在 [mcp_servers.${formatTomlKey(expectedKey || '<key>')}] 下编辑`);
      continue;
    }
    const serverName = section.header[1];
    if (UNSAFE_KEYS.has(serverName) || section.header.slice(2).some(seg => UNSAFE_KEYS.has(seg))) {
      if (strict) throw new Error('配置包含不安全的键名');
      continue;
    }
    if (strict && expectedKey && serverName !== expectedKey) {
      throw new Error(`不能修改 Server key（必须为 [mcp_servers.${formatTomlKey(expectedKey)}]）`);
    }
    servers[serverName] ??= {};
    let target = servers[serverName];
    for (const seg of section.header.slice(2)) {
      if (!isPlainObject(target[seg])) target[seg] = {};
      target = target[seg];
    }
    for (let i = section.start + 1; i < section.end; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const lineNo = i + 1;
      let stmt = lines[i];
      let depth = tomlBracketDelta(stmt);
      while (depth > 0 && i + 1 < section.end) {
        i++;
        stmt += `\n${lines[i]}`;
        depth += tomlBracketDelta(lines[i]);
      }
      if (strict && depth !== 0) throw new Error(`第 ${lineNo} 行括号或大括号未配对`);
      const key = parseTomlKeyPath(stmt, 0);
      if (!key) {
        if (strict) throw new Error(`第 ${lineNo} 行 TOML 键名或段落格式无效`);
        continue;
      }
      const eqPos = skipInlineWs(stmt, key.next);
      if (stmt[eqPos] !== '=') {
        if (strict) throw new Error(`第 ${lineNo} 行缺少 =`);
        continue;
      }
      const val = parseTomlValue(stmt, eqPos + 1, strict);
      if (!val) {
        if (strict) throw new Error(`第 ${lineNo} 行值格式无效（字符串需加引号）`);
        continue;
      }
      const trailing = skipWsAndComments(stmt, val.next);
      if (trailing < stmt.length) {
        if (strict) throw new Error(`第 ${lineNo} 行末尾存在多余内容`);
        continue;
      }
      if (!assignNested(target, key.segments, val.value) && strict) throw new Error('配置包含不安全的键名');
    }
  }
  return servers;
}

// ── 「将写入」预览格式化、直改解析与统一校验 ──────────────────────────────────────────────

const yamlScalar = value => (typeof value === 'string' && value.startsWith('!!js ') ? value : JSON.stringify(value));

function formatYamlEntries(obj, indent = '  ') {
  const lines = [];
  for (const [field, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    const yKey = formatTomlKey(field);
    if (Array.isArray(value)) {
      if (!value.length) {
        lines.push(`${indent}${yKey}: []`);
      } else {
        lines.push(`${indent}${yKey}:`);
        for (const item of value) {
          lines.push(isPlainObject(item) || Array.isArray(item)
            ? `${indent}  - ${JSON.stringify(item)}`
            : `${indent}  - ${yamlScalar(item)}`);
        }
      }
    } else if (isPlainObject(value)) {
      const entries = Object.entries(value).filter(([, v]) => v !== undefined);
      if (!entries.length) {
        lines.push(`${indent}${yKey}: {}`);
      } else {
        lines.push(`${indent}${yKey}:`, ...formatYamlEntries(Object.fromEntries(entries), `${indent}  `));
      }
    } else {
      lines.push(`${indent}${yKey}: ${yamlScalar(value)}`);
    }
  }
  return lines;
}

export function formatMcpPreview(kind, key, config) {
  if (kind === 'dsh') {
    return ['config:', `  serverName: ${yamlScalar(key)}`, ...formatYamlEntries(config)].join('\n');
  }
  if (kind === 'codex') return serializeCodexMcpSection(key, config);
  return `${JSON.stringify(key)}: ${JSON.stringify(config, null, 2)}`;
}

function assertSafePlainTree(value, { checkDshJs = false } = {}) {
  if (typeof value === 'string') {
    if (checkDshJs && /^!!js(?:\s|$)/.test(value) && !SAFE_DSH_JS_RE.test(value)) {
      throw new Error('DSH !!js 表达式仅支持 !!js process.env.<变量> 或 ?? 默认字符串');
    }
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.map(item => assertSafePlainTree(item, { checkDshJs }));
  if (!isPlainObject(value)) throw new Error(`配置包含不支持的值类型：${typeof value}`);
  const out = {};
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) throw new Error('配置包含不安全的键名');
    if (value[key] === undefined) continue;
    out[key] = assertSafePlainTree(value[key], { checkDshJs });
  }
  return out;
}

function assertSafeYamlAst(node) {
  if (!node || typeof node !== 'object') return;
  if (isMap(node)) {
    for (const item of node.items) {
      if (!isScalar(item.key)) throw new Error('YAML 键名必须是简单标量');
      if (UNSAFE_KEYS.has(String(item.key.value ?? ''))) throw new Error('配置包含不安全的键名');
      assertSafeYamlAst(item.value);
    }
  } else if (isSeq(node)) {
    for (const item of node.items) assertSafeYamlAst(item);
  }
}

function assertStringRecord(value, fieldName) {
  if (!isPlainObject(value) || Object.values(value).some(v => typeof v !== 'string')) {
    throw new Error(`${fieldName} 必须是键值对对象，且所有值都为字符串`);
  }
}

export function validateDirectMcpConfig(kind, key, rawConfig) {
  if (!isPlainObject(rawConfig)) throw new Error('配置必须是对象');
  const clean = assertSafePlainTree(rawConfig, { checkDshJs: kind === 'dsh' });
  if (kind === 'opencode') {
    if (!['local', 'remote'].includes(clean.type)) throw new Error('OpenCode type 必须为 local 或 remote');
    if (['args', 'env', 'env_vars', 'http_headers'].some(key => key in clean)) throw new Error('OpenCode 使用 command 数组、environment 与 headers');
    if (clean.type === 'local') {
      if (!Array.isArray(clean.command) || !clean.command.length || clean.command.some(value => typeof value !== 'string') || !clean.command[0].trim() || 'url' in clean) throw new Error('OpenCode local 必须指定非空 command 字符串数组，且不能包含 url');
      if ('environment' in clean) assertStringRecord(clean.environment, 'environment');
    } else if (typeof clean.url !== 'string' || !/^https?:\/\//.test(clean.url) || 'command' in clean) throw new Error('OpenCode remote 必须指定 HTTP(S) url，且不能包含 command');
    if ('headers' in clean) assertStringRecord(clean.headers, 'headers');
    for (const field of ['enabled', 'disabled']) if (field in clean && typeof clean[field] !== 'boolean') throw new Error(`${field} 必须为布尔值`);
    return clean;
  }
  if (kind === 'dsh') {
    if ('serverName' in clean && clean.serverName !== key) {
      throw new Error(`不能修改 serverName（应保持为「${key}」）`);
    }
    delete clean.serverName;
    if (!['stdio', 'streamable-http', 'sse'].includes(clean.transport)) {
      throw new Error('DSH 配置的 transport 必须为 stdio、streamable-http 或 sse');
    }
  }
  if (kind === 'claude-code' && 'type' in clean && !['stdio', 'http', 'sse'].includes(clean.type)) {
    throw new Error('Claude Code 配置的 type 必须为 stdio、http 或 sse');
  }
  if (kind === 'pi' && 'type' in clean && !['stdio', 'http', 'streamable-http'].includes(clean.type)) {
    throw new Error('Pi 配置的 type 必须为 stdio、http 或 streamable-http（不支持 sse）');
  }

  const hasCommand = 'command' in clean;
  const hasUrl = 'url' in clean;
  if (hasCommand && hasUrl) throw new Error('command 与 url 不能同时存在');
  if (!hasCommand && !hasUrl) throw new Error('配置必须包含 command 或 url');
  if (hasCommand && (typeof clean.command !== 'string' || !clean.command.trim())) {
    throw new Error('command 必须是非空字符串');
  }
  if (hasUrl && (typeof clean.url !== 'string' || !clean.url.trim())) {
    throw new Error('url 必须是非空字符串');
  }
  if (kind === 'dsh') {
    if (clean.transport === 'stdio' && !hasCommand) throw new Error('DSH stdio 模式必须指定 command');
    if (clean.transport !== 'stdio' && !hasUrl) throw new Error(`DSH ${clean.transport} 模式必须指定 url`);
  }
  if (kind === 'claude-code' && 'type' in clean) {
    if (clean.type === 'stdio' && !hasCommand) throw new Error('Claude Code stdio 模式必须指定 command');
    if (clean.type !== 'stdio' && !hasUrl) throw new Error(`Claude Code ${clean.type} 模式必须指定 url`);
  }
  if (kind === 'pi' && 'type' in clean && (clean.type === 'stdio') !== hasCommand) {
    throw new Error(clean.type === 'stdio' ? 'Pi stdio 模式必须指定 command' : `Pi ${clean.type} 模式必须指定 url`);
  }
  if ('args' in clean && (!Array.isArray(clean.args) || clean.args.some(arg => typeof arg !== 'string'))) {
    throw new Error('args 必须是字符串数组');
  }
  if ('env' in clean) assertStringRecord(clean.env, 'env');
  if ('env_vars' in clean && (!Array.isArray(clean.env_vars) || clean.env_vars.some(v => typeof v !== 'string'))) {
    throw new Error('env_vars 必须是字符串数组');
  }
  if ('headers' in clean) assertStringRecord(clean.headers, 'headers');
  if ('http_headers' in clean) assertStringRecord(clean.http_headers, 'http_headers');
  if (kind === 'codex') serializeCodexMcpSection(key, clean);
  return clean;
}

export function parseMcpPreviewText(kind, key, text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new Error('配置不能为空');
  let rawConfig;
  if (kind === 'dsh') {
    const doc = parseDocument(raw, { customTags: [DSH_JS_TAG] });
    if (doc.errors.length) throw new Error(`YAML 语法错误：${doc.errors[0].message}`);
    assertSafeYamlAst(doc.contents);
    const parsed = doc.toJS();
    if (!isPlainObject(parsed) || !isPlainObject(parsed.config)) {
      throw new Error('DSH 配置顶层必须包含 config 对象');
    }
    const extraTop = Object.keys(parsed).filter(k => k !== 'config');
    if (extraTop.length) throw new Error(`DSH 只能在 config 下编辑（多余键：${extraTop.join('、')}）`);
    if (parsed.config.serverName !== key) {
      throw new Error(`serverName 必须保持为「${key}」`);
    }
    rawConfig = parsed.config;
  } else if (kind === 'codex') {
    const parsed = parseCodexMcpToml(raw, { strict: true, expectedKey: key });
    rawConfig = parsed[key];
  } else if (raw.startsWith('{')) {
    let parsed;
    try { parsed = JSON.parse(raw); } catch (error) {
      throw new Error(`JSON 语法错误：${error.message}`);
    }
    if (!isPlainObject(parsed)) throw new Error('JSON 顶层必须是对象');
    assertSafePlainTree(parsed);
    const keys = Object.keys(parsed);
    if (keys.length === 1 && isPlainObject(parsed[keys[0]]) && !('command' in parsed) && !('url' in parsed) && !('type' in parsed)) {
      if (keys[0] !== key) throw new Error(`Server key 必须保持为「${key}」`);
      rawConfig = parsed[keys[0]];
    } else {
      rawConfig = parsed;
    }
  } else {
    let wrapped;
    try { wrapped = JSON.parse(`{${raw}}`); } catch (error) {
      throw new Error(`JSON 语法错误：${error.message}`);
    }
    if (!isPlainObject(wrapped)) throw new Error('配置格式无效');
    assertSafePlainTree(wrapped);
    const keys = Object.keys(wrapped);
    if (keys.length !== 1 || keys[0] !== key) throw new Error(`Server key 必须保持为「${key}」`);
    rawConfig = wrapped[key];
  }
  const config = validateDirectMcpConfig(kind, key, rawConfig);
  return { config, spec: specFromRaw(config), extras: extractMcpExtras(config) };
}
