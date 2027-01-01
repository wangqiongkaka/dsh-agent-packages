import {
  readCodexMcpServers,
  readJsonMcpServers,
  removeCodexMcpServer,
  removeJsonMcpServer,
  upsertCodexMcpServer,
  upsertJsonMcpServer,
} from './config-editors.mjs';
import { readFile } from 'node:fs/promises';
import { isMap, isSeq, parseDocument, visit } from 'yaml';
import { writeFileAtomic } from './store.mjs';
import { readOpenCodeMcp, writeOpenCodeMcp } from './opencode.mjs';
import { DSH_MCP_KEY_RE, PI_MCP_KEY_RE, harnessPath, harnessIds, harnessMeta, harnessKind, isPlainObject } from './shared.mjs';
import { DSH_JS_TAG as JS_TAG, renderMcpForHarness as render, specFromRaw, validateDirectMcpConfig } from './mcp-render.mjs';

export { specFromRaw } from './mcp-render.mjs';

export const MCP_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;

export function mcpHarnesses(harnessPaths) {
  return harnessIds(harnessPaths).filter(h => harnessPath(harnessPaths, h)?.mcpFile);
}

// DSH 原生支持三种补丁声明：
// 1. 独立行：@deepseek-ai/dsh-mcp-client（旧版，新增默认写入）
// 2. 独立行：@deepseek-ai/dsh-mcp-manager/server（DSH 0.4.0+ 单行声明）
// 3. 管理器字典：@deepseek-ai/dsh-mcp-manager 或 id: mcp 下的 config.servers.<serverName>
// !!js 标签（如 !!js process.env.TOKEN）读出为文本 "!!js …"，写回时还原为标签，不执行
const DSH_MCP = '@deepseek-ai/dsh-mcp-client';
const DSH_MCP_ROW_PLUGINS = new Set([DSH_MCP, '@deepseek-ai/dsh-mcp-manager/server']);
const DSH_MCP_MANAGER = '@deepseek-ai/dsh-mcp-manager';
const DSH_MCP_MANAGER_ID = 'mcp';

async function readDshDoc(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  const doc = parseDocument(text, { customTags: [JS_TAG] });
  if (doc.errors.length) throw new Error(`解析 ${file} 失败：${doc.errors[0].message}`);
  return doc;
}

function isDshRowEntry(entry) {
  return isMap(entry)
    && DSH_MCP_ROW_PLUGINS.has(entry.get('name'))
    && isMap(entry.get('config'))
    && typeof entry.getIn(['config', 'serverName']) === 'string';
}

function isDshManagerEntry(entry) {
  return isMap(entry)
    && (entry.get('name') === DSH_MCP_MANAGER || entry.get('id') === DSH_MCP_MANAGER_ID)
    && isMap(entry.getIn(['config', 'servers']));
}

// 补丁顶层是操作列表，扫描顶层条目和每个 `- insert:` 下的独立 MCP 行
function dshEntries(doc) {
  const found = [];
  if (!isSeq(doc?.contents)) return found;
  for (const op of doc.contents.items) {
    if (isDshRowEntry(op)) { found.push({ op, insert: null, entry: op }); continue; }
    const insert = isMap(op) ? op.get('insert') : null;
    if (!isSeq(insert)) continue;
    for (const entry of insert.items) {
      if (isDshRowEntry(entry)) found.push({ op, insert, entry });
    }
  }
  return found;
}

function dshManagerServerMaps(doc) {
  const found = [];
  if (!isSeq(doc?.contents)) return found;
  for (const op of doc.contents.items) {
    if (isDshManagerEntry(op)) { found.push(op.getIn(['config', 'servers'])); continue; }
    const insert = isMap(op) ? op.get('insert') : null;
    if (!isSeq(insert)) continue;
    for (const entry of insert.items) {
      if (isDshManagerEntry(entry)) found.push(entry.getIn(['config', 'servers']));
    }
  }
  return found;
}

function normalizeDshServerRaw(config) {
  const { serverName: _serverName, transport, ...raw } = config;
  // streamable-http 用 url，stdio 用 command；transport 不进对比字段，清掉管理器空串占位
  if (transport === 'streamable-http') {
    if (raw.command === '') delete raw.command;
    return { ...raw, url: raw.url ?? '' };
  }
  if (raw.url === '') delete raw.url;
  return raw;
}

export async function readDshMcpServers(file) {
  const doc = await readDshDoc(file);
  const servers = {};
  if (!isSeq(doc?.contents)) return servers;
  const collect = entry => {
    if (isDshRowEntry(entry)) {
      const config = entry.get('config').toJS(doc);
      if (isPlainObject(config) && typeof config.serverName === 'string' && config.serverName) {
        servers[config.serverName] = normalizeDshServerRaw(config);
      }
    } else if (isDshManagerEntry(entry)) {
      const rawMap = entry.getIn(['config', 'servers']).toJS(doc);
      if (!isPlainObject(rawMap)) return;
      for (const [key, config] of Object.entries(rawMap)) {
        if (key && isPlainObject(config)) servers[key] = normalizeDshServerRaw(config);
      }
    }
  };
  for (const op of doc.contents.items) {
    if (isMap(op) && isSeq(op.get('insert'))) {
      for (const entry of op.get('insert').items) collect(entry);
    } else {
      collect(op);
    }
  }
  return servers;
}

// 普通值转成 YAML 节点，"!!js …" 文本还原为 !!js 标签
function dshNode(doc, value) {
  const node = doc.createNode(value);
  visit(node, { Scalar(_, scalar) { if (typeof scalar.value === 'string' && scalar.value.startsWith('!!js ')) scalar.tag = JS_TAG.tag; } });
  return node;
}

// 从列表删掉一项，它上方的注释（如标记块的开始注释）挪给下一项，没有下一项就挪到列表末尾
function removeItem(seq, item) {
  const index = seq.items.indexOf(item);
  seq.items.splice(index, 1);
  if (!item.commentBefore) return;
  const next = seq.items[index];
  if (next) next.commentBefore = [item.commentBefore, next.commentBefore].filter(Boolean).join('\n');
  else seq.comment = [seq.comment, item.commentBefore].filter(Boolean).join('\n');
}

// 已有同名条目：改它所在的文件（profile 优先，与列表显示一致）；没有：追加到 mcpFile 里已有 MCP 条目的 insert 段，没有就新增一段
export async function upsertDshMcpServer(target, key, config) {
  const files = [...target.mcpReadFiles].reverse();
  const docs = new Map();
  for (const file of files) docs.set(file, await readDshDoc(file));
  const value = { serverName: key, ...config };
  for (const file of files) {
    const doc = docs.get(file);
    const hit = dshEntries(doc).find(({ entry }) => entry.getIn(['config', 'serverName']) === key);
    if (hit) {
      hit.entry.set('config', dshNode(doc, value));
      await writeFileAtomic(file, doc.toString());
      return { action: 'update', filePath: file };
    }
    const managerMap = dshManagerServerMaps(doc).findLast(map => map.has(key));
    if (managerMap) {
      managerMap.set(key, dshNode(doc, config));
      await writeFileAtomic(file, doc.toString());
      return { action: 'update', filePath: file };
    }
  }
  const file = target.mcpFile;
  const doc = docs.get(file) ?? parseDocument('', { customTags: [JS_TAG] });
  if (doc.contents == null) doc.contents = doc.createNode([]);
  if (!isSeq(doc.contents)) throw new Error(`${file} 顶层不是补丁列表，无法写入`);
  // 条目 id 在两层补丁里都不重复
  const ids = new Set([...docs.values()].flatMap(d => (isSeq(d?.contents) ? d.contents.items : []))
    .flatMap(op => (isMap(op) && isSeq(op.get('insert')) ? op.get('insert').items : [op]))
    .map(entry => (isMap(entry) ? entry.get('id') : undefined)));
  let id = `mcp-${key}`;
  for (let n = 2; ids.has(id); n++) id = `mcp-${key}-${n}`;
  const entry = { id, name: DSH_MCP, config: value };
  const entries = dshEntries(doc);
  const existing = entries.find(item => item.insert && item.entry.get('name') === DSH_MCP) ?? entries.find(item => item.insert);
  if (existing) existing.insert.add(dshNode(doc, entry));
  else {
    const op = dshNode(doc, { insert: [entry] });
    op.spaceBefore = doc.contents.items.length > 0;
    doc.contents.add(op);
  }
  await writeFileAtomic(file, doc.toString());
  return { action: 'add', filePath: file };
}

// 从两层补丁里移除所有同名条目（只删一层会让另一层的同名条目露出来）；insert 段删空后整段移除
export async function removeDshMcpServer(target, key) {
  const changed = [];
  for (const file of target.mcpReadFiles) {
    const doc = await readDshDoc(file);
    const hits = dshEntries(doc).filter(({ entry }) => entry.getIn(['config', 'serverName']) === key);
    const managerMaps = dshManagerServerMaps(doc).filter(map => map.has(key));
    if (!hits.length && !managerMaps.length) continue;
    for (const { op, insert, entry } of hits) {
      if (insert) {
        removeItem(insert, entry);
        if (!insert.items.length && doc.contents.items.includes(op)) removeItem(doc.contents, op);
      } else if (doc.contents.items.includes(op)) {
        removeItem(doc.contents, op);
      }
    }
    for (const map of managerMaps) map.delete(key);
    await writeFileAtomic(file, doc.toString());
    changed.push(file);
  }
  return changed;
}

async function readServers(target, read) {
  if (target.mcpFormat === 'jsonc-opencode') return readOpenCodeMcp(target, read);
  if (target.mcpFormat === 'yaml-dsh') {
    // 全局补丁在前、profile 补丁在后；同名时后者覆盖（DSH 本身会让后加载的同名服务器报错）
    const merged = {};
    for (const file of target.mcpReadFiles) Object.assign(merged, await readDshMcpServers(file));
    return merged;
  }
  return target.mcpFormat === 'toml' ? readCodexMcpServers(target.mcpFile, read) : readJsonMcpServers(target.mcpFile);
}

// 一致性只比较变量名，不比较变量值：同一个变量按端取不同的值（如 HINDSIGHT_MCP_HARNESS）是有意为之
const specKey = spec => JSON.stringify({
  ...spec,
  env: Object.keys(spec.env).sort(),
  headers: Object.fromEntries(Object.entries(spec.headers).sort()),
});

export async function listMcp(harnessPaths, read) {
  const rows = new Map();
  const errors = {};
  for (const harnessId of mcpHarnesses(harnessPaths)) {
    let servers = {};
    try { servers = await readServers(harnessPath(harnessPaths, harnessId), read); } catch (error) {
      errors[harnessId] = error.message;
    }
    for (const [key, raw] of Object.entries(servers ?? {})) {
      if (!rows.has(key)) rows.set(key, { key, harnesses: {} });
      const spec = specFromRaw(raw);
      rows.get(key).harnesses[harnessId] = { spec, raw };
    }
  }
  const list = [...rows.values()].map(row => ({
    ...row,
    consistent: new Set(Object.values(row.harnesses).map(item => specKey(item.spec))).size <= 1,
  })).sort((a, b) => a.key.localeCompare(b.key));
  return { rows: list, errors };
}

async function writeServer(target, key, config) {
  if (target.mcpFormat === 'jsonc-opencode') return writeOpenCodeMcp(target, key, config);
  if (target.mcpFormat === 'yaml-dsh') return upsertDshMcpServer(target, key, config);
  return target.mcpFormat === 'toml'
    ? upsertCodexMcpServer(target.mcpFile, key, config)
    : upsertJsonMcpServer(target.mcpFile, key, config);
}

// 从某端配置移除这个 key；页面不提供跨端同步，写入只走「添加 / 编辑」表单
export async function removeMcp({ harnessPaths, key, harness }) {
  if (!MCP_KEY_RE.test(String(key ?? ''))) throw new Error(`MCP key 不合法：${key}`);
  const target = harnessPath(harnessPaths, harness);
  const label = harnessMeta(harnessPaths, harness)?.label ?? harness;
  if (!target?.mcpFile) throw new Error(`${label} 没有可写入的 MCP 配置文件`);
  const { rows } = await listMcp(harnessPaths);
  if (!rows.find(item => item.key === key)?.harnesses[harness]) return { detail: `${label} 没有「${key}」，无需操作` };
  if (target.mcpFormat === 'yaml-dsh') return { detail: `已从 ${(await removeDshMcpServer(target, key)).join('、')} 移除「${key}」` };
  if (target.mcpFormat === 'jsonc-opencode') return { detail: `已从 ${(await writeOpenCodeMcp(target, key, undefined)).filePath} 移除「${key}」` };
  if (target.mcpFormat === 'toml') await removeCodexMcpServer(target.mcpFile, key);
  else await removeJsonMcpServer(target.mcpFile, key);
  return { detail: `已从 ${target.mcpFile} 移除「${key}」` };
}

function normalizeSpec(spec) {
  const headers = {};
  if (isPlainObject(spec?.headers)) {
    for (const [key, value] of Object.entries(spec.headers)) {
      const trimmed = key.trim();
      if (trimmed && value !== undefined && value !== null && typeof value !== 'object') headers[trimmed] = String(value);
    }
  }
  return {
    transport: spec?.transport === 'http' ? 'http' : 'stdio',
    command: String(spec?.command ?? '').trim(),
    args: Array.isArray(spec?.args) ? spec.args.map(String).filter(arg => arg !== '') : [],
    url: String(spec?.url ?? '').trim(),
    env: Object.fromEntries(Object.entries(spec?.env ?? {}).filter(([k, v]) => k.trim() && typeof v === 'string' && v !== '')),
    envRefs: (spec?.envRefs ?? []).map(String).filter(Boolean),
    headers,
  };
}

// 手工添加 / 编辑，页面不做跨端同步：
// add：写入所选的多端，key 在其中任一端已存在就拒绝（避免覆盖）；specs 可按端给出各自的定义，configs 可直传编辑后的单端原始配置
// edit：只改一个已有该 key 的端，保留该端原有的未建模字段
export async function saveMcp({ harnessPaths, key, spec, specs = {}, configs, harnesses, mode = 'add' }) {
  if (!MCP_KEY_RE.test(String(key ?? ''))) throw new Error('MCP key 只能包含字母、数字、点、下划线、@ 和短横线，且以字母或数字开头');
  if (configs !== undefined && !isPlainObject(configs)) throw new Error('configs 参数格式不正确');
  if ((harnesses ?? []).some(h => !mcpHarnesses(harnessPaths).includes(h))) throw new Error('包含不支持或不可写入 MCP 的端');
  const targets = (harnesses ?? []).filter(h => harnessPath(harnessPaths, h)?.mcpFile);
  if (!targets.length) throw new Error('至少选择一个可写入 MCP 的端');
  if (targets.includes('dsh') && !DSH_MCP_KEY_RE.test(key)) throw new Error('DSH 原生的 MCP key 只能包含字母、数字、下划线和短横线，最长 32 位');
  if (targets.includes('pi') && !PI_MCP_KEY_RE.test(key)) throw new Error('Pi 的 MCP key 只能包含字母、数字、下划线和短横线');
  const { rows } = await listMcp(harnessPaths);
  const row = rows.find(item => item.key === key);
  if (mode === 'edit') {
    if (targets.length !== 1 || !row?.harnesses[targets[0]]) throw new Error('编辑只能修改一个已有该 MCP 的端');
  } else {
    const taken = targets.filter(h => row?.harnesses[h]);
    if (taken.length) throw new Error(`「${key}」在 ${taken.map(h => harnessMeta(harnessPaths, h)?.label ?? h).join('、')} 已存在，请用编辑修改`);
  }
  const steps = [];
  for (const harnessId of targets) {
    const kind = harnessKind(harnessPaths, harnessId);
    const hasDirect = Boolean(configs && Object.hasOwn(configs, harnessId) && configs[harnessId] !== undefined);
    const nextConfig = hasDirect
      ? validateDirectMcpConfig(kind, key, configs[harnessId])
      : render(kind, normalizeSpec(specs?.[harnessId] ?? spec), row?.harnesses[harnessId]?.raw);
    const result = await writeServer(harnessPath(harnessPaths, harnessId), key, nextConfig);
    steps.push({
      harness: harnessId,
      status: 'ok',
      detail: `${result.action === 'add' ? '新增' : result.action === 'update' ? '更新' : '无变更'} ${result.filePath} → ${key}`,
    });
  }
  return { steps };
}
