import { MatrixCells, MatrixGroup, RowMeta, RowToggle, harnessLabel } from './client-ui.jsx';

function entryLabel(entry) {
  if (!entry) return '没有';
  if (entry.broken) return '失效软链';
  if (entry.plugin) return `插件 ${entry.plugin} · ${entry.path}`;
  return entry.isSymlink ? `软链 → ${entry.real}` : `实体目录 ${entry.path}`;
}

// 行下方只放路径（插件来的加「插件 X」）；取第一个所选端的条目
function entryMeta(entry) {
  if (entry.broken) return `${entry.path}（软链目标已不存在）`;
  const path = entry.isSymlink ? entry.real : entry.path;
  return entry.plugin ? `插件 ${entry.plugin} · ${path}` : path;
}

export function SkillsView({ ctx }) {
  const { state, search, picked, expanded, toggleExpanded } = ctx;
  const needle = search.trim().toLowerCase();
  const multi = picked.length > 1;
  const rows = state.skills.rows.filter(row => picked.some(h => row.harnesses[h]) && (!needle || row.name.toLowerCase().includes(needle)));

  const renderRow = row => {
    const open = multi && Boolean(expanded[`skill:${row.name}`]);
    const detailId = `ap-skill-${row.name}`;
    const first = row.harnesses[picked.find(h => row.harnesses[h])];
    const broken = picked.some(h => row.harnesses[h]?.broken);
    return (
      <article key={row.name} className="ap-matrix-row ap-pkg-card">
        <div className="ap-row-main">
          <div className="ap-pkg-title-row">
            {multi
              ? <RowToggle open={open} title={row.name} controls={detailId} mono onClick={() => toggleExpanded(`skill:${row.name}`)} />
              : <span className="ap-pkg-title ap-mono" title={row.name}>{row.name}</span>}
            {broken && <span className="ap-badge ap-badge-warn">失效软链</span>}
          </div>
          <RowMeta indent={multi}>{entryMeta(first)}</RowMeta>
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
        <span />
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
    <div className="ap-list ap-matrix">
      <MatrixGroup title="Skills" count={rows.length} labels={multi} harnesses={picked} />
      {rows.map(renderRow)}
    </div>
  );
}
