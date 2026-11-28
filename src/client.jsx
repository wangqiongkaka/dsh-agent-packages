import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { ENDPOINT, HARNESS_IDS, HEADER_KEY, PLUGIN_ID } from './shared.mjs';
import { ConfirmBar, IconButton, LogPanel } from './client-ui.jsx';
import { SkillsView } from './client-skills.jsx';
import { McpView, newMcpForm } from './client-mcp.jsx';
import { PluginsView } from './client-plugins.jsx';
import { HooksView, newHookForm } from './client-hooks.jsx';
import { RulesView } from './client-rules.jsx';
import styles from './client.css';

export const name = `${PLUGIN_ID}-client`;
export const inject = ['slots', 'locale'];

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(PLUGIN_ID, {
    'zh-CN': { title: 'Skills & MCP' },
    'en-US': { title: 'Skills & MCP' },
  }));
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: PLUGIN_ID,
    order: 28,
    label: () => 'Skills & MCP',
    locale: PLUGIN_ID,
  }, PackagesPage)));
}

async function apiRequest(input, key) {
  let response;
  try {
    response = await fetch(ENDPOINT, input
      ? { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', [HEADER_KEY]: key }, body: JSON.stringify(input) }
      : { cache: 'no-store' });
  } catch {
    throw new Error('无法连接插件后台，请确认 DSH 正在运行后重试');
  }
  let data;
  try { data = await response.json(); } catch { throw new Error('插件后台尚未就绪，请稍后重试'); }
  if (!response.ok) {
    const error = new Error(data.error ?? `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}

// 数量按所选的端统计：任一所选端有该条目就算
const inPicked = picked => row => picked.some(h => row.harnesses[h]);
const TABS = [
  { id: 'skills', label: 'Skills', count: (s, p) => s.skills.rows.filter(inPicked(p)).length, attention: () => 0 },
  { id: 'mcp', label: 'MCP', count: (s, p) => s.mcp.rows.filter(inPicked(p)).length, attention: () => 0 },
  { id: 'hooks', label: 'Hooks', count: (s, p) => p.reduce((sum, h) => sum + (s.hooks[h]?.length ?? 0), 0), attention: () => 0 },
  { id: 'plugins', label: '插件', count: (s, p) => s.plugins.plugins.filter(row => !row.builtin && inPicked(p)(row)).length, attention: () => 0 },
  { id: 'rules', label: '规则', count: s => s.instructions.snippets.length, attention: s => HARNESS_IDS.filter(h => ['modified', 'missing', 'symlink'].includes(s.instructions.harnesses[h].status)).length },
];

// 工具栏下拉：原生 <details>，点页面别处或按 Esc 收起
function Dropdown({ label, title, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const close = event => {
      if (ref.current?.open && (event.key === 'Escape' || (event.type === 'mousedown' && !ref.current.contains(event.target)))) ref.current.open = false;
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);
  return (
    <details ref={ref} className="ap-paths">
      <summary className="ap-paths-btn" title={title}>{label}</summary>
      {children}
    </details>
  );
}

// 规则视图：只列各端指令文件与片段存储位置
function PathsMenu({ items }) {
  return (
    <Dropdown label="本机路径">
      <ul className="ap-paths-list" aria-label="本机路径">
        {items.map(item => (
          <li key={item.key}>
            <b>{item.title}</b>
            <span className={item.mono ? 'ap-mono' : ''}>{item.value}</span>
          </li>
        ))}
      </ul>
    </Dropdown>
  );
}

// Skills / MCP / 插件：选择查看哪些端。点端名只看该端，勾选框加入对比；至少保留一个端
function HarnessPicker({ items, picked, onChange }) {
  const all = picked.length === HARNESS_IDS.length;
  const label = all ? '全部端' : picked.length === 1 ? items.find(item => item.key === picked[0])?.title : `${picked.length} 端对比`;
  const toggle = id => {
    const next = HARNESS_IDS.filter(h => (h === id ? !picked.includes(h) : picked.includes(h)));
    if (next.length) onChange(next);
  };
  return (
    <Dropdown label={label} title="选择要查看的端">
      <ul className="ap-paths-list ap-pick-list" aria-label="选择要查看的端">
        <li>
          <label className="ap-pick">
            <input type="checkbox" checked={all} onChange={() => onChange(all ? [DEFAULT_PICK] : [...HARNESS_IDS])} />
            <b>全部</b>
          </label>
        </li>
        {items.map(item => {
          const checked = picked.includes(item.key);
          return (
            <li key={item.key} className={checked ? 'is-picked' : ''}>
              <input type="checkbox" aria-label={`对比 ${item.title}`} checked={checked} disabled={checked && picked.length === 1} onChange={() => toggle(item.key)} />
              <button type="button" className="ap-pick-only" title={`只看 ${item.title}`} onClick={() => onChange([item.key])}>
                <b>{item.title}</b>
                <span className={item.mono ? 'ap-mono' : ''}>{item.value}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Dropdown>
  );
}

const DEFAULT_PICK = 'claude-code';
const PICK_KEY = 'dsh-agent-packages:harnesses';
function loadPicked() {
  try {
    const saved = JSON.parse(localStorage.getItem(PICK_KEY));
    const ids = Array.isArray(saved) ? HARNESS_IDS.filter(h => saved.includes(h)) : [];
    if (ids.length) return ids;
  } catch { /* 存储不可用时用默认 */ }
  return [DEFAULT_PICK];
}

// 本视图读写的各端目录、配置文件或命令
function harnessStrip(state, tab) {
  const items = state.harnesses.map(h => ({
    key: h.id,
    title: h.label,
    value: tab === 'skills' ? h.skillsDir
      : tab === 'mcp' ? (h.mcpFile ? `${h.mcpFile}${h.mcpReadOnly ? '（只读）' : ''}` : '没有 MCP 配置文件')
        : tab === 'plugins' ? (h.supportsPlugins ? `${h.command} plugin` : '没有插件机制')
          : tab === 'hooks' ? (h.hooksFile || '没有 hooks 机制')
          : h.instructionsFile,
    mono: tab === 'mcp' ? Boolean(h.mcpFile) : tab === 'plugins' ? h.supportsPlugins : tab === 'hooks' ? Boolean(h.hooksFile) : true,
  }));
  if (tab === 'rules') items.push({ key: 'store', title: '片段存储', value: state.instructions.snippetsFile, mono: true });
  return items;
}

export function PackagesPage() {
  const [state, setState] = useState(null);
  const [sessionKey, setSessionKey] = useState('');
  const [tab, setTab] = useState('skills');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingKey, setPendingKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeWarn, setNoticeWarn] = useState(false);
  const [log, setLog] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [expanded, setExpanded] = useState({});
  // 所选的端记在本机浏览器里，下次打开沿用
  const [picked, setPicked] = useState(loadPicked);
  const [mcpForm, setMcpForm] = useState(null);
  const [hookForm, setHookForm] = useState(null);
  const [ruleDrafts, setRuleDrafts] = useState({});
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    try { localStorage.setItem(PICK_KEY, JSON.stringify(picked)); } catch { /* 存储不可用时只在本次生效 */ }
  }, [picked]);

  // 成功提示 3 秒后自动消失；失败或需要核对的警示提示保留到手动关闭
  useEffect(() => {
    if (!notice || noticeWarn) return undefined;
    const timer = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(timer);
  }, [notice, noticeWarn]);

  useEffect(() => {
    let active = true;
    void apiRequest()
      .then(data => {
        if (!active) return;
        setSessionKey(data.key);
        setState(data);
      })
      .catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [reloadTick]);

  // 服务端热重载后会换会话令牌：静默拉取新令牌并重试一次
  async function post(payload) {
    try {
      return await apiRequest(payload, sessionKey);
    } catch (cause) {
      if (cause?.status !== 403) throw cause;
      const refreshed = await apiRequest();
      setSessionKey(refreshed.key);
      setState(refreshed);
      return apiRequest(payload, refreshed.key);
    }
  }

  // 返回执行结果；always：结果 ok=false 也回调（如规则已保存但某端写入失败）；inline：HTTP 错误交给调用方在表单内显示
  async function run(payload, key = '', onSuccess, { always = false, inline = false } = {}) {
    if (!sessionKey) return null;
    const originTab = tab;
    setBusy(true);
    setPendingKey(key);
    setError('');
    setNotice('');
    try {
      const result = await post(payload);
      if (result.state) setState(result.state);
      if (result.message) {
        setNotice(result.message);
        setNoticeWarn(result.ok === false || Boolean(result.warn));
      }
      setLog(prev => (result.steps?.length
        ? { id: (prev?.id ?? 0) + 1, tab: originTab, steps: result.steps }
        : (prev?.tab === originTab ? null : prev)));
      if (onSuccess && (always || result.ok !== false)) onSuccess(result);
      return result;
    } catch (cause) {
      if (!inline) setError(cause.message);
      return { ok: false, error: cause.message };
    } finally {
      setBusy(false);
      setPendingKey('');
    }
  }

  async function refresh() {
    setError('');
    try {
      setState(await apiRequest());
    } catch (cause) {
      setError(cause.message);
    }
  }

  function switchTab(next) {
    if (next === tab) return;
    setTab(next);
    setSearch('');
    setNotice('');
    setError('');
    setConfirm(null);
  }

  const ctx = {
    state,
    busy,
    pendingKey,
    search,
    picked,
    log: log?.tab === tab ? log : null,
    refresh,
    run,
    request: post,
    fail: message => setError(message),
    ask: (rowKey, text, button, exec) => {
      setConfirm({ rowKey, text, button, exec });
    },
    confirmFor: rowKey => (confirm?.rowKey === rowKey ? (
      <ConfirmBar
        confirm={confirm}
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const { exec } = confirm;
          setConfirm(null);
          void exec();
        }}
      />
    ) : null),
    expanded,
    toggleExpanded: key => setExpanded(prev => ({ ...prev, [key]: !prev[key] })),
  };

  const rulesDirty = Object.keys(ruleDrafts).length > 0;

  return (
    <main className="ap" aria-label="Skills、MCP、插件与规则统一管理">
      <style>{styles}</style>

      {state && (
        <nav className="ap-tabs" aria-label="管理视图">
          <div className="ap-tablist" role="tablist" aria-label="管理视图">
            {TABS.map(item => {
              const attention = item.attention(state);
              return (
                <button key={item.id} type="button" role="tab" className="ap-tab" aria-selected={tab === item.id} onClick={() => switchTab(item.id)}>
                  {item.label}
                  <span className="ap-tab-count">{item.count(state, picked)}</span>
                  {attention > 0 && (
                    <span className="ap-tab-attn" title={item.id === 'rules' ? `${attention} 端待同步` : `${attention} 项需处理`}>
                      {attention}<span className="ap-tab-attn-text">{item.id === 'rules' ? ' 待同步' : ' 需处理'}</span>
                    </span>
                  )}
                  {item.id === 'rules' && rulesDirty && <span className="ap-tab-dot" title="有未保存修改"><span className="ap-sr-only">（未保存）</span></span>}
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {error && (
        <div className="ap-banner-error" role="alert">
          <span>{error}</span>
          {!state && <Button variant="outline" onClick={() => setReloadTick(v => v + 1)}>重试</Button>}
        </div>
      )}
      {notice && (
        <div className={`ap-banner-notice ${noticeWarn ? 'is-warn' : ''}`.trim()} role="status">
          <span>{notice}</span>
          <IconButton icon="close" label="关闭提示" onClick={() => setNotice('')} />
        </div>
      )}

      {!state ? (
        <p className="ap-help" role="status">{error ? '请检查插件后台状态。' : '正在读取 4 端本机配置…'}</p>
      ) : (
        <>
          <div className="ap-toolbar">
            {tab !== 'rules' && (
              <div className="ap-filters">
                <input type="search" aria-label="搜索名称" className="ap-input ap-search" placeholder="搜索名称" value={search} onChange={e => setSearch(e.target.value)} />
              </div>
            )}
            <div className="ap-actions ap-toolbar-actions">
              {tab === 'rules' ? <PathsMenu items={harnessStrip(state, tab)} /> : <HarnessPicker items={harnessStrip(state, tab)} picked={picked} onChange={setPicked} />}
              {tab !== 'rules' && <Button variant="outline" disabled={busy} title="重新读取 4 端本机配置" onClick={() => void refresh()}>刷新</Button>}
              {tab === 'mcp' && <Button variant="primary" disabled={busy || Boolean(mcpForm)} onClick={() => setMcpForm(newMcpForm(state, picked))}>添加 MCP</Button>}
              {tab === 'hooks' && <Button variant="primary" disabled={busy || Boolean(hookForm)} onClick={() => setHookForm(newHookForm(picked))}>添加 Hook</Button>}
              {tab === 'rules' && (
                <Button variant="primary" disabled={busy || Boolean(ruleDrafts.__new__)} onClick={() => setRuleDrafts(prev => ({ ...prev, __new__: { title: '', content: '' } }))}>新建片段</Button>
              )}
            </div>
          </div>
          {tab === 'skills' && <SkillsView ctx={ctx} />}
          {tab === 'mcp' && <McpView ctx={ctx} form={mcpForm} setForm={setMcpForm} />}
          {tab === 'hooks' && <HooksView ctx={ctx} form={hookForm} setForm={setHookForm} />}
          {tab === 'plugins' && <PluginsView ctx={ctx} />}
          {tab === 'rules' && <RulesView ctx={ctx} drafts={ruleDrafts} setDrafts={setRuleDrafts} />}

          {log?.tab === tab && <LogPanel log={log} onClear={() => setLog(null)} />}
        </>
      )}
    </main>
  );
}
