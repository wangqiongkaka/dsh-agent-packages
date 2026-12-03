import { MatrixCells, Matrix, MatrixGroup, RowToggle, harnessLabel } from './client-ui.jsx';

// 插件由各端原生命令手工安装（各家插件框架不一致，难以做到所有端都兼容），这里只读取各端记录展示
function versionText(row, picked) {
  if (picked.length === 1) return row.harnesses[picked[0]]?.version || '';
  return picked.filter(h => row.harnesses[h])
    .map(h => `${harnessLabel(h)}${row.harnesses[h].version ? ` ${row.harnesses[h].version}` : ''}`)
    .join(' · ');
}

function pluginCells(row, picked, supported) {
  return picked.map(h => {
    const entry = row.harnesses[h];
    const text = entry ? `已安装${entry.version ? ` ${entry.version}` : ''}` : supported.has(h) ? '未安装' : '没有插件机制';
    return { harnessId: h, status: entry ? 'installed' : 'none', label: `${harnessLabel(h)}：${text}` };
  });
}

export function PluginsView({ ctx }) {
  const { state, search, picked, expanded, toggleExpanded } = ctx;
  const needle = search.trim().toLowerCase();
  const multi = picked.length > 1;
  const supported = new Set(state.harnesses.filter(h => h.supportsPlugins).map(h => h.id));
  const visible = row => picked.some(h => row.harnesses[h]) && (!needle || row.id.toLowerCase().includes(needle));
  const installedRows = state.plugins.plugins.filter(row => !row.builtin && visible(row));
  const builtinRows = state.plugins.plugins.filter(row => row.builtin && visible(row));
  const builtinOpen = Boolean(expanded['plugins:builtin']) || (Boolean(needle) && builtinRows.length > 0);

  if (!picked.some(h => supported.has(h))) {
    return <div className="ap-empty"><p>{picked.map(harnessLabel).join('、')} 没有插件机制。</p></div>;
  }

  const renderPlugin = row => {
    const key = `plugin:${row.id}`;
    const open = Boolean(expanded[key]);
    return (
      <article key={row.id} className="ap-matrix-row ap-pkg-card">
        <div className="ap-row-main">
          <div className="ap-pkg-title-row">
            <RowToggle open={open} controls={key} title={row.name} onClick={() => toggleExpanded(key)} />
            {row.marketplace && <span className="ap-row-suffix ap-mono" title="所属市场">@{row.marketplace}</span>}
          </div>
        </div>
        {multi ? <MatrixCells ariaLabel={`${row.name} 各端安装情况`} cells={pluginCells(row, picked, supported)} /> : <span />}
        {open && <div id={key} className="ap-row-detail">{versionText(row, picked) || '已安装，未记录版本'}</div>}
      </article>
    );
  };

  return (
    <Matrix harnesses={picked} className="ap-list ap-matrix">
      <MatrixGroup title="已安装" count={installedRows.length} labels={multi} harnesses={picked} />
      {installedRows.length ? installedRows.map(renderPlugin) : (
        <p className="ap-matrix-empty">{needle ? '没有符合条件的插件。' : '还没有第三方插件。'}</p>
      )}
      {builtinRows.length > 0 && (
        <MatrixGroup title="内置插件" count={builtinRows.length}>
          {!needle && (
            <button type="button" className="ap-link-btn" aria-expanded={builtinOpen} onClick={() => toggleExpanded('plugins:builtin')}>{builtinOpen ? '收起' : '展开'}</button>
          )}
        </MatrixGroup>
      )}
      {builtinOpen && builtinRows.map(renderPlugin)}
    </Matrix>
  );
}
