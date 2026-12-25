import { useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { HARNESS_IDS, IconButton, Matrix, MatrixGroup, RowToggle, ToggleCells, harnessLabel } from './client-ui.jsx';
import { skillOriginLabel } from './shared.mjs';

// 还没有该 Skill 的端（失效软链也算没有，同步时只删这条死链再重建）
const missingHarnesses = row => HARNESS_IDS.filter(h => !row.harnesses[h] || (row.harnesses[h].broken && !row.harnesses[h].plugin));

// 同步到其他端：勾选还没有这个 Skill 的端，在其 Skills 目录建软链指向源目录；已有的端不能勾选，只加不删
function SkillSync({ ctx, row, onClose }) {
  const { busy, run } = ctx;
  const missing = missingHarnesses(row);
  const [targets, setTargets] = useState(missing);
  const sync = () => run({ type: 'skill.sync', name: row.name, harnesses: targets }, `skill:${row.name}`, onClose, { always: true });
  return (
    <div className="ap-sync-panel" role="group" aria-label={`把 ${row.name} 同步到其他端`}>
      <p>在勾选的端建软链指向 <span className="ap-mono">{row.source}</span></p>
      <div className="ap-targets">
        {HARNESS_IDS.map(h => {
          const can = missing.includes(h);
          const checked = targets.includes(h);
          const entry = row.harnesses[h];
          let status = '已有';
          if (can) status = entry?.broken ? '替换失效软链' : '将建软链';
          else if (entry.shared && entry.path === row.source) status = '已有（共享目录）';
          else if (entry.plugin) status = `已有（${skillOriginLabel(entry)}）`;
          return (
            <label key={h} className={`ap-check-item ap-target ${checked ? 'is-on' : ''} ${can ? '' : 'is-na'}`.replace(/\s+/g, ' ').trim()}>
              <input type="checkbox" checked={checked} disabled={!can || busy} onChange={() => setTargets(checked ? targets.filter(x => x !== h) : [...targets, h])} />
              <span>
                <b>{harnessLabel(h)}</b>
                <small>{status}</small>
              </span>
            </label>
          );
        })}
      </div>
      <div className="ap-actions">
        <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={busy || !targets.length} onClick={() => void sync()}>同步到 {targets.length} 端</Button>
      </div>
    </div>
  );
}

function entryInfo(entry) {
  if (entry.broken) return { origin: '失效软链', path: entry.path, separator: ' · ' };
  if (entry.plugin) return { origin: skillOriginLabel(entry), path: entry.path, separator: ' · ' };
  if (entry.isSymlink) return { origin: '软链', path: entry.real, separator: ' → ' };
  return { origin: entry.isFile ? '文件' : '实体目录', path: entry.path, separator: ' ' };
}

function dependentHarnesses(row, harness) {
  const entry = row.harnesses[harness];
  if (!entry || entry.plugin || entry.isSymlink || !entry.real) return [];
  return HARNESS_IDS.filter(h => h !== harness && row.harnesses[h]?.real === entry.real && row.harnesses[h].path !== entry.path);
}

export function SkillsView({ ctx }) {
  const { state, busy, pendingKey, search, picked, run, ask, confirmFor, expanded, toggleExpanded } = ctx;
  const [syncing, setSyncing] = useState('');
  const [blocked, setBlocked] = useState(null);
  const needle = search.trim().toLowerCase();
  const multi = picked.length > 1;
  const rows = state.skills.rows.filter(row => picked.some(h => row.harnesses[h]) && (!needle || row.name.toLowerCase().includes(needle)));

  const remove = (row, harness) => {
    const entry = row.harnesses[harness];
    if (!entry || entry.plugin) return;
    if (syncing === row.name) setSyncing('');
    const label = harnessLabel(harness);
    const deps = dependentHarnesses(row, harness);
    if (deps.length) {
      setBlocked({
        name: row.name,
        message: `${deps.map(harnessLabel).join('、')} 的软链指向 ${label} 的目录 ${entry.path}，请先移除这些端的软链再删除 ${label}。`,
      });
      return;
    }
    setBlocked(null);
    const text = entry.broken
      ? `将删除 ${label} 的失效软链 ${entry.path}。`
      : entry.isSymlink
        ? `将删除 ${label} 的软链 ${entry.path}（源目录不受影响）。`
        : `将把 ${label} 的${entry.isFile ? '文件' : '实体目录'} ${entry.path} 移入回收目录 ${state.trashDir}，可从回收目录手工恢复。`;
    const button = entry.isSymlink || entry.broken ? '确认删除' : '确认移入回收目录';
    ask(`skill:${row.name}`, text, button, () => run({ type: 'skill.remove', name: row.name, harness }, `skill:${row.name}:${harness}`));
  };

  const renderRow = row => {
    const open = Boolean(expanded[`skill:${row.name}`]);
    const detailId = `ap-skill-${row.name}`;
    const broken = picked.some(h => row.harnesses[h]?.broken);
    const only = picked[0];
    const onlyEntry = row.harnesses[only];
    return (
      <article key={row.name} className="ap-matrix-row ap-pkg-card">
        <div className="ap-row-main">
          <div className="ap-pkg-title-row">
            <RowToggle open={open} title={row.name} controls={detailId} mono onClick={() => toggleExpanded(`skill:${row.name}`)} />
            {broken && <span className="ap-badge ap-badge-warn">失效软链</span>}
          </div>
        </div>
        {multi ? (
          <ToggleCells
            ariaLabel={`${row.name} 各端情况`}
            disabled={busy}
            cells={picked.map(h => {
              const entry = row.harnesses[h];
              if (!entry) return { harnessId: h, inert: true, label: `${harnessLabel(h)}：没有` };
              const { origin, separator, path } = entryInfo(entry);
              return {
                harnessId: h,
                on: true,
                status: entry.broken ? 'failed' : 'installed',
                label: `${harnessLabel(h)}：${origin}${separator}${path}`,
                hint: entry.broken ? '点击删除失效软链' : '点击移除',
                disabledReason: entry.plugin ? (entry.shared ? `来自${skillOriginLabel(entry)}，请直接在该目录管理` : `由插件 ${entry.plugin} 提供，请在该端管理插件`) : '',
                busy: pendingKey === `skill:${row.name}:${h}`,
                onToggle: () => remove(row, h),
              };
            })}
          />
        ) : <span />}
        <div className="ap-pkg-actions">
          {/* 没有同步源或目标时留同宽空位，保持图标列对齐 */}
          {row.source && missingHarnesses(row).length
            ? <IconButton icon="copy" label={`把 ${row.name} 同步到其他端`} disabled={busy} onClick={() => { setBlocked(null); setSyncing(row.name); }} />
            : <span className="ap-icon-slot" aria-hidden="true" />}
          {!multi && (onlyEntry && !onlyEntry.plugin
            ? (
              <IconButton
                icon="trash"
                label={`从 ${harnessLabel(only)} 移除 ${row.name}`}
                className={`is-danger ${pendingKey === `skill:${row.name}:${only}` ? 'is-busy' : ''}`.trim()}
                disabled={busy}
                onClick={() => remove(row, only)}
              />
            )
            : <span className="ap-icon-slot" aria-hidden="true" />)}
        </div>
        {syncing === row.name && <SkillSync ctx={ctx} row={row} onClose={() => setSyncing('')} />}
        {confirmFor(`skill:${row.name}`)}
        {blocked?.name === row.name && (
          <div className="ap-row-error" role="alert">
            <p>{blocked.message}</p>
            <div className="ap-actions">
              <Button variant="outline" onClick={() => setBlocked(null)}>知道了</Button>
            </div>
          </div>
        )}
        {open && (
          <div id={detailId} className="ap-row-detail ap-resource-details">
            {picked.filter(h => row.harnesses[h]).map(h => {
              const { origin, path } = entryInfo(row.harnesses[h]);
              return (
                <section key={h} aria-label={harnessLabel(h)}>
                  <h4>
                    <strong>{harnessLabel(h)}</strong>
                    <span className={row.harnesses[h].broken ? 'ap-badge ap-badge-warn' : undefined}>{origin}</span>
                  </h4>
                  <p className="ap-help"><code>{path}</code></p>
                </section>
              );
            })}
          </div>
        )}
      </article>
    );
  };

  if (!rows.length) {
    return (
      <div className="ap-empty">
        <p>{needle ? '没有符合条件的 Skill。' : `${picked.map(harnessLabel).join('、')} 还没有 Skill。`}</p>
      </div>
    );
  }

  return (
    <Matrix harnesses={picked} className={`ap-list ap-matrix ap-matrix-act ${multi ? '' : 'is-two'}`.trim()}>
      <MatrixGroup title="Skills" count={rows.length} labels={multi} harnesses={picked} />
      {rows.map(renderRow)}
    </Matrix>
  );
}
