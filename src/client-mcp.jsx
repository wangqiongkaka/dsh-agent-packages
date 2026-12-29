import { harnessKind } from './client-harnesses.mjs';
import { useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { DSH_MCP_KEY_RE, PI_MCP_KEY_RE } from './shared.mjs';
import { formatMcpPreview, parseMcpPreviewText, renderMcpForHarness } from './mcp-render.mjs';
import { HARNESS_IDS, IconButton, Matrix, MatrixGroup, RowToggle, ToggleCells, harnessLabel } from './client-ui.jsx';

const TRANSPORT_OPTIONS = [
  { value: 'stdio', label: 'Stdio（本地命令）' },
  { value: 'http', label: 'HTTP（远程地址）' },
];

function specSummary(spec) {
  if (!spec) return '没有';
  return spec.transport === 'http' ? spec.url : [spec.command, ...spec.args].join(' ');
}

// 某变量在某端的值：具体值、''（引用宿主机变量）或 undefined（该端没有这个变量）
const envValue = (spec, key) => (key in spec.env ? spec.env[key] : spec.envRefs.includes(key) ? '' : undefined);

// 表单底稿：添加时 spec 为空；编辑时是被编辑那一端的配置，row 用来取该端原有的未建模字段做预览
function draftFromSpec(key, spec, harnesses, { baseHarness = '', row = null } = {}) {
  const envRows = [...Object.keys(spec?.env ?? {}), ...(spec?.envRefs ?? [])].map(k => ({ key: k, value: envValue(spec, k) }));
  return {
    key,
    transport: spec?.transport || 'stdio',
    command: spec?.command || '',
    argsText: (spec?.args ?? []).join(' '),
    url: spec?.url || '',
    // 表单不编辑 headers，原样带回，避免编辑 / 添加到其他端时丢掉鉴权头
    headers: spec?.headers ?? {},
    envRows: envRows.length ? envRows : [{ key: '', value: '' }],
    harnesses,
    baseHarness,
    row,
  };
}

// harnessId 给出时按该端解析「按端不同」的变量；新勾选、还没填的端沿用共用值
function specFromDraft(draft, harnessId) {
  const env = {};
  const envRefs = [];
  for (const item of draft.envRows) {
    const k = item.key.trim();
    if (!k) continue;
    const value = item.perHarness ? (item.perHarness[harnessId] ?? item.value) : item.value;
    if (value === '') envRefs.push(k);
    else env[k] = value;
  }
  return { transport: draft.transport, command: draft.command, args: draft.argsText.split(/\s+/).filter(Boolean), url: draft.url, env, envRefs, headers: draft.headers };
}

function McpForm({ ctx, initial, editing, onClose }) {
  const { state, busy, run, pendingKey } = ctx;
  const [draft, setDraft] = useState(initial);
  // rawTexts：右侧文本区直改内容；extraOverrides：经右侧编辑更新或删除后的未建模字段（含空对象）
  const [rawTexts, setRawTexts] = useState({});
  const [extraOverrides, setExtraOverrides] = useState({});
  const set = patch => {
    if (!('harnesses' in patch && Object.keys(patch).length === 1)) setRawTexts({});
    setDraft(prev => ({ ...prev, ...patch }));
  };
  const setEnv = (index, patch) => set({ envRows: draft.envRows.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
  // 切到「按端不同」时各端先填入共用值；切回时取第一个端的值作为共用值
  const toggleSplit = (index, row) => setEnv(index, row.perHarness
    ? { perHarness: undefined, value: row.perHarness[draft.harnesses[0]] ?? row.value }
    : { perHarness: Object.fromEntries(draft.harnesses.map(h => [h, row.value ?? ''])) });
  const spec = specFromDraft(draft, draft.harnesses[0]);
  const specs = Object.fromEntries(draft.harnesses.map(h => [h, specFromDraft(draft, h)]));
  // 编辑只改一个端；添加时 key 已在所选端存在就不能保存（不覆盖、不同步）
  const existing = state.mcp.rows.find(row => row.key === draft.key.trim());
  const taken = editing ? [] : draft.harnesses.filter(h => existing?.harnesses[h]);
  // DSH 的 serverName 规则更严，勾选了 DSH 时按它校验
  const dshKeyBad = !editing && Boolean(draft.key.trim()) && !DSH_MCP_KEY_RE.test(draft.key.trim());
  const piKeyBad = !editing && Boolean(draft.key.trim()) && !PI_MCP_KEY_RE.test(draft.key.trim());
  const present = editing ? state.harnesses.filter(h => h.supportsMcp && draft.row.harnesses[h.id]).map(h => h.id) : [];
  const switchTarget = h => {
    setRawTexts({});
    setExtraOverrides({});
    setDraft(draftFromSpec(draft.key, draft.row.harnesses[h].spec, [h], { baseHarness: h, row: draft.row }));
  };
  const key = draft.key.trim() || '<key>';
  const previews = draft.harnesses.map(h => {
    const meta = state.harnesses.find(item => item.id === h);
    const file = !editing ? meta.mcpWriteFile : h === 'dsh' ? '条目所在的补丁文件' : meta.mcpFile;
    if (Object.hasOwn(rawTexts, h)) {
      const text = rawTexts[h];
      try {
        const parsed = parseMcpPreviewText(harnessKind(h), key, text);
        return { h, file, text, config: parsed.config, parseError: '', modified: true };
      } catch (cause) {
        return { h, file, text, config: null, parseError: cause.message, modified: true };
      }
    }
    const baseExtras = Object.hasOwn(extraOverrides, h) ? extraOverrides[h] : draft.row?.harnesses[h]?.extras;
    try {
      const config = renderMcpForHarness(harnessKind(h), specs[h], baseExtras);
      return {
        h,
        file,
        text: formatMcpPreview(harnessKind(h), key, config),
        config,
        parseError: '',
        modified: Object.hasOwn(extraOverrides, h),
      };
    } catch {
      return {
        h,
        file,
        error: draft.transport === 'http' ? '填写地址后显示' : '填写命令后显示',
        config: null,
        parseError: '',
        modified: Object.hasOwn(extraOverrides, h),
      };
    }
  });
  const onCodeEdit = (h, text) => {
    setRawTexts(prev => ({ ...prev, [h]: text }));
    let parsed;
    try {
      parsed = parseMcpPreviewText(harnessKind(h), key, text);
    } catch {
      return;
    }
    setExtraOverrides(prev => ({ ...prev, [h]: parsed.extras }));
    if (!editing) return;
    const nextEnvRows = [
      ...Object.entries(parsed.spec.env).map(([k, v]) => ({ key: k, value: v })),
      ...parsed.spec.envRefs.map(k => ({ key: k, value: '' })),
    ];
    setDraft(prev => ({
      ...prev,
      transport: parsed.spec.transport,
      command: parsed.spec.command,
      argsText: parsed.spec.args.join(' '),
      url: parsed.spec.url,
      headers: parsed.spec.headers,
      envRows: nextEnvRows.length ? nextEnvRows : [{ key: '', value: '' }],
    }));
  };
  const revertHarness = h => {
    setRawTexts(prev => {
      const next = { ...prev };
      delete next[h];
      return next;
    });
    setExtraOverrides(prev => {
      const next = { ...prev };
      delete next[h];
      return next;
    });
    if (editing && draft.row?.harnesses[h]) {
      setDraft(draftFromSpec(draft.key, draft.row.harnesses[h].spec, [h], { baseHarness: h, row: draft.row }));
    }
  };
  const directConfigs = Object.fromEntries(
    previews
      .filter(item => item.config && (Object.hasOwn(rawTexts, item.h) || Object.hasOwn(extraOverrides, item.h)))
      .map(item => [item.h, item.config]),
  );
  const save = () => run(editing
    ? { type: 'mcp.save', mode: 'edit', key: draft.key.trim(), harnesses: draft.harnesses, spec, ...(Object.keys(directConfigs).length ? { configs: directConfigs } : {}) }
    : { type: 'mcp.save', mode: 'add', key: draft.key.trim(), harnesses: draft.harnesses, spec, specs, ...(Object.keys(directConfigs).length ? { configs: directConfigs } : {}) }, 'mcp.save', onClose);
  const hasParseError = previews.some(item => Boolean(item.parseError));
  const canSave = Boolean(
    draft.key.trim()
    && draft.harnesses.length
    && !taken.length
    && !(dshKeyBad && draft.harnesses.includes('dsh'))
    && !(piKeyBad && draft.harnesses.includes('pi'))
    && !hasParseError
    && (draft.transport === 'http' ? draft.url.trim() : draft.command.trim()),
  );
  return (
    <section className="ap-card ap-editor ap-form" aria-label={editing ? `编辑 MCP ${draft.key}` : draft.lockKey ? `添加 ${draft.key} 到其他端` : '添加 MCP'}>
      <div className="ap-editor-head">
        <h3>{editing ? <>编辑 <span className="ap-mono">{draft.key}</span></> : draft.lockKey ? <>添加 <span className="ap-mono">{draft.key}</span> 到其他端</> : '添加 MCP'}</h3>
        {editing && <p className="ap-help">修改 {harnessLabel(draft.baseHarness)} 的配置，其他端不受影响。</p>}
        {draft.lockKey && <p className="ap-help">用 {harnessLabel(draft.baseHarness)} 的配置预填，保存前可修改；只能添加到还没有这个 key 的端。</p>}
      </div>
      <div className="ap-form-body">
        <div className="ap-form-main">
          <div className="ap-field">
            <label htmlFor="ap-mcp-key">Server key</label>
            <input id="ap-mcp-key" className="ap-input ap-mono" placeholder="如 playwright" value={draft.key} disabled={editing || draft.lockKey} onChange={e => set({ key: e.target.value })} />
            {editing && <p className="ap-help">编辑时不能修改 Server key。</p>}
          </div>
          {present.length > 1 && (
            <div className="ap-field">
              <span className="ap-field-label" id="ap-mcp-target">修改哪一端</span>
              <div className="ap-seg" role="radiogroup" aria-labelledby="ap-mcp-target">
                {present.map(h => (
                  <label key={h} className={`ap-seg-item ${draft.baseHarness === h ? 'is-on' : ''}`.trim()}>
                    <input type="radio" name="ap-mcp-target" value={h} checked={draft.baseHarness === h} onChange={() => switchTarget(h)} />
                    {harnessLabel(h)}
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="ap-field">
            <span className="ap-field-label" id="ap-mcp-transport">传输方式</span>
            <div className="ap-seg" role="radiogroup" aria-labelledby="ap-mcp-transport">
              {TRANSPORT_OPTIONS.map(option => (
                <label key={option.value} className={`ap-seg-item ${draft.transport === option.value ? 'is-on' : ''}`.trim()}>
                  <input type="radio" name="ap-mcp-transport" value={option.value} checked={draft.transport === option.value} onChange={() => set({ transport: option.value })} />
                  {option.label}
                </label>
              ))}
            </div>
          </div>
          {draft.transport === 'stdio' ? (
            <div className="ap-grid">
              <div className="ap-field">
                <label htmlFor="ap-mcp-command">命令</label>
                <input id="ap-mcp-command" className="ap-input ap-mono" placeholder="如 npx" value={draft.command} onChange={e => set({ command: e.target.value })} />
              </div>
              <div className="ap-field">
                <label htmlFor="ap-mcp-args">参数</label>
                <input id="ap-mcp-args" className="ap-input ap-mono" placeholder="空格分隔，如 -y @playwright/mcp@latest" value={draft.argsText} onChange={e => set({ argsText: e.target.value })} />
              </div>
            </div>
          ) : (
            <div className="ap-field">
              <label htmlFor="ap-mcp-url">地址</label>
              <input id="ap-mcp-url" className="ap-input ap-mono" placeholder="https://example.com/mcp" value={draft.url} onChange={e => set({ url: e.target.value })} />
            </div>
          )}
          {draft.transport === 'stdio' && (
            <div className="ap-field ap-kv-field">
              <div className="ap-kv-head">
                <label htmlFor="ap-mcp-env-key-0">环境变量</label>
                <Button variant="outline" onClick={() => set({ envRows: [...draft.envRows, { key: '', value: '' }] })}>添加变量</Button>
              </div>
              <div className="ap-kv-list">
                {draft.envRows.map((row, index) => (
                  <div key={index} className={`ap-kv-row ${row.perHarness ? 'is-split' : ''}`.trim()}>
                    <label htmlFor={`ap-mcp-env-key-${index}`} className="ap-sr-only">变量名 {index + 1}</label>
                    <input id={`ap-mcp-env-key-${index}`} className="ap-input ap-kv-key" placeholder="变量名" value={row.key} onChange={e => setEnv(index, { key: e.target.value })} />
                    {row.perHarness ? (
                      <div className="ap-kv-split" role="group" aria-label={`${row.key || `第 ${index + 1} 行变量`} 各端的值`}>
                        {draft.harnesses.map(h => (
                          <label key={h} className="ap-kv-sub">
                            <span>{harnessLabel(h)}</span>
                            <input
                              className="ap-input ap-kv-val"
                              aria-label={`${row.key || `第 ${index + 1} 行变量`} 在 ${harnessLabel(h)} 的值`}
                              placeholder="留空则引用宿主机变量"
                              value={row.perHarness[h] ?? row.value ?? ''}
                              onChange={e => setEnv(index, { perHarness: { ...row.perHarness, [h]: e.target.value } })}
                            />
                          </label>
                        ))}
                        {!draft.harnesses.length && <p className="ap-help">先在下方勾选要写入的端</p>}
                      </div>
                    ) : (
                      <>
                        <label htmlFor={`ap-mcp-env-val-${index}`} className="ap-sr-only">变量值 {index + 1}</label>
                        <input id={`ap-mcp-env-val-${index}`} className="ap-input ap-kv-val" placeholder="值（留空则引用宿主机变量）" value={row.value ?? ''} onChange={e => setEnv(index, { value: e.target.value })} />
                      </>
                    )}
                    <div className="ap-kv-acts">
                      {!editing && (
                        <button type="button" className="ap-link-btn" aria-pressed={Boolean(row.perHarness)} onClick={() => toggleSplit(index, row)}>
                          {row.perHarness ? '各端相同' : '按端不同'}
                        </button>
                      )}
                      <IconButton icon="trash" label={`删除第 ${index + 1} 行环境变量`} className="is-danger" onClick={() => set({ envRows: draft.envRows.filter((_, i) => i !== index) })} />
                    </div>
                  </div>
                ))}
              </div>
              <p className="ap-help">值留空表示引用本机同名环境变量；写入 Codex 时转为 env_vars。{!editing && '「按端不同」时每个勾选的端分别填写，如 HINDSIGHT_MCP_HARNESS。'}</p>
            </div>
          )}
          {!editing && <fieldset className="ap-field ap-fieldset">
            <legend className="ap-field-label">写入到</legend>
            <div className="ap-targets">
              {state.harnesses.map(h => {
                const checked = draft.harnesses.includes(h.id);
                return (
                  <label key={h.id} className={`ap-check-item ap-target ${checked ? 'is-on' : ''} ${h.supportsMcp ? '' : 'is-na'}`.replace(/\s+/g, ' ').trim()}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!h.supportsMcp || (Boolean(existing?.harnesses[h.id]) && !checked)}
                      onChange={() => set({ harnesses: checked ? draft.harnesses.filter(x => x !== h.id) : [...draft.harnesses, h.id] })}
                    />
                    <span>
                      <b>{h.label}</b>
                      <small>{!h.supportsMcp ? '没有可写入的 MCP 配置文件' : existing?.harnesses[h.id] ? '已有该 key，请用编辑修改' : h.id === 'dsh' && dshKeyBad ? 'key 只能含字母、数字、_ 和 -，最长 32 位' : h.id === 'pi' && piKeyBad ? 'key 只能含字母、数字、_ 和 -' : '将新增'}</small>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>}
        </div>
        <aside className="ap-form-side" aria-label="将写入的配置">
          {/* 「将写入」：桌面常开；手机上默认收起、点标题行展开（都由样式按容器宽度决定）。错误提示留在折叠区外 */}
          <details className="ap-preview-fold">
            <summary>将写入</summary>
            <p className="ap-help">{editing ? '可直接编辑下方配置（含 headers、timeout 等额外字段），保存时校验写回；只改动这一端。' : '只新增这个 key，其他条目不动；可直接按端微调下方配置，没勾选的端不改动。'}</p>
            {previews.length ? previews.map(item => (
              <div key={item.h} className="ap-preview-item">
                <div className="ap-preview-item-head">
                  <label htmlFor={`ap-mcp-code-${item.h}`} className="ap-preview-title">
                    {harnessLabel(item.h)} · <span className="ap-mono">{item.file}</span>
                  </label>
                  {item.modified && (
                    <button
                      type="button"
                      className="ap-link-btn"
                      aria-label={`还原 ${harnessLabel(item.h)} 配置`}
                      disabled={busy}
                      onClick={() => revertHarness(item.h)}
                    >
                      还原
                    </button>
                  )}
                </div>
                {item.error ? (
                  <p className="ap-help">{item.error}</p>
                ) : (
                  <>
                    <textarea
                      id={`ap-mcp-code-${item.h}`}
                      className={`ap-code ap-code-editor ${item.parseError ? 'is-bad' : ''}`.trim()}
                      aria-invalid={Boolean(item.parseError)}
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                      rows={Math.max(4, Math.min(18, item.text.split('\n').length))}
                      disabled={busy}
                      value={item.text}
                      onChange={e => onCodeEdit(item.h, e.target.value)}
                    />
                    {item.parseError && <p className="ap-field-error" role="alert">{item.parseError}</p>}
                  </>
                )}
              </div>
            )) : null}
          </details>
          {dshKeyBad && draft.harnesses.includes('dsh') && <p className="ap-field-error" role="alert">DSH 原生的 key 只能包含字母、数字、下划线和短横线，最长 32 位；请改 key，或取消勾选 DSH 原生。</p>}
          {piKeyBad && draft.harnesses.includes('pi') && <p className="ap-field-error" role="alert">Pi 的 key 只能包含字母、数字、下划线和短横线；请改 key，或取消勾选 Pi。</p>}
          {taken.length > 0 && <p className="ap-field-error" role="alert">「{draft.key.trim()}」在 {taken.map(harnessLabel).join('、')} 已存在，请取消勾选，或在列表里用「编辑」修改。</p>}
          {!previews.length && <p className="ap-field-error" role="alert">至少选择一个端</p>}
        </aside>
      </div>
      <div className="ap-editor-footer">
        <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={busy || !canSave} onClick={save}>
          {pendingKey === 'mcp.save' ? '保存中…' : editing ? `保存到 ${harnessLabel(draft.baseHarness)}` : `添加到${draft.harnesses.length ? ` ${draft.harnesses.length} 端` : ''}`}
        </Button>
      </div>
    </section>
  );
}

// 展开行：逐字段对比各端配置；环境变量只显示变量名，不在页面上显示值
const FIELDS = [
  ['传输方式', item => (item.spec.transport === 'http' ? 'HTTP' : 'Stdio')],
  ['命令', item => item.spec.command],
  ['参数', item => item.spec.args.join(' ')],
  ['地址', item => item.spec.url],
  ['环境变量', item => [...Object.keys(item.spec.env), ...item.spec.envRefs.map(k => `${k}（引用）`)].join('、'), item => JSON.stringify([item.spec.env, item.spec.envRefs])],
  // 其他字段只显示字段名，开关类的布尔值与数字照常显示；字符串等可能是密钥，不显示值
  ['其他字段', item => Object.entries(item.extras ?? {}).map(([k, v]) => (['boolean', 'number'].includes(typeof v) ? `${k}: ${v}` : k)).join('、')],
];

function McpDiff({ row, id, ctx }) {
  const { picked, state, busy, pendingKey, run } = ctx;
  const sharingPending = pendingKey === `share:${row.key}`;
  const present = picked.filter(h => row.harnesses[h]);
  const rows = FIELDS.map(([name, show, compare = show]) => {
    const values = present.map(h => show(row.harnesses[h]) || '—');
    const differs = new Set(present.map(h => compare(row.harnesses[h]))).size > 1;
    return { name, values, differs };
  }).filter(item => item.values.some(v => v !== '—'));
  return (
    <div id={id} className="ap-row-detail">
      {present.includes('dsh') && row.allowSharing !== undefined && (
        <div className="ap-mcp-sharing">
          <label className="ap-check-item">
            <input type="checkbox" role="switch" checked={row.allowSharing} disabled={busy}
              onChange={event => run({ type: 'mcp.share', key: row.key, allowed: event.target.checked }, `share:${row.key}`)} />
            允许共享
          </label>
          <span className="ap-help">{sharingPending
            ? '正在保存共享设置…'
            : !state.mcp.sharingEnabled
              ? '全局共享已关闭，开启「共享 DSH MCP 工具」后生效。'
              : row.allowSharing
                ? '其他端优先使用原生 MCP，缺少时可借用 DSH 服务。'
                : '其他端无法通过桥接使用此服务，原生配置不受影响。'}</span>
        </div>
      )}
      <div className="ap-diff">
        <table>
          <thead><tr><th scope="col">字段</th>{present.map(h => <th key={h} scope="col">{harnessLabel(h)}</th>)}</tr></thead>
          <tbody>
            {rows.map(item => (
              <tr key={item.name} className={item.differs ? 'is-diff' : ''}>
                <th scope="row">{item.name}{item.differs && <span className="ap-sr-only">（各端不同）</span>}</th>
                {item.values.map((value, index) => (
                  <td key={present[index]}><span className="ap-mono">{value}</span></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function McpView({ ctx, form, setForm }) {
  const { state, busy, pendingKey, search, picked, run, ask, confirmFor, expanded, toggleExpanded } = ctx;
  const needle = search.trim().toLowerCase();
  const multi = picked.length > 1;
  const rows = state.mcp.rows.filter(row => picked.some(h => row.harnesses[h]) && (!needle || row.key.toLowerCase().includes(needle)));
  const writableSet = new Set(state.harnesses.filter(h => h.supportsMcp).map(h => h.id));
  const errors = Object.entries(state.mcp.errors ?? {}).filter(([h]) => picked.includes(h));

  // 移除：从某端配置删掉这个 key；页面不做跨端同步，写入其他端用「编辑」
  const remove = (row, harness) => {
    const exec = () => run({ type: 'mcp.remove', key: row.key, harness }, `mcp:${row.key}:${harness}`);
    ask(`mcp:${row.key}`, harness === 'dsh'
      ? `将从 DSH 原生的补丁文件移除「${row.key}」（全局与 profile 两层里的同名条目都会删除），其他配置不受影响。`
      : harnessKind(harness) === 'opencode'
        ? `将从 ${harnessLabel(harness)} 的所有用户配置文件移除「${row.key}」的同名条目，其他配置不受影响。`
        : `将从 ${harnessLabel(harness)} 的 MCP 配置移除「${row.key}」，其他条目不受影响。`, '确认移除', exec);
  };

  const openEdit = row => {
    // 编辑只改一个可写端：默认第一个所选且有该 key 的可写端，表单里可切换到其他已有该 key 的可写端
    const base = picked.find(h => row.harnesses[h] && writableSet.has(h));
    setForm({ editing: true, initial: draftFromSpec(row.key, row.harnesses[base].spec, [base], { baseHarness: base, row }) });
  };

  // 添加到其他端：用该行所选端的配置预填添加表单，默认勾选还没有这个 key 的可写端；保存走添加，不覆盖已有的端
  const addElsewhere = row => {
    const base = picked.find(h => row.harnesses[h]) ?? HARNESS_IDS.find(h => row.harnesses[h]);
    const targets = [...writableSet].filter(h => !row.harnesses[h]);
    setForm({ editing: false, initial: { ...draftFromSpec(row.key, row.harnesses[base].spec, targets, { baseHarness: base }), lockKey: true } });
  };

  const renderRow = row => {
    if (form?.editing && form.initial.key === row.key) {
      return <McpForm key={`edit:${row.key}`} ctx={ctx} initial={form.initial} editing onClose={() => setForm(null)} />;
    }
    const open = Boolean(expanded[`mcp:${row.key}`]);
    const only = picked[0];
    // 只在所选端里有可写的该 key 时才能编辑，避免改到当前没在看的端
    const editable = picked.some(h => row.harnesses[h] && writableSet.has(h));
    return (
      <article key={row.key} className="ap-matrix-row ap-pkg-card">
        <div className="ap-row-main">
          <div className="ap-pkg-title-row">
            <RowToggle open={open} title={row.key} controls={`ap-mcp-${row.key}`} mono onClick={() => toggleExpanded(`mcp:${row.key}`)} />
          </div>
        </div>
        {multi ? (
          <ToggleCells
            ariaLabel={`${row.key} 各端情况`}
            disabled={busy}
            cells={picked.map(h => ({
              harnessId: h,
              on: Boolean(row.harnesses[h]),
              status: row.harnesses[h] ? 'installed' : 'none',
              label: `${harnessLabel(h)}：${row.harnesses[h] ? specSummary(row.harnesses[h].spec) : writableSet.has(h) ? '没有，要写入该端请用「编辑」' : '没有'}`,
              hint: '点击移除',
              inert: writableSet.has(h) && !row.harnesses[h],
              disabledReason: writableSet.has(h) ? '' : `${harnessLabel(h)} 没有可写入的 MCP 配置文件`,
              busy: pendingKey === `mcp:${row.key}:${h}`,
              onToggle: () => remove(row, h),
            }))}
          />
        ) : <span />}
        <div className="ap-pkg-actions">
          {/* 没有可写配置文件的端不能编辑与移除，留同宽空位保持图标列对齐 */}
          {editable
            ? <IconButton icon="edit" label={`编辑 ${row.key}`} disabled={busy} onClick={() => openEdit(row)} />
            : <span className="ap-icon-slot" aria-hidden="true" />}
          {/* 没有可添加的端时留同宽空位，各行图标列对齐 */}
          {[...writableSet].some(h => !row.harnesses[h])
            ? <IconButton icon="copy" label={`把 ${row.key} 添加到其他端`} disabled={busy || Boolean(form)} onClick={() => addElsewhere(row)} />
            : <span className="ap-icon-slot" aria-hidden="true" />}
          {!multi && !writableSet.has(only) && <span className="ap-icon-slot" aria-hidden="true" />}
          {!multi && writableSet.has(only) && (
            <IconButton
              icon="trash"
              label={`从 ${harnessLabel(only)} 移除 ${row.key}`}
              className={`is-danger ${pendingKey === `mcp:${row.key}:${only}` ? 'is-busy' : ''}`.trim()}
              disabled={busy}
              onClick={() => remove(row, only)}
            />
          )}
        </div>
        {confirmFor(`mcp:${row.key}`)}
        {open && <McpDiff row={row} id={`ap-mcp-${row.key}`} ctx={ctx} />}
      </article>
    );
  };

  return (
    <>
      {form && !form.editing && <McpForm key="new" ctx={ctx} initial={form.initial} onClose={() => setForm(null)} />}
      {errors.length > 0 && (
        <ul className="ap-mini-list ap-warning-list" aria-label="配置读取失败">
          {errors.map(([h, message]) => <li key={h}><span><span className="ap-badge ap-badge-err" style={{ marginRight: 8 }}>{harnessLabel(h)}</span>{message}</span></li>)}
        </ul>
      )}
      {rows.length ? (
        <Matrix harnesses={picked} className={`ap-list ap-matrix ap-matrix-act ${multi ? 'is-two' : 'is-three'}`}>
          <MatrixGroup title="MCP" count={rows.length} labels={multi} harnesses={picked} />
          {rows.map(renderRow)}
        </Matrix>
      ) : (
        <div className="ap-empty">
          <p>{needle ? '没有符合条件的 MCP。' : `${picked.map(harnessLabel).join('、')} 还没有 MCP。`}</p>
        </div>
      )}
    </>
  );
}

// 新增时默认写入所选的可写端；所选端都不可写时退回全部可写端
export function newMcpForm(state, picked = []) {
  const writable = state.harnesses.filter(h => h.supportsMcp).map(h => h.id);
  const targets = writable.filter(h => picked.includes(h));
  return { editing: false, initial: draftFromSpec('', null, targets.length ? targets : writable) };
}
