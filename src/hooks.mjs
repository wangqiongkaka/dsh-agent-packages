import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { harnessPath, harnessIds, harnessKind, HARNESS_META } from './shared.mjs';
import { readPluginState } from './plugins.mjs';
import { readJsonConfig } from './config-editors.mjs';
import { writeFileAtomic } from './store.mjs';

// 各端的 hooks：用户级配置文件 + 各端已启用插件自带的 hooks；不跨端对比（各端事件名与命令都不同）。
// 只有用户级配置可以增删改，插件自带的只读（写进插件目录会在插件更新时丢失）

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

const isObj = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// hooks 文件可能是 { hooks: { 事件: [...] } }，也可能直接是 { 事件: [...] }
const eventsOf = data => (isObj(data?.hooks) ? data.hooks : data);

function describe(hook) {
  if (typeof hook.command === 'string') return hook.command;
  if (hook.type === 'mcp_tool') return `MCP 工具 ${hook.server ?? ''} · ${hook.tool ?? ''}`.trim();
  if (typeof hook.prompt === 'string') return hook.prompt;
  return JSON.stringify(hook);
}

// 事件 → 列表；列表项是 { matcher, hooks: [...] } 分组，或者直接是一条 hook（Antigravity 常见写法）
// editable 时每条带上 ref（agy 来源组、事件、列表序号、组内序号；直接写的一条 hook 组内序号为 -1），供增删改定位
export function flattenHooks(events, base, { editable = false, group = null } = {}) {
  const out = [];
  if (!isObj(events)) return out;
  for (const [event, list] of Object.entries(events)) {
    if (!Array.isArray(list)) continue;
    for (const [gi, entry] of list.entries()) {
      if (!isObj(entry)) continue;
      const items = Array.isArray(entry.hooks) ? entry.hooks : [entry];
      for (const [hi, hook] of items.entries()) {
        if (!isObj(hook)) continue;
        out.push({
          ...base,
          editable,
          ...(editable ? { ref: { group, event, gi, hi: Array.isArray(entry.hooks) ? hi : -1 } } : {}),
          event,
          matcher: typeof entry.matcher === 'string' ? entry.matcher : '',
          type: typeof hook.type === 'string' ? hook.type : 'command',
          command: describe(hook),
          timeout: Number.isFinite(hook.timeout) ? hook.timeout : null,
        });
      }
    }
  }
  return out;
}

// 插件的 hooks 来源：清单里的 hooks 字段（文件路径、路径数组或直接写在清单里），没有时用默认文件
async function pluginHookSources(dir, manifests, defaults) {
  for (const rel of manifests) {
    const declared = (await readJson(join(dir, ...rel)))?.hooks;
    if (declared == null) continue;
    if (isObj(declared)) return [{ data: declared, file: join(dir, ...rel) }];
    const files = (Array.isArray(declared) ? declared : [declared]).filter(item => typeof item === 'string').map(item => resolve(dir, item));
    const sources = [];
    for (const file of files) {
      const data = await readJson(file);
      if (data) sources.push({ data, file });
    }
    return sources;
  }
  const sources = [];
  for (const rel of defaults) {
    const data = await readJson(join(dir, rel));
    if (data) sources.push({ data, file: join(dir, rel) });
  }
  return sources;
}

// shortcut: Antigravity 插件的 hooks 位置按根目录 hooks.json 与 hooks/hooks.json 推断，agy 文档明确后再校准
const PLUGIN_MANIFESTS = {
  'claude-code': [['.claude-plugin', 'plugin.json']],
  codex: [['.codex-plugin', 'plugin.json'], ['.claude-plugin', 'plugin.json']],
  antigravity: [['plugin.json']],
};
const PLUGIN_DEFAULTS = {
  'claude-code': ['hooks/hooks.json'],
  codex: ['hooks/hooks.json'],
  antigravity: ['hooks.json', 'hooks/hooks.json'],
};

// 各端用户级 hooks 文件；DSH 原生由官方桥接插件 @deepseek-ai/dsh-hooks-claude-code 读 <DSH_HOME>/hooks.json（Claude Code 格式，启动时读一次）
export function hooksFiles(harnessPaths) {
  const files = {
    codex: join(dirname(harnessPaths.codex.mcpFile), 'hooks.json'),
    'claude-code': join(harnessPaths['claude-code'].configDir, 'settings.json'),
    antigravity: join(dirname(harnessPaths.antigravity.pluginsDir), 'hooks.json'),
    dsh: join(harnessPaths.dshHome, 'hooks.json'),
  };
  for (const id of harnessIds(harnessPaths)) {
    if (harnessKind(harnessPaths, id) === 'codex') files[id] = join(harnessPath(harnessPaths, id).configDir, 'hooks.json');
    if (harnessKind(harnessPaths, id) === 'claude-code') files[id] = join(harnessPath(harnessPaths, id).configDir, 'settings.json');
  }
  return files;
}

// { 端: [{ event, matcher, type, command, timeout, source, file }] }
export async function listHooks(harnessPaths) {
  const files = hooksFiles(harnessPaths);
  const result = Object.fromEntries(harnessIds(harnessPaths).map(h => [h, []]));
  for (const id of harnessIds(harnessPaths).filter(id => id !== 'antigravity' && files[id])) {
    result[id].push(...flattenHooks(eventsOf(await readJson(files[id])), { source: '用户配置', file: files[id] }, { editable: true }));
  }
  // Antigravity 的 hooks.json 外层多一级来源名（如 coding-agents、impeccable）
  for (const [name, events] of Object.entries((result.antigravity ? await readJson(files.antigravity) : null) ?? {})) {
    if (isObj(events)) result.antigravity.push(...flattenHooks(eventsOf(events), { source: name, file: files.antigravity }, { editable: true, group: name }));
  }
  const state = await readPluginState(harnessPaths);
  for (const harnessId of Object.keys(state)) {
    for (const plugin of state[harnessId].plugins) {
      if (!plugin.enabled || !plugin.installPath) continue;
      for (const { data, file } of await pluginHookSources(plugin.installPath, PLUGIN_MANIFESTS[harnessKind(harnessPaths, harnessId)], PLUGIN_DEFAULTS[harnessKind(harnessPaths, harnessId)])) {
        result[harnessId].push(...flattenHooks(eventsOf(data), { source: `插件 ${plugin.name}`, file }));
      }
    }
  }
  return result;
}

// —— 增删改（只写用户级配置）——

export const HOOK_HARNESSES = ['codex', 'claude-code', 'antigravity', 'dsh'];
const EVENT_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
const GROUP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const label = h => HARNESS_META[h]?.label ?? h;

// 读出该端配置文件与其中的「事件 → 列表」容器；文件损坏时 readJsonConfig 抛错，绝不覆盖
async function openHooks(harnessPaths, harness, group) {
  const file = hooksFiles(harnessPaths)[harness];
  if (!harnessIds(harnessPaths).includes(harness) || !file) throw new Error(`${label(harness)} 没有可写入的 hooks 配置`);
  const { data } = await readJsonConfig(file);
  let events;
  if (harness === 'antigravity') {
    if (!GROUP_RE.test(String(group ?? ''))) throw new Error('来源名只能包含字母、数字、点、下划线和短横线');
    if (!isObj(data[group])) data[group] = {};
    events = isObj(data[group].hooks) ? data[group].hooks : data[group];
  } else {
    if (!isObj(data.hooks)) data.hooks = {};
    events = data.hooks;
  }
  return { file, data, events };
}

function cleanup(harness, data, events, event, group) {
  if (Array.isArray(events[event]) && !events[event].length) delete events[event];
  if (harness === 'antigravity' && !Object.keys(data[group]).length) delete data[group];
}

// 按 ref 找到原来那条，并核对页面看到的事件与命令，防止配置在别处被改过后误改
function locate(events, ref, expect) {
  const entry = events[ref?.event]?.[ref?.gi];
  const hook = ref?.hi === -1 ? entry : entry?.hooks?.[ref?.hi];
  if (!isObj(hook) || describe(hook) !== expect?.command) throw new Error('这条 hook 已在别处被修改或删除，请刷新后重试');
  return { entry, hook };
}

function detach(events, ref) {
  const list = events[ref.event];
  if (ref.hi === -1) list.splice(ref.gi, 1);
  else {
    list[ref.gi].hooks.splice(ref.hi, 1);
    if (!list[ref.gi].hooks.length) list.splice(ref.gi, 1);
  }
}

function normalizeHook(input) {
  const event = String(input?.event ?? '').trim();
  const matcher = String(input?.matcher ?? '').trim();
  const command = String(input?.command ?? '').trim();
  const timeout = input?.timeout === '' || input?.timeout == null ? null : Number(input.timeout);
  if (!EVENT_RE.test(event)) throw new Error('事件名只能包含字母、数字和下划线，并以字母开头，如 PreToolUse');
  if (!command) throw new Error('命令不能为空');
  if (timeout != null && !(Number.isInteger(timeout) && timeout > 0)) throw new Error('超时必须是正整数（秒）');
  return { event, matcher, command, timeout };
}

// 放进「事件 + 匹配规则」对应的分组；Antigravity 没有匹配规则时按它常见的写法直接放一条
function attach(harness, events, { event, matcher }, hook) {
  events[event] ??= [];
  const list = events[event];
  if (harness === 'antigravity' && !matcher) return void list.push(hook);
  const group = list.find(item => isObj(item) && Array.isArray(item.hooks) && (item.matcher ?? '') === matcher);
  if (group) group.hooks.push(hook);
  else list.push({ ...(matcher ? { matcher } : {}), hooks: [hook] });
}

// 新增（不带 ref）或修改（带 ref 与 expect）一条用户级 hook；修改时保留该条的其他字段（如 statusMessage）
export async function saveHook({ harnessPaths, harness, group, ref, expect, hook: input }) {
  const next = normalizeHook(input);
  const targetGroup = harness === 'antigravity' ? String(ref?.group ?? group ?? 'user').trim() : null;
  const { file, data, events } = await openHooks(harnessPaths, harness, targetGroup);
  let hook = { type: 'command' };
  if (ref) {
    const { entry, hook: old } = locate(events, ref, expect);
    const oldMatcher = typeof entry.matcher === 'string' ? entry.matcher : '';
    hook = { ...old };
    delete hook.matcher;
    if (ref.event === next.event && oldMatcher === next.matcher) {
      Object.assign(hook, { command: next.command });
      if (next.timeout == null) delete hook.timeout; else hook.timeout = next.timeout;
      if (ref.hi === -1) events[ref.event][ref.gi] = { ...hook, ...(oldMatcher ? { matcher: oldMatcher } : {}) };
      else entry.hooks[ref.hi] = hook;
      await writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');
      return { detail: `已修改 ${label(harness)} 的 ${next.event} hook（${file}）${harness === 'dsh' ? '，重启 DSH 后生效' : ''}` };
    }
    detach(events, ref);
    cleanup(harness, data, events, ref.event, targetGroup);
    if (harness === 'antigravity' && !isObj(data[targetGroup])) data[targetGroup] = {};
  }
  hook.command = next.command;
  if (next.timeout == null) delete hook.timeout; else hook.timeout = next.timeout;
  const container = harness === 'antigravity' ? (isObj(data[targetGroup].hooks) ? data[targetGroup].hooks : data[targetGroup]) : data.hooks;
  attach(harness, container, next, hook);
  await writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');
  return { detail: `已${ref ? '修改' : '新增'} ${label(harness)} 的 ${next.event} hook（${file}）${harness === 'dsh' ? '，重启 DSH 后生效' : ''}` };
}

export async function removeHook({ harnessPaths, harness, ref, expect }) {
  const group = harness === 'antigravity' ? ref?.group : null;
  const { file, data, events } = await openHooks(harnessPaths, harness, group);
  locate(events, ref, expect);
  detach(events, ref);
  cleanup(harness, data, events, ref.event, group);
  await writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');
  return { detail: `已删除 ${label(harness)} 的 ${ref.event} hook（${file}）${harness === 'dsh' ? '，重启 DSH 后生效' : ''}` };
}
