import { useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { HARNESS_IDS, IconButton, MatrixCells, MatrixGroup, RowToggle, harnessLabel } from './client-ui.jsx';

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
          return (
            <label key={h} className={`ap-check-item ap-target ${checked ? 'is-on' : ''} ${can ? '' : 'is-na'}`.replace(/\s+/g, ' ').trim()}>
              <input type="checkbox" checked={checked} disabled={!can || busy} onChange={() => setTargets(checked ? targets.filter(x => x !== h) : [...targets, h])} />
              <span>
                <b>{harnessLabel(h)}</b>
                <small>{!can ? (entry.plugin ? `已有（插件 ${entry.plugin}）` : '已有') : entry?.broken ? '替换失效软链' : '将建软链'}</small>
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

function entryLabel(entry) {
  if (!entry) return '没有';
  if (entry.broken) return `失效软链 · ${entry.path}`;
  if (entry.plugin) return `插件 ${entry.plugin} · ${entry.path}`;
  return entry.isSymlink ? `软链 → ${entry.real}` : `实体目录 ${entry.path}`;
}

export function SkillsView({ ctx }) {
  const { state, busy, search, picked, expanded, toggleExpanded } = ctx;
  const [syncing, setSyncing] = useState('');
  const needle = search.trim().toLowerCase();
  const multi = picked.length > 1;
  const rows = state.skills.rows.filter(row => picked.some(h => row.harnesses[h]) && (!needle || row.name.toLowerCase().includes(needle)));

  const renderRow = row => {
    const open = Boolean(expanded[`skill:${row.name}`]);
    const detailId = `ap-skill-${row.name}`;
    const broken = picked.some(h => row.harnesses[h]?.broken);
    return (
      <article key={row.name} className="ap-matrix-row ap-pkg-card">
        <div className="ap-row-main">
          <div className="ap-pkg-title-row">
            <RowToggle open={open} title={row.name} controls={detailId} mono onClick={() => toggleExpanded(`skill:${row.name}`)} />
            {broken && <span className="ap-badge ap-badge-warn">失效软链</span>}
          </div>
        </div>
        {multi ? (
          <MatrixCells
            ariaLabel={`${row.name} 各端情况`}
            cells={picked.map(h => {
              const entry = row.harnesses[h];
              return { harnessId: h, status: entry ? (entry.broken ? 'failed' : 'installed') : 'none', label: `${harnessLabel(h)}：${entryLabel(entry)}` };
            })}
          />
        ) : <span />}
        <div className="ap-pkg-actions">
          {/* 只有 Skills 目录里的源（插件带来的不算）且还有端没有时才能同步；否则留同宽空位，图标列对齐 */}
          {row.source && missingHarnesses(row).length
            ? <IconButton icon="copy" label={`把 ${row.name} 同步到其他端`} disabled={busy} onClick={() => setSyncing(row.name)} />
            : <span className="ap-icon-slot" aria-hidden="true" />}
        </div>
        {syncing === row.name && <SkillSync ctx={ctx} row={row} onClose={() => setSyncing('')} />}
        {open && (
          <ul id={detailId} className="ap-row-detail ap-mini-list ap-detail-harness">
            {picked.map(h => (
              <li key={h}>
                <span className="ap-detail-name">{harnessLabel(h)}</span>
                <span className="ap-detail-state">{entryLabel(row.harnesses[h])}</span>
              </li>
            ))}
          </ul>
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
    <div className="ap-list ap-matrix ap-matrix-act">
      <MatrixGroup title="Skills" count={rows.length} labels={multi} harnesses={picked} />
      {rows.map(renderRow)}
    </div>
  );
}
