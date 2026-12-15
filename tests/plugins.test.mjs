import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PackageManagerService } from '../src/service.mjs';

for (const key of ['OPENCODE_CONFIG', 'DSH_AGENTS_HOME', 'DSH_BUNDLED_SKILL_DIR']) delete process.env[key];

async function setup(t, kinds) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'ap-plugins-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = new PackageManagerService({
    homeDir: home, dshHome: join(home, '.dsh'), root: join(home, 'data'),
    codexConfigDir: join(home, 'codex'), claudeConfigDir: join(home, 'claude'),
    piConfigDir: join(home, 'pi'), opencodeConfigDir: join(home, 'opencode'),
    harnessCatalog: kinds.map(id => ({ id, kind: id })),
  });
  await service.init();
  const paths = await service.currentHarnessPaths();
  const file = async (path, data) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof data === 'string' ? data : JSON.stringify(data));
  };
  const skill = (root, name) => file(join(root, name, 'SKILL.md'), '---\nname: ' + name + '\n---\n');
  return { home, paths, service, file, skill };
}

const entry = (state, name, id) => state.plugins.plugins.find(row => row.name === name)?.harnesses[id];
const hooks = event => ({ hooks: { [event]: [{ command: 'echo ' + event }] } });

test('Codex 共享当前版本和清单，优先 local、按语义版本选目录，缺失缓存只报错', async t => {
  const { paths, service, file, skill } = await setup(t, ['codex']);
  const root = join(paths.codex.configDir, 'plugins/cache/tools');
  const config = ['dual', 'multi', 'absent'].map(name => '[plugins."' + name + '@tools"] # 插件\nenabled = true\n').join('\n');
  await file(paths.codex.mcpFile, config);
  for (const version of ['1.9.0', '1.10.0-beta.1', '1.10.0']) {
    await skill(join(root, 'multi', version, 'skills'), 'helper-' + version);
  }
  await file(join(root, 'multi', '9.0.0'), '不是目录');
  await skill(join(root, 'dual/99.0.0/skills'), 'old');
  const local = join(root, 'dual/local');
  await file(join(local, '.claude-plugin/plugin.json'), { version: 'wrong', hooks: hooks('Wrong') });
  await file(join(local, '.codex-plugin/plugin.json'), { version: '2.1.0', skills: './extra', hooks: hooks('Stop'), mcpServers: './tools.json' });
  await skill(join(local, 'extra'), 'right');
  await file(join(local, '.mcp.json'), { mcpServers: { ignored: {} } });
  await file(join(local, 'tools.json'), { mcpServers: { lint: { command: 'do-not-expose' } } });
  const state = await service.state();
  assert.equal(entry(state, 'multi', 'codex').version, '1.10.0');
  const dual = entry(state, 'dual', 'codex');
  assert.equal(dual.version, '2.1.0');
  assert.deepEqual(dual.skills, ['right']);
  assert.deepEqual(dual.hooks, ['Stop']);
  assert.deepEqual(dual.mcpServers, ['lint']);
  assert.deepEqual(state.mcp.rows, []);
  assert.doesNotMatch(JSON.stringify(state), /do-not-expose/);
  assert.deepEqual(state.skills.rows.map(row => row.name), ['helper-1.10.0', 'right']);
  assert.deepEqual(state.hooks.codex.map(h => h.event), ['Stop']);
  assert.equal(entry(state, 'absent', 'codex'), undefined);
  assert.match(state.plugins.errors.codex, /absent@tools/);
  await mkdir(join(root, 'absent/local'), { recursive: true });
  const refreshed = await service.state();
  assert.deepEqual(refreshed.plugins.errors, {});
  assert.ok(entry(refreshed, 'absent', 'codex'));
  assert.equal(await readFile(paths.codex.mcpFile, 'utf8'), config);
});

test('Claude 只列全局插件，停用内容可查；同名 Skill 不因普通目录优先而丢失，MCP 只返回名称', async t => {
  const { home, paths, service, file, skill } = await setup(t, ['claude-code']);
  const claude = paths['claude-code'];
  const root = join(home, 'disabled');
  const user = join(home, 'user');
  const project = { scope: 'project', installPath: join(home, 'project') };
  await file(join(claude.pluginsDir, 'installed_plugins.json'), { plugins: {
    'off@tools': [{ scope: 'user', installPath: root }],
    'ok@tools': [project, { scope: 'user', installPath: user }],
    'private@tools': [project], 'personal@tools': { scope: 'local', installPath: root },
  } });
  await file(join(claude.configDir, 'settings.json'), { enabledPlugins: { 'off@tools': false } });
  await skill(join(claude.skillsDir), 'same');
  await skill(join(user, 'skills'), 'same');
  await skill(join(root, 'skills'), 'inspect-only');
  await file(join(project.installPath, 'hooks/hooks.json'), hooks('Project'));
  await file(join(root, '.claude-plugin/plugin.json'), {
    hooks: ['./events.json'], mcpServers: ['./other.json', { inline: { command: 'do-not-expose' } }],
  });
  await file(join(root, 'events.json'), hooks('PreToolUse'));
  await file(join(root, '.mcp.json'), { mcpServers: { shared: { env: { KEY: 'do-not-expose' } } } });
  await file(join(root, 'other.json'), { shared: {}, extra: { url: 'do-not-expose' } });
  const state = await service.state();
  assert.deepEqual(state.plugins.plugins.map(row => row.id), ['off@tools', 'ok@tools']);
  const off = entry(state, 'off', 'claude-code');
  assert.equal(off.enabled, false);
  assert.deepEqual(off.skills, ['inspect-only']);
  assert.deepEqual(off.hooks, ['PreToolUse']);
  assert.deepEqual(off.mcpServers, ['extra', 'inline', 'shared']);
  assert.deepEqual(entry(state, 'ok', 'claude-code').skills, ['same']);
  assert.deepEqual(state.skills.rows.map(row => row.name), ['same']);
  assert.equal(state.skills.rows[0].harnesses['claude-code'].plugin, '');
  assert.deepEqual(state.hooks['claude-code'], []);
  assert.deepEqual(state.mcp.rows, []);
  assert.doesNotMatch(JSON.stringify(state), /do-not-expose/);
});

test('Antigravity 使用专属清单和 MCP，Pi 只归属筛选后的包内 Skills，不推断其他端资源', async t => {
  const { paths, service, file, skill } = await setup(t, ['pi', 'antigravity', 'opencode']);
  const agy = join(paths.antigravity.pluginsDir, 'demo');
  await file(join(agy, '.antigravity-plugin/plugin.json'), { version: '2' });
  await file(join(agy, 'plugin.json'), { version: '1' });
  await file(join(agy, 'mcp_config.json'), { mcpServers: { agy: { serverUrl: 'do-not-expose' } } });
  await file(join(agy, '.mcp.json'), { mcpServers: { ignored: {} } });
  await file(join(agy, 'hooks.json'), hooks('PreInvocation'));
  await file(join(paths.pi.configDir, 'settings.json'), { packages: [{ source: './pkg', skills: ['!skills/drop/**'] }] });
  const pkg = join(paths.pi.configDir, 'pkg');
  await file(join(pkg, 'package.json'), { name: 'alias', pi: { skills: ['./skills'] } });
  await file(join(pkg, '.claude-plugin/plugin.json'), { name: 'demo', mcpServers: { ignored: {} } });
  await file(join(pkg, 'hooks/hooks.json'), hooks('Wrong'));
  await skill(join(pkg, 'skills'), 'keep');
  await skill(join(pkg, 'skills'), 'drop');
  await file(join(paths.opencode.configDir, 'plugins/demo/package.json'), { name: 'demo' });
  await file(join(paths.opencode.configDir, 'plugins/demo/.mcp.json'), { mcpServers: { ignored: {} } });
  const state = await service.state();
  assert.equal(state.plugins.plugins.length, 1);
  const { antigravity, pi, opencode } = state.plugins.plugins[0].harnesses;
  assert.equal(antigravity.version, '2');
  assert.deepEqual(antigravity.hooks, ['PreInvocation']);
  assert.deepEqual(antigravity.mcpServers, ['agy']);
  assert.deepEqual(pi.skills, ['keep']);
  assert.deepEqual(pi.hooks, []);
  assert.deepEqual(pi.mcpServers, []);
  assert.deepEqual(opencode.mcpServers, []);
  assert.doesNotMatch(JSON.stringify(state), /do-not-expose/);
});

test('插件声明路径和软链不能越界，损坏配置不泄露原文，不影响同插件其他来源', async t => {
  const { home, paths, service, file, skill } = await setup(t, ['claude-code']);
  const root = join(home, 'pkg');
  await file(join(paths['claude-code'].pluginsDir, 'installed_plugins.json'), { plugins: { sample: [{ installPath: root }] } });
  await file(join(root, '.claude-plugin/plugin.json'), {
    hooks: ['../outside.json', './ok.json'], mcpServers: ['./link.json', './broken.json', { safe: {} }],
  });
  await file(join(home, 'outside.json'), { mcpServers: { leaked: {} }, ...hooks('Wrong') });
  await symlink(join(home, 'outside.json'), join(root, 'link.json'));
  await file(join(root, 'broken.json'), '{"secret":"do-not-expose",');
  await file(join(root, 'ok.json'), hooks('Stop'));
  await skill(join(root, 'skills'), 'good');
  const state = await service.state();
  const pkg = entry(state, 'sample', 'claude-code');
  assert.deepEqual(pkg.mcpServers, ['safe']);
  assert.deepEqual(pkg.skills, ['good']);
  assert.deepEqual(pkg.hooks, ['Stop']);
  assert.match(state.plugins.errors['claude-code'], /越界/);
  assert.match(state.plugins.errors['claude-code'], /JSON/);
  assert.doesNotMatch(JSON.stringify(state), /do-not-expose|leaked|Wrong/);
});

test('一次刷新只读一次公共配置、插件记录和清单，下次刷新重读，互不混用各端配置', async t => {
  const { home, paths, service, file, skill } = await setup(t, ['codex', 'claude-code', 'pi', 'opencode']);
  const codex = join(paths.codex.configDir, 'plugins/cache/tools/sample/local');
  const claude = join(home, 'claude-sample');
  const files = new Map([
    [paths.codex.mcpFile, '[plugins."sample@tools"]\nenabled = true\n'],
    [join(codex, '.codex-plugin/plugin.json'), { version: '1', hooks: hooks('Stop') }],
    [join(paths['claude-code'].pluginsDir, 'installed_plugins.json'), { plugins: { 'sample@tools': { installPath: claude } } }],
    [join(paths['claude-code'].configDir, 'settings.json'), { enabledPlugins: { 'sample@tools': true } }],
    [join(claude, '.claude-plugin/plugin.json'), { version: '2', hooks: hooks('Start') }],
    [join(claude, '.mcp.json'), { mcpServers: { readOnce: {} } }],
    [join(paths.pi.configDir, 'settings.json'), { packages: ['./sample'] }],
    [join(paths.pi.configDir, 'sample/package.json'), { name: 'sample' }],
    [paths.opencode.mcpFile, { plugins: [] }],
  ]);
  for (const [path, content] of files) await file(path, content);
  await skill(join(claude, 'skills'), 'shared');
  const { default: fs } = await import('node:fs/promises');
  const { syncBuiltinESMExports } = await import('node:module');
  const spy = t.mock.method(fs, 'readFile');
  syncBuiltinESMExports();
  t.after(() => { spy.mock.restore(); syncBuiltinESMExports(); });
  const counts = () => [...files.keys()].map(file => spy.mock.calls.filter(call => call.arguments[0] === file).length);
  const first = await service.state();
  assert.deepEqual(counts(), [...files.keys()].map(() => 1));
  assert.deepEqual(entry(first, 'sample', 'claude-code').hooks, ['Start']);
  assert.deepEqual(entry(first, 'sample', 'codex').hooks, ['Stop']);
  assert.equal(first.skills.rows[0].name, 'shared');
  await file(join(paths['claude-code'].configDir, 'settings.json'), { enabledPlugins: { 'sample@tools': false } });
  const second = await service.state();
  assert.deepEqual(counts(), [...files.keys()].map(() => 2));
  assert.equal(entry(second, 'sample', 'claude-code').enabled, false);
  assert.ok(second.skills.rows.every(row => row.name !== 'shared'));
  assert.deepEqual(second.hooks['claude-code'], []);
  assert.deepEqual(second.hooks.codex.map(h => h.event), ['Stop']);
});

test('自定义 Codex 复用同一类型的解析器，分别读取版本、启停状态、Skills 和 MCP', async t => {
  const { home, paths, service, file, skill } = await setup(t, ['codex']);
  const alt = join(home, 'alt');
  service.customHarnesses = [{ id: 'work', kind: 'codex', command: 'codex', configDir: alt }];
  service.harnessCatalog.unshift({ id: 'work', kind: 'codex' });
  for (const [name, dir] of [['work', alt], ['codex', paths.codex.configDir]]) {
    const root = join(dir, 'plugins/cache/market/same/local');
    await file(join(dir, 'config.toml'), "[plugins.'same@market']\nenabled = " + (name === 'work') + '\n');
    await file(join(root, '.codex-plugin/plugin.json'), { version: name, mcpServers: { [name]: {} }, hooks: hooks('Stop') });
    await skill(join(root, 'skills'), name);
  }
  const state = await service.state();
  assert.equal(state.plugins.plugins.length, 1);
  const { work, codex } = state.plugins.plugins[0].harnesses;
  assert.deepEqual([work.version, work.enabled, work.skills, work.mcpServers], ['work', true, ['work'], ['work']]);
  assert.deepEqual([codex.version, codex.enabled, codex.skills, codex.mcpServers], ['codex', false, ['codex'], ['codex']]);
  assert.deepEqual(state.skills.rows.map(row => row.name), ['work']);
  assert.deepEqual(state.hooks.codex, []);
  assert.equal(state.hooks.work[0].editable, false);
  await assert.rejects(service.action({ type: 'skill.sync', name: 'work', harnesses: ['codex'] }), /只来自插件/);
});

test('可移植清单读取根目录 mcp.json，不混入同目录其他端的 MCP 文件', async t => {
  const { paths, service, file } = await setup(t, ['codex', 'antigravity']);
  await file(paths.codex.mcpFile, '[plugins."portable@market"]\nenabled = true\n');
  for (const dir of [join(paths.codex.configDir, 'plugins/cache/market/portable/local'), join(paths.antigravity.pluginsDir, 'portable')]) {
    await file(join(dir, 'plugin.json'), { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', version: '3.2.1' });
    await file(join(dir, 'mcp.json'), { mcpServers: { portable: { type: 'stdio', command: 'do-not-expose' } } });
    await file(join(dir, '.mcp.json'), { mcpServers: { ignored: {} } });
    await file(join(dir, 'mcp_config.json'), { mcpServers: { ignored: {} } });
  }
  const state = await service.state();
  assert.equal(state.plugins.plugins.length, 1);
  for (const id of ['codex', 'antigravity']) {
    assert.deepEqual(entry(state, 'portable', id).mcpServers, ['portable']);
    assert.equal(entry(state, 'portable', id).version, '3.2.1');
  }
  assert.doesNotMatch(JSON.stringify(state), /do-not-expose|ignored/);
});

test('Pi 本地扩展与同名 OpenCode 资源包独立列出，不混合内容', async t => {
  const { paths, service, file } = await setup(t, ['opencode', 'pi']);
  await file(join(paths.pi.configDir, 'extensions/shared.ts'), 'throw new Error("不得运行")');
  await file(join(paths.opencode.configDir, 'plugins/shared/package.json'), { name: 'shared' });
  const { plugins } = await service.state();
  assert.equal(plugins.plugins.length, 2);
  assert.ok(plugins.plugins.every(row => Object.keys(row.harnesses).length === 1));
});

test('清单和配置错误按来源隔离，保留可读的插件、默认资源及其他端', async t => {
  const { paths, service, file, skill } = await setup(t, ['codex', 'claude-code', 'antigravity']);
  const broken = '{"secret":"do-not-expose",';
  await file(paths.codex.mcpFile, '[plugins."tool@tools"]\nenabled = true\n');
  const root = join(paths.codex.configDir, 'plugins/cache/tools/tool/local');
  await file(join(root, 'plugin.json'), broken);
  await file(join(root, '.codex-plugin/plugin.json'), { version: '1.0.0', skills: './extra', hooks: hooks('Stop') });
  await skill(join(root, 'extra'), 'valid');
  await file(join(paths['claude-code'].pluginsDir, 'installed_plugins.json'), broken);
  const agy = join(paths.antigravity.pluginsDir, 'intact');
  await file(join(agy, 'mcp_config.json'), { mcpServers: { valid: {} } });
  const state = await service.state();
  const plugin = entry(state, 'tool', 'codex');
  assert.equal(plugin.version, '1.0.0');
  assert.deepEqual(plugin.skills, ['valid']);
  assert.deepEqual(plugin.hooks, ['Stop']);
  assert.deepEqual(entry(state, 'intact', 'antigravity').mcpServers, ['valid']);
  assert.match(state.plugins.errors['claude-code'], /JSON/);
  assert.doesNotMatch(JSON.stringify(state), /do-not-expose/);
});

test('启用配置损坏时保留安装记录和详情，状态未知，不把插件内容算入全局', async t => {
  const { home, paths, service, file, skill } = await setup(t, ['claude-code', 'antigravity']);
  const root = join(home, 'example');
  const agy = paths.antigravity.pluginsDir;
  await file(join(paths['claude-code'].pluginsDir, 'installed_plugins.json'), { plugins: { 'demo@tools': [{ scope: 'managed', installPath: root }] } });
  await file(join(paths['claude-code'].configDir, 'settings.json'), '{"token":"do-not-expose",');
  await file(join(dirname(agy), 'config.json'), { plugins: [] });
  for (const dir of [root, join(agy, 'demo')]) {
    await file(join(dir, 'hooks/hooks.json'), hooks('Stop'));
    await skill(join(dir, 'skills'), 'inspect');
  }
  const state = await service.state();
  for (const id of ['claude-code', 'antigravity']) {
    const item = entry(state, 'demo', id);
    assert.equal(item.enabled, null);
    assert.deepEqual(item.skills, ['inspect']);
    assert.deepEqual(item.hooks, ['Stop']);
    assert.deepEqual(state.hooks[id], []);
    assert.ok(state.plugins.errors[id]);
  }
  assert.deepEqual(state.skills.rows, []);
  assert.doesNotMatch(JSON.stringify(state), /do-not-expose/);
});
