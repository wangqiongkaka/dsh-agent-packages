import {
  readCodexMcpServers,
  readJsonMcpServers,
  removeCodexMcpServer,
  removeJsonMcpServer,
  upsertCodexMcpServer,
  upsertJsonMcpServer,
} from './config-editors.mjs';
import { readFile } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import { HARNESS_IDS, HARNESS_META } from './shared.mjs';
import { renderMcpForHarness as render } from './mcp-render.mjs';

export const MCP_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;

export function mcpHarnesses(harnessPaths) {
  return HARNESS_IDS.filter(h => harnessPaths[h]?.mcpFile);
}

// 可读的端：有 MCP 配置文件的端，加上 DSH 原生（只读，配置在 cordis.patch.yml）
function readableHarnesses(harnessPaths) {
  return HARNESS_IDS.filter(h => harnessPaths[h]?.mcpFile || harnessPaths[h]?.mcpReadFiles?.length);
}

// DSH 原生：每台服务器是 cordis.patch.yml 里一条 @deepseek-ai/dsh-mcp-client 插件配置，key 取 serverName。
// !!js 标签（如 !!js process.env.TOKEN）按原文保留为文本，不执行
const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: source => `!!js ${source}` };
export async function readDshMcpServers(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
  let ops;
  try { ops = parseYaml(text, { customTags: [JS_TAG] }); } catch (error) {
    throw new Error(`解析 ${file} 失败：${error.message}`);
  }
  const servers = {};
  for (const op of Array.isArray(ops) ? ops : []) {
    for (const entry of Array.isArray(op?.insert) ? op.insert : []) {
      const config = entry?.config;
      if (entry?.name !== '@deepseek-ai/dsh-mcp-client' || typeof config?.serverName !== 'string') continue;
      const { serverName, transport, ...raw } = config;
      // streamable-http 用 url，stdio 用 command；transport 不进对比字段
      servers[serverName] = transport === 'streamable-http' ? { ...raw, url: raw.url ?? '' } : raw;
    }
  }
  return servers;
}

async function readServers(target) {
  if (!target.mcpFile) {
    // 全局补丁在前、profile 补丁在后；同名时后者覆盖（DSH 本身会让后加载的同名服务器报错）
    const merged = {};
    for (const file of target.mcpReadFiles) Object.assign(merged, await readDshMcpServers(file));
    return merged;
  }
  return target.mcpFormat === 'toml' ? readCodexMcpServers(target.mcpFile) : readJsonMcpServers(target.mcpFile);
}

// 某端原始配置 → 统一定义；"${KEY}" 与 Codex env_vars 视为宿主机环境变量引用
export function specFromRaw(raw = {}) {
  const env = {};
  const envRefs = Array.isArray(raw.env_vars) ? raw.env_vars.map(String) : [];
  if (raw.env && typeof raw.env === 'object') {
    for (const [key, value] of Object.entries(raw.env)) {
      const ref = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(String(value));
      if (ref && ref[1] === key) envRefs.push(key);
      else if (typeof value === 'string') env[key] = value;
    }
  }
  return {
    transport: raw.url ? 'http' : 'stdio',
    command: typeof raw.command === 'string' ? raw.command : '',
    args: Array.isArray(raw.args) ? raw.args.map(String) : [],
    url: typeof raw.url === 'string' ? raw.url : '',
    env,
    envRefs: [...new Set(envRefs)].sort(),
    headers: { ...(raw.headers ?? {}), ...(raw.http_headers ?? {}) },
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
  for (const harnessId of readableHarnesses(harnessPaths)) {
    let servers = {};
    try { servers = await readServers(harnessPaths[harnessId]); } catch (error) {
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
  return target.mcpFormat === 'toml'
    ? upsertCodexMcpServer(target.mcpFile, key, config)
    : upsertJsonMcpServer(target.mcpFile, key, config);
}

// 从某端配置移除这个 key；页面不提供跨端同步，写入只走「添加 / 编辑」表单
export async function removeMcp({ harnessPaths, key, harness }) {
  if (!MCP_KEY_RE.test(String(key ?? ''))) throw new Error(`MCP key 不合法：${key}`);
  const target = harnessPaths[harness];
  const label = HARNESS_META[harness]?.label ?? harness;
  if (!target?.mcpFile) throw new Error(`${label} 没有可写入的 MCP 配置文件`);
  const { rows } = await listMcp(harnessPaths);
  if (!rows.find(item => item.key === key)?.harnesses[harness]) return { detail: `${label} 没有「${key}」，无需操作` };
  if (target.mcpFormat === 'toml') await removeCodexMcpServer(target.mcpFile, key);
  else await removeJsonMcpServer(target.mcpFile, key);
  return { detail: `已从 ${target.mcpFile} 移除「${key}」` };
}

function normalizeSpec(spec) {
  return {
    transport: spec?.transport === 'http' ? 'http' : 'stdio',
    command: String(spec?.command ?? '').trim(),
    args: Array.isArray(spec?.args) ? spec.args.map(String).filter(arg => arg !== '') : [],
    url: String(spec?.url ?? '').trim(),
    env: Object.fromEntries(Object.entries(spec?.env ?? {}).filter(([k, v]) => k.trim() && typeof v === 'string' && v !== '')),
    envRefs: (spec?.envRefs ?? []).map(String).filter(Boolean),
    headers: spec?.headers ?? {},
  };
}

// 手工添加 / 编辑，页面不做跨端同步：
// add：写入所选的多端，key 在其中任一端已存在就拒绝（避免覆盖）；specs 可按端给出各自的定义（同一变量各端取不同的值）
// edit：只改一个已有该 key 的端，保留该端原有的未建模字段
export async function saveMcp({ harnessPaths, key, spec, specs = {}, harnesses, mode = 'add' }) {
  if (!MCP_KEY_RE.test(String(key ?? ''))) throw new Error('MCP key 只能包含字母、数字、点、下划线、@ 和短横线，且以字母或数字开头');
  const targets = (harnesses ?? []).filter(h => harnessPaths[h]?.mcpFile);
  if (!targets.length) throw new Error('至少选择一个可写入 MCP 的端');
  const { rows } = await listMcp(harnessPaths);
  const row = rows.find(item => item.key === key);
  if (mode === 'edit') {
    if (targets.length !== 1 || !row?.harnesses[targets[0]]) throw new Error('编辑只能修改一个已有该 MCP 的端');
  } else {
    const taken = targets.filter(h => row?.harnesses[h]);
    if (taken.length) throw new Error(`「${key}」在 ${taken.map(h => HARNESS_META[h]?.label ?? h).join('、')} 已存在，请用编辑修改`);
  }
  const steps = [];
  for (const harnessId of targets) {
    const normalized = normalizeSpec(specs?.[harnessId] ?? spec);
    const result = await writeServer(harnessPaths[harnessId], key, render(harnessId, normalized, row?.harnesses[harnessId]?.raw));
    steps.push({
      harness: harnessId,
      status: 'ok',
      detail: `${result.action === 'add' ? '新增' : result.action === 'update' ? '更新' : '无变更'} ${harnessPaths[harnessId].mcpFile} → ${key}`,
    });
  }
  return { steps };
}
