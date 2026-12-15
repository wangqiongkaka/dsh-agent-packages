import { MatrixCells, Matrix, MatrixGroup, RowMeta, RowToggle, harnessLabel } from './client-ui.jsx';

// 插件由各端原生命令手工安装（各家插件框架不一致，难以做到所有端都兼容），这里只读取各端记录展示
const resourceType = entry => entry?.type === 'package' ? '资源包' : entry?.type === 'extension' ? '本地扩展' : '';
function PluginDetail({ id, entry, multi }) {
  const type = resourceType(entry);
  const status = entry.enabled == null
    ? (type ? '未记录启用状态' : '启用状态未知')
    : entry.enabled ? '已启用' : '已停用';
  const contents = [['Skills', entry.skills], ['Hooks', entry.hooks], ['MCP', entry.mcpServers]]
    .filter(([, names]) => names?.length);
  return (
    <section className="ap-plugin-detail" aria-label={harnessLabel(id)}>
      <h4>
        <strong>{harnessLabel(id)}</strong>
        <span>{entry.version || '未记录版本'}</span>
        <span className={entry.enabled === false ? 'ap-plugin-disabled' : undefined}>{status}</span>
        {multi && type && <span>{type}</span>}
      </h4>
      {contents.length > 0 && (
        <dl>
          {contents.map(([label, names]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{names.map(name => <code key={name}>{name}</code>)}</dd>
            </div>
          ))}
        </dl>
      )}
      {type ? (
        <p className="ap-help">
          {entry.source !== entry.installPath && <><code>{entry.source}</code><br /></>}
          <code>{entry.installPath}</code>
        </p>
      ) : !contents.length && <p className="ap-help">未发现可展示的 Skills、Hooks 或 MCP。</p>}
    </section>
  );
}

function pluginCells(row, picked, supported) {
  return picked.map(h => {
    const entry = row.harnesses[h];
    const text = entry ? `已安装${entry.version ? ` ${entry.version}` : ''}${resourceType(entry) ? `（${resourceType(entry)}）` : ''}` : supported.has(h) ? '未安装' : '没有插件机制';
    return { harnessId: h, status: entry ? 'installed' : 'none', label: `${harnessLabel(h)}：${text}${entry?.enabled === false ? '，已停用' : ''}` };
  });
}

export function PluginsView({ ctx }) {
  const { state, search, picked, expanded, toggleExpanded } = ctx;
  const needle = search.trim().toLowerCase();
  const multi = picked.length > 1;
  const supported = new Set(state.harnesses.filter(h => h.supportsPlugins).map(h => h.id));
  const errors = Object.entries(state.plugins.errors ?? {}).filter(([h]) => picked.includes(h));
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
          </div>
          {/* 市场名放到名称下一行，避免与名称抢同一行把两者都截断 */}
          <RowMeta indent>{(picked.length === 1 && resourceType(row.harnesses[picked[0]])) || row.marketplace || [...new Set(picked.map(h => resourceType(row.harnesses[h])).filter(Boolean))].join(' / ')}</RowMeta>
        </div>
        {multi ? <MatrixCells ariaLabel={`${row.name} 各端安装情况`} cells={pluginCells(row, picked, supported)} /> : <span />}
        {open && (
          <div id={key} className="ap-row-detail ap-resource-details ap-plugin-details">
            {picked.filter(h => row.harnesses[h]).map(h => (
              <PluginDetail key={h} id={h} entry={row.harnesses[h]} multi={multi} />
            ))}
          </div>
        )}
      </article>
    );
  };

  return (
    <>
      {errors.length > 0 && (
        <ul className="ap-read-errors ap-plugin-errors" role="alert">
          {errors.map(([h, message]) => <li key={h}><span><span className="ap-badge ap-badge-err" style={{ marginRight: 8 }}>{harnessLabel(h)}</span>{message}</span></li>)}
        </ul>
      )}
      <Matrix harnesses={picked} className="ap-list ap-matrix">
        <MatrixGroup title="已安装" count={installedRows.length} labels={multi} harnesses={picked} />
        {installedRows.length ? installedRows.map(renderPlugin) : (
          <p className="ap-matrix-empty">{needle ? '没有符合条件的插件。' : picked.length === 1 && picked[0] === 'pi' ? '还没有已安装的资源包或本地扩展。' : '还没有第三方插件。'}</p>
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
    </>
  );
}
