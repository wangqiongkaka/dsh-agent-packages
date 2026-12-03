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
import { DSH_MCP_KEY_RE, harnessPath, harnessIds, harnessMeta, harnessKind, isPlainObject } from './shared.mjs';
import { renderMcpForHarness as render } from './mcp-render.mjs';

export const MCP_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;

export function mcpHarnesses(harnessPaths) {
  return harnessIds(harnessPaths).filter(h => harnessPath(harnessPaths, h)?.mcpFile);
}

// DSH 原生：每台服务器是 cordis.patch.yml 里一条 @deepseek-ai/dsh-mcp-client 插件配置，key 取 serverName。
// !!js 标签（如 !!js process.env.TOKEN）读出为文本 "!!js …"，写回时还原为标签，不执行
const DSH_MCP = '@deepseek-ai/dsh-mcp-client';
const JS_TAG = {
  tag: 'tag:yaml.org,2002:js',
  resolve: source => `!!js ${source}`,
  identify: () => false,
  stringify: item => String(item.value).replace(/^!!js /, ''),
};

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

// 补丁顶层是操作列表，每个 `- insert:` 下的条目里挑出 dsh-mcp-client
function dshEntries(doc) {
  const found = [];
  if (!isSeq(doc?.contents)) return found;
  for (const op of doc.contents.items) {
    const insert = isMap(op) ? op.get('insert') : null;
    if (!isSeq(insert)) continue;
    for (const entry of insert.items) {
      if (isMap(entry) && entry.get('name') === DSH_MCP && typeof entry.getIn(['config', 'serverName']) === 'string') found.push({ op, insert, entry });
    }
  }
  return found;
}

export async function readDshMcpServers(file) {
  const doc = await readDshDoc(file);
  const servers = {};
  for (const { entry } of dshEntries(doc)) {
    const { serverName, transport, ...raw } = entry.get('config').toJS(doc);
    // streamable-http 用 url，stdio 用 command；transport 不进对比字段
    servers[serverName] = transport === 'streamable-http' ? { ...raw, url: raw.url ?? '' } : raw;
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
    const hit = dshEntries(docs.get(file)).find(({ entry }) => entry.getIn(['config', 'serverName']) === key);
    if (!hit) continue;
    hit.entry.set('config', dshNode(docs.get(file), value));
    await writeFileAtomic(file, docs.get(file).toString());
    return { action: 'update', filePath: file };
  }
  const file = target.mcpFile;
  const doc = docs.get(file) ?? parseDocument('', { customTags: [JS_TAG] });
  if (doc.contents == null) doc.contents = doc.createNode([]);
  if (!isSeq(doc.contents)) throw new Error(`${file} 顶层不是补丁列表，无法写入`);
  // 条目 id 在两层补丁里都不重复
  const ids = new Set([...docs.values()].flatMap(d => (isSeq(d?.contents) ? d.contents.items : []))
    .flatMap(op => (isMap(op) && isSeq(op.get('insert')) ? op.get('insert').items : []))
    .map(entry => (isMap(entry) ? entry.get('id') : undefined)));
  let id = `mcp-${key}`;
  for (let n = 2; ids.has(id); n++) id = `mcp-${key}-${n}`;
  const entry = { id, name: DSH_MCP, config: value };
  const [existing] = dshEntries(doc);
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
    if (!hits.length) continue;
    for (const { op, insert, entry } of hits) {
      removeItem(insert, entry);
      if (!insert.items.length && doc.contents.items.includes(op)) removeItem(doc.contents, op);
    }
    await writeFileAtomic(file, doc.toString());
    changed.push(file);
  }
  return changed;
}

async function readServers(target) {
  if (target.mcpFormat === 'yaml-dsh') {
    // 全局补丁在前、profile 补丁在后；同名时后者覆盖（DSH 本身会让后加载的同名服务器报错）
    const merged = {};
    for (const file of target.mcpReadFiles) Object.assign(merged, await readDshMcpServers(file));
    return merged;
  }
  return target.mcpFormat === 'toml' ? readCodexMcpServers(target.mcpFile) : readJsonMcpServers(target.mcpFile);
}

// 某端原始配置 → 统一定义；"${KEY}"、DSH 的 "!!js process.env.KEY"（可带 ?? ''）与 Codex env_vars 视为宿主机环境变量引用
export function specFromRaw(raw = {}) {
  const env = {};
  const envRefs = Array.isArray(raw.env_vars) ? raw.env_vars.map(String) : [];
  if (isPlainObject(raw.env)) {
    for (const [key, value] of Object.entries(raw.env)) {
      const ref = /^(?:\$\{([A-Za-z_][A-Za-z0-9_]*)\}|!!js process\.env\.([A-Za-z_][A-Za-z0-9_]*)(?: \?\? '')?)$/.exec(String(value));
      if (ref && (ref[1] ?? ref[2]) === key) envRefs.push(key);
      else if (typeof value === 'string') env[key] = value;
    }
  }
  const headers = {};
  for (const source of [raw.headers, raw.http_headers]) {
    if (!isPlainObject(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined && value !== null && typeof value !== 'object') headers[key] = String(value);
    }
  }
  return {
    transport: raw.url ? 'http' : 'stdio',
    command: typeof raw.command === 'string' ? raw.command : '',
    args: Array.isArray(raw.args) ? raw.args.map(String) : [],
    url: typeof raw.url === 'string' ? raw.url : '',
    env,
    envRefs: [...new Set(envRefs)].sort(),
    headers,
  };
}

// 一致性只比较变量名，不比较变量值：同一个变量按端取不同的值（如 HINDSIGHT_MCP_HARNESS）是有意为之
const specKey = spec => JSON.stringify({
  ...spec,
  env: Object.keys(spec.env).sort(),
  headers: Object.fromEntries(Object.entries(spec.headers).sort()),
});

export async function listMcp(harnessPaths) {
  const rows = new Map();
  const errors = {};
  for (const harnessId of mcpHarnesses(harnessPaths)) {
    let servers = {};
    try { servers = await readServers(harnessPath(harnessPaths, harnessId)); } catch (error) {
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
// add：写入所选的多端，key 在其中任一端已存在就拒绝（避免覆盖）；specs 可按端给出各自的定义（同一变量各端取不同的值）
// edit：只改一个已有该 key 的端，保留该端原有的未建模字段
export async function saveMcp({ harnessPaths, key, spec, specs = {}, harnesses, mode = 'add' }) {
  if (!MCP_KEY_RE.test(String(key ?? ''))) throw new Error('MCP key 只能包含字母、数字、点、下划线、@ 和短横线，且以字母或数字开头');
  const targets = (harnesses ?? []).filter(h => harnessPath(harnessPaths, h)?.mcpFile);
  if (!targets.length) throw new Error('至少选择一个可写入 MCP 的端');
  if (targets.includes('dsh') && !DSH_MCP_KEY_RE.test(key)) throw new Error('DSH 原生的 MCP key 只能包含字母、数字、下划线和短横线，最长 32 位');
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
    const normalized = normalizeSpec(specs?.[harnessId] ?? spec);
    const result = await writeServer(harnessPath(harnessPaths, harnessId), key, render(harnessKind(harnessPaths, harnessId), normalized, row?.harnesses[harnessId]?.raw));
    steps.push({
      harness: harnessId,
      status: 'ok',
      detail: `${result.action === 'add' ? '新增' : result.action === 'update' ? '更新' : '无变更'} ${result.filePath} → ${key}`,
    });
  }
  return { steps };
}
