import { Fragment, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { IconButton, MatrixGroup, RowMeta, RowToggle, harnessLabel } from './client-ui.jsx';

// 各端常用事件，作为输入候选；也可以自己填
const EVENT_SUGGESTIONS = {
  'claude-code': ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart', 'SessionEnd', 'Stop', 'SubagentStart', 'SubagentStop', 'Notification', 'PreCompact'],
  codex: ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart', 'Stop', 'SubagentStart', 'SubagentStop'],
  antigravity: ['PreInvocation', 'PostInvocation', 'PreToolUse', 'PostToolUse', 'Stop'],
  // DSH 官方 hooks 桥接支持的事件
  dsh: ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart', 'Stop', 'SubagentStart', 'SubagentStop'],
};
import { HARNESS_IDS, harnessKind } from './client-harnesses.mjs';

// 新增时一次一个端；编辑时端与 Antigravity 来源名锁定，只改事件、匹配规则、命令与超时
function HookForm({ ctx, initial, onClose }) {
  const { state, busy, run, pendingKey } = ctx;
  const [draft, setDraft] = useState(initial);
  const set = patch => setDraft(prev => ({ ...prev, ...patch }));
  const editing = Boolean(draft.ref);
  const file = state.harnesses.find(h => h.id === draft.harness)?.hooksFile;
  const groups = [...new Set((state.hooks.antigravity ?? []).filter(h => h.editable).map(h => h.source))];
  const canSave = draft.event.trim() && draft.command.trim() && (draft.harness !== 'antigravity' || draft.group.trim());
  const save = () => run({
    type: 'hook.save',
    harness: draft.harness,
    group: draft.group,
    ref: draft.ref,
    expect: draft.expect,
    hook: { event: draft.event, matcher: draft.matcher, command: draft.command, timeout: draft.timeout },
  }, 'hook.save', onClose);
  const id = name => `ap-hook-${name}`;
  return (
    <section className="ap-card ap-editor ap-form" aria-label={editing ? `编辑 ${harnessLabel(draft.harness)} 的 hook` : '添加 Hook'}>
      <div className="ap-editor-head">
        <h3>{editing ? `编辑 ${harnessLabel(draft.harness)} 的 hook` : '添加 Hook'}</h3>
        {file && <p className="ap-help">写入 <span className="ap-mono">{file}</span>，只改动这一条。</p>}
      </div>
      <div className="ap-form-main">
        {!editing && (
          <div className="ap-field">
            <span className="ap-field-label" id={id('harness')}>写入到</span>
            <div className="ap-seg" role="radiogroup" aria-labelledby={id('harness')}>
              {HARNESS_IDS.filter(h => state.harnesses.find(x => x.id === h)?.hooksFile).map(h => (
                <label key={h} className={`ap-seg-item ${draft.harness === h ? 'is-on' : ''}`.trim()}>
                  <input type="radio" name={id('harness')} value={h} checked={draft.harness === h} onChange={() => set({ harness: h })} />
                  {harnessLabel(h)}
                </label>
              ))}
            </div>
          </div>
        )}
        {draft.harness === 'antigravity' && (
          <div className="ap-field">
            <label htmlFor={id('group')}>来源名</label>
            <input id={id('group')} className="ap-input ap-mono" list={id('groups')} value={draft.group} disabled={editing} placeholder="如 user" onChange={e => set({ group: e.target.value })} />
            <datalist id={id('groups')}>{groups.map(g => <option key={g} value={g} />)}</datalist>
            <p className="ap-help">Antigravity 的 hooks 按来源名分组；可选已有的组，也可以填新名字。</p>
          </div>
        )}
        <div className="ap-grid">
          <div className="ap-field">
            <label htmlFor={id('event')}>事件</label>
            <input id={id('event')} className="ap-input ap-mono" list={id('events')} value={draft.event} placeholder="如 PreToolUse" onChange={e => set({ event: e.target.value })} />
            <datalist id={id('events')}>{(EVENT_SUGGESTIONS[harnessKind(draft.harness)] ?? []).map(e => <option key={e} value={e} />)}</datalist>
          </div>
          <div className="ap-field">
            <label htmlFor={id('matcher')}>匹配规则</label>
            <input id={id('matcher')} className="ap-input ap-mono" value={draft.matcher} placeholder="如 Bash 或 Edit|Write，可留空" onChange={e => set({ matcher: e.target.value })} />
          </div>
        </div>
        <div className="ap-field">
          <label htmlFor={id('command')}>命令</label>
          <textarea id={id('command')} className="ap-input ap-textarea ap-mono" rows={3} value={draft.command} onChange={e => set({ command: e.target.value })} />
        </div>
        <div className="ap-field ap-field-narrow">
          <label htmlFor={id('timeout')}>超时（秒）</label>
          <input id={id('timeout')} className="ap-input ap-mono" inputMode="numeric" value={draft.timeout} placeholder="可留空" onChange={e => set({ timeout: e.target.value })} />
        </div>
      </div>
      <div className="ap-editor-footer">
        <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={busy || !canSave} onClick={save}>
          {pendingKey === 'hook.save' ? '保存中…' : editing ? '保存' : `添加到 ${harnessLabel(draft.harness)}`}
        </Button>
      </div>
    </section>
  );
}

// 只能写入有 hooks 文件的端（Pi 的 hooks 由 TS 扩展实现，没有配置文件）
export function newHookForm(picked, harnesses = []) {
  const writable = harnesses.filter(h => h.hooksFile).map(h => h.id);
  const harness = picked.find(h => writable.includes(h)) ?? (writable.includes('claude-code') ? 'claude-code' : writable[0]);
  return { harness, group: 'user', event: '', matcher: '', command: '', timeout: '' };
}

// 按所选的端分组列出 hooks（用户配置 + 已启用插件自带）；用户配置的可编辑、删除，插件的只读
export function HooksView({ ctx, form, setForm }) {
  const { state, busy, pendingKey, search, picked, run, ask, confirmFor, expanded, toggleExpanded } = ctx;
  const needle = search.trim().toLowerCase();
  const match = hook => !needle || [hook.event, hook.matcher, hook.command, hook.source].some(text => text.toLowerCase().includes(needle));

  const openEdit = (harnessId, hook) => setForm({
    key: `hook:${harnessId}:${hook.index}`,
    harness: harnessId,
    group: hook.ref.group ?? '',
    event: hook.event,
    matcher: hook.matcher,
    command: hook.command,
    timeout: hook.timeout ?? '',
    ref: hook.ref,
    expect: { command: hook.command },
  });
  const remove = (harnessId, hook, key) => {
    const exec = () => run({ type: 'hook.remove', harness: harnessId, ref: hook.ref, expect: { command: hook.command } }, key);
    ask(key, `将从 ${harnessLabel(harnessId)} 的 ${hook.file} 删除这条 ${hook.event} hook，其他 hooks 不受影响。`, '确认删除', exec);
  };

  const renderHook = (harnessId, hook) => {
    const key = `hook:${harnessId}:${hook.index}`;
    if (form?.key === key) return <HookForm key={key} ctx={ctx} initial={form} onClose={() => setForm(null)} />;
    const open = Boolean(expanded[key]);
    const detailId = `ap-hook-${harnessId}-${hook.index}`;
    const tail = [hook.source, hook.command, hook.timeout != null ? `超时 ${hook.timeout}s` : ''].filter(Boolean).join(' · ');
    return (
      <article key={key} className="ap-matrix-row ap-pkg-card">
        <div className="ap-row-main">
          <div className="ap-pkg-title-row">
            <RowToggle open={open} title={hook.event} controls={detailId} mono onClick={() => toggleExpanded(key)} />
            {hook.matcher && <span className="ap-row-suffix ap-mono" title="匹配规则">{hook.matcher}</span>}
          </div>
          <RowMeta indent>{tail}</RowMeta>
        </div>
        <span />
        <div className="ap-pkg-actions">
          {hook.editable ? (
            <>
              <IconButton icon="edit" label={`编辑 ${hook.event} hook：${hook.command}`} disabled={busy || Boolean(form)} onClick={() => openEdit(harnessId, hook)} />
              <IconButton icon="trash" label={`删除 ${hook.event} hook：${hook.command}`} className={`is-danger ${pendingKey === key ? 'is-busy' : ''}`.trim()} disabled={busy} onClick={() => remove(harnessId, hook, key)} />
            </>
          ) : null}
        </div>
        {confirmFor(key)}
        {open && (
          <div id={detailId} className="ap-row-detail">
            <pre className="ap-code">{hook.command}</pre>
            <p className="ap-help ap-mono">{hook.file}</p>
          </div>
        )}
      </article>
    );
  };

  return (
    <>
      {form && !form.ref && <HookForm key="new" ctx={ctx} initial={form} onClose={() => setForm(null)} />}
      <div className="ap-list ap-matrix ap-matrix-act is-two ap-hooks-list">
        {picked.map(harnessId => {
          const hooks = (state.hooks[harnessId] ?? []).map((hook, index) => ({ ...hook, index })).filter(match);
          // 按端折叠，默认收起；有搜索词时自动展开，看得到匹配的条目
          const groupKey = `hooks-group:${harnessId}`;
          const open = Boolean(expanded[groupKey]) || Boolean(needle);
          return (
            <Fragment key={harnessId}>
              <MatrixGroup title={harnessLabel(harnessId)} count={hooks.length} open={open} onToggle={needle ? undefined : () => toggleExpanded(groupKey)}>
                {/* DSH 的桥接插件只在启动时读一次 hooks.json */}
                {harnessId === 'dsh' && <span className="ap-group-note">改后重启 DSH 生效</span>}
                {!state.harnesses.find(h => h.id === harnessId)?.hooksFile && <span className="ap-group-note">没有 hooks 机制</span>}
              </MatrixGroup>
              {open && (hooks.length ? hooks.map(hook => renderHook(harnessId, hook))
                : <p className="ap-matrix-empty">{needle ? '没有符合条件的 hook。' : '没有 hook。'}</p>)}
            </Fragment>
          );
        })}
      </div>
    </>
  );
}
