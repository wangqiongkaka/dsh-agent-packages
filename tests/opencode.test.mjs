import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PackageManagerService } from '../src/service.mjs';
import { readOpenCodeConfig } from '../src/opencode.mjs';
import { parseMcpPreviewText, renderMcpForHarness, specFromRaw, validateDirectMcpConfig } from '../src/mcp-render.mjs';

for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'OPENCODE_DISABLE_CLAUDE_CODE', 'OPENCODE_DISABLE_CLAUDE_CODE_SKILLS']) delete process.env[key];
const file = async (path, content) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, content); };
const json = (path, value) => file(path, JSON.stringify(value));
const skill = (dir, name) => file(join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n内容`);
const builtins = ['dsh', 'codex', 'claude-code', 'antigravity', 'pi', 'opencode'].map(id => ({ id, kind: id, label: id }));
async function setup(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'ap-opencode-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = new PackageManagerService({ homeDir: home, dshHome: join(home, '.dsh'), root: join(home, 'store'), ...options });
  await service.init();
  return { home, service, dir: join(home, '.config', 'opencode'), cache: join(home, '.cache', 'opencode') };
}

test('Harness 目录：采用 provider 的顺序、改名、增删和类型，移除端不可读写，规则选择保留', async t => {
  let catalog = builtins;
  let entries = [];
  const { home, service } = await setup(t, { harnessCatalog: async () => catalog, customHarnesses: () => entries });
  const custom = { id: 'reclaude', label: '账号', kind: 'claude-code', command: 'claude', configDir: join(home, 'account') };
  entries = [custom];
  await skill(join(home, '.claude', 'skills'), 'hidden');
  await skill(join(home, 'account', 'skills'), 'account-only');
  await json(join(home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'hidden@tools': [{ version: '1' }] } });
  catalog = [{ id: 'opencode', kind: 'opencode', label: '我的 OpenCode' }, { ...custom, label: '工作账号' }, { id: 'dsh', kind: 'dsh', label: '原生' }];
  let state = await service.state();
  assert.deepEqual(state.harnesses.map(h => [h.id, h.label]), [['opencode', '我的 OpenCode'], ['reclaude', '工作账号'], ['dsh', '原生']]);
  assert.equal(state.skills.rows.find(row => row.name === 'account-only').harnesses.reclaude.path, join(home, 'account', 'skills', 'account-only'));
  assert.ok(state.skills.rows.every(row => !row.harnesses['claude-code']));
  assert.ok(state.plugins.plugins.every(row => !row.harnesses['claude-code']));
  assert.deepEqual(Object.keys(state.hooks), ['opencode', 'reclaude', 'dsh']);
  await assert.rejects(service.action({ type: 'mcp.save', key: 'no', harnesses: ['claude-code'], spec: { command: 'x' } }), /不支持|可写入/);
  await service.action({ type: 'rules.save', snippets: [{ id: 'account', title: '账号', content: '规则', harnesses: ['reclaude'] }] });
  catalog = builtins;
  state = await service.state();
  assert.equal(state.harnesses.find(h => h.id === 'opencode').label, 'opencode', '不缓存上次名称');
  assert.deepEqual(state.instructions.snippets[0].harnesses, ['reclaude']);
  assert.ok(!state.harnesses.some(h => h.id === 'reclaude'));
  catalog = [...builtins, { id: 'future', kind: 'future', label: '新类型' }];
  assert.match((await service.state()).harnessErrors[0], /新类型.*尚未适配/);
  catalog = [{ id: '../bad', kind: 'codex' }];
  await assert.rejects(service.state(), /目录格式错误/);
});

test('Harness 目录：旧 provider 兼容，读取失败不悄悄退回可写旧端', async t => {
  const { service } = await setup(t);
  assert.equal((await service.state()).harnesses.length, 6);
  service.harnessCatalog = async () => { throw new Error('provider 未就绪'); };
  await assert.rejects(service.state(), /provider 未就绪/);
  service.harnessCatalog = () => [];
  await assert.rejects(service.state(), /目录不可用/);
});

test('OpenCode MCP：V2 双文件合并、原文件编辑、移除全部同名项且保留注释和其他配置', async t => {
  const { service, dir } = await setup(t);
  const first = join(dir, 'opencode.json');
  const last = join(dir, 'opencode.jsonc');
  await json(first, { model: 'keep', mcp: { servers: { duplicate: { type: 'remote', url: 'https://first.test/mcp' }, first: { type: 'local', command: ['node', 'first.js'] } } } });
  await file(last, '{\n  // 必须保留\n  "model": "keep-too",\n  "mcp": { "timeout": { "request": 1000 }, "servers": { "duplicate": { "type": "local", "command": ["npx", "-y", "server"], "environment": { "TOKEN": "{env:TOKEN}", "MODE": "fast" }, "disabled": true, "cwd": "/tmp" } } },\n}\n');
  let state = await service.state();
  const original = state.mcp.rows.find(row => row.key === 'duplicate').harnesses.opencode;
  assert.equal(original.spec.command, 'npx');
  assert.deepEqual(original.spec.args, ['-y', 'server']);
  assert.deepEqual(original.spec.envRefs, ['TOKEN']);
  assert.deepEqual(original.spec.env, { MODE: 'fast' });
  assert.equal(original.extras.disabled, true);
  await service.action({ type: 'mcp.save', mode: 'edit', key: 'duplicate', harnesses: ['opencode'], spec: { command: 'node', args: ['next.js'], envRefs: ['OTHER'] } });
  const edited = (await readOpenCodeConfig(last)).data;
  assert.deepEqual(edited.mcp.servers.duplicate.command, ['node', 'next.js']);
  assert.equal(edited.mcp.servers.duplicate.environment.OTHER, '{env:OTHER}');
  assert.equal(edited.mcp.servers.duplicate.disabled, true);
  assert.equal(edited.mcp.servers.duplicate.cwd, '/tmp');
  assert.match(await readFile(last, 'utf8'), /\/\/ 必须保留/);
  assert.equal((await readOpenCodeConfig(first)).data.mcp.servers.duplicate.url, 'https://first.test/mcp');
  await service.action({ type: 'mcp.save', key: 'fresh', harnesses: ['opencode'], spec: { transport: 'http', url: 'https://new.test/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } } });
  assert.equal((await readOpenCodeConfig(last)).data.mcp.servers.fresh.headers.Authorization, 'Bearer {env:TOKEN}');
  await assert.rejects(service.action({ type: 'mcp.save', key: 'fresh', harnesses: ['opencode'], spec: { command: 'x' } }), /已存在/);
  await service.action({ type: 'mcp.remove', key: 'duplicate', harness: 'opencode' });
  state = await service.state();
  assert.ok(!state.mcp.rows.some(row => row.key === 'duplicate'));
  assert.equal((await readOpenCodeConfig(last)).data.mcp.timeout.request, 1000);
  assert.equal((await readOpenCodeConfig(first)).data.model, 'keep');
  await service.action({ type: 'mcp.save', mode: 'edit', key: 'first', harnesses: ['opencode'], configs: { opencode: { type: 'local', command: ['changed'], timeout: 900 } } });
  assert.deepEqual((await readOpenCodeConfig(first)).data.mcp.servers.first.command, ['changed']);
});

test('OpenCode MCP：旧版格式保留，不损坏 JSONC，也不回传原配置中的秘密', async t => {
  const { service, dir } = await setup(t);
  const path = join(dir, 'opencode.json');
  await json(path, { mcp: { old: { type: 'local', command: ['node'], enabled: false } }, plugin: [] });
  await service.action({ type: 'mcp.save', key: 'second', harnesses: ['opencode'], spec: { command: 'second' } });
  assert.deepEqual((await readOpenCodeConfig(path)).data.mcp.second.command, ['second']);
  assert.equal((await readOpenCodeConfig(path)).data.mcp.servers, undefined);
  const broken = '{"secret":"do-not-expose",';
  await file(path, broken);
  assert.doesNotMatch((await service.state()).mcp.errors.opencode, /do-not-expose/);
  await assert.rejects(service.action({ type: 'mcp.save', key: 'unsafe', harnesses: ['opencode'], spec: { command: 'x' } }), /JSONC/);
  assert.equal(await readFile(path, 'utf8'), broken);
  await json(path, { mcp: { servers: { invalid: null } } });
  assert.match((await service.state()).mcp.errors.opencode, /条目必须是对象/);
  await assert.rejects(service.action({ type: 'mcp.save', key: 'unsafe', harnesses: ['opencode'], spec: { command: 'x' } }), /条目必须是对象/);
});

test('OpenCode MCP：共享预览校验、命令数组与环境变量往返，额外字段保留', () => {
  const config = { type: 'local', command: ['node', 'server.js'], environment: { TOKEN: '{env:TOKEN}', OTHER: '{env:TOKEN}' }, disabled: true };
  const parsed = parseMcpPreviewText('opencode', 'demo', JSON.stringify(config));
  assert.deepEqual(parsed.spec.envRefs, ['TOKEN']);
  assert.equal(parsed.spec.env.OTHER, '${TOKEN}');
  assert.deepEqual(renderMcpForHarness('opencode', parsed.spec, config), config);
  const remote = { type: 'remote', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer {env:TOKEN}' }, oauth: false };
  assert.deepEqual(renderMcpForHarness('opencode', specFromRaw(remote), remote), remote);
  for (const config of [{ type: 'local', command: 'x' }, { type: 'local', command: [] }, { type: 'remote', command: ['x'], url: 'https://example.test' }, { type: 'local', command: ['x'], environment: { A: 1 } }, { type: 'local', command: ['x'], env: {} }, { type: 'remote', url: 'https://example.test', disabled: 'yes' }]) assert.throws(() => validateDirectMcpConfig('opencode', 'demo', config));
});

test('OpenCode Skills 与规则：本机来源、只读兼容目录、额外绝对路径、同步移除与规则导入', async t => {
  const { home, service, dir } = await setup(t);
  await skill(join(dir, 'skills'), 'own');
  await skill(join(home, '.agents', 'skills'), 'shared');
  await skill(join(home, '.claude', 'skills'), 'claude-shared');
  await skill(join(home, 'extra'), 'extra');
  await file(join(dir, 'skills', 'flat.md'), '---\ndescription: 平铺 Skill\n---\n内容');
  await json(join(dir, 'opencode.jsonc'), { skills: [join(home, 'extra'), './project-only', 'https://do-not-fetch.test/skills'] });
  let state = await service.state();
  for (const name of ['own', 'shared', 'claude-shared', 'extra', 'flat.md']) assert.ok(state.skills.rows.find(row => row.name === name)?.harnesses.opencode, name);
  assert.equal(state.skills.rows.find(row => row.name === 'shared').harnesses.opencode.shared, true);
  assert.equal(state.skills.rows.find(row => row.name === 'extra').harnesses.opencode.shared, true);
  assert.equal((await service.action({ type: 'skill.remove', name: 'shared', harness: 'opencode' })).ok, false);
  assert.equal((await service.action({ type: 'skill.sync', name: 'own', harnesses: ['pi'] })).ok, true);
  assert.equal((await service.action({ type: 'skill.remove', name: 'own', harness: 'opencode' })).ok, false, '保护跨端软链');
  await service.action({ type: 'skill.remove', name: 'own', harness: 'pi' });
  assert.equal((await service.action({ type: 'skill.remove', name: 'own', harness: 'opencode' })).ok, true);
  await service.action({ type: 'rules.save', snippets: [{ id: 'oc', title: 'OpenCode', content: '只写 OpenCode', harnesses: ['opencode'] }] });
  assert.equal(await readFile(join(dir, 'AGENTS.md'), 'utf8'), '只写 OpenCode\n');
  assert.equal((await service.action({ type: 'rules.import', harness: 'opencode' })).content, '只写 OpenCode\n');
  state = await service.state();
  assert.deepEqual(state.hooks.opencode, []);
  assert.equal(state.harnesses.find(h => h.id === 'opencode').hooksFile, undefined);
});

test('OpenCode 插件：本地扩展、包、npm 当前代、禁用及缺失诊断，绝不执行代码', async t => {
  const { home, service, dir, cache } = await setup(t);
  await file(join(dir, 'plugins', 'local.ts'), 'throw new Error("不得执行")');
  await file(join(dir, 'plugins', 'skip.d.ts'), '');
  await mkdir(join(dir, 'plugins', 'empty'), { recursive: true });
  await json(join(home, 'pkg', 'package.json'), { name: 'local-package', version: '2.0' });
  const root = join(cache, 'npm', '@team_tools@latest');
  await json(join(root, '1', 'node_modules', '@team', 'tools', 'package.json'), { name: '@team/tools', version: '1.0' });
  await json(join(root, '2', 'node_modules', '@team', 'tools', 'package.json'), { name: '@team/tools', version: '2.0' });
  await json(join(root, '3', 'node_modules', '@team', 'tools', 'package.json'), { name: '@team/tools', version: 'rejected' });
  await file(join(root, '3.rejected'), '');
  await json(join(dir, 'opencode.jsonc'), { plugins: ['../../pkg', '@team/tools', 'missing-plugin', '-local-package'] });
  const state = await service.state();
  const own = state.plugins.plugins.filter(row => row.harnesses.opencode);
  assert.deepEqual(own.map(row => row.name).sort(), ['@team/tools', 'local']);
  assert.equal(own.find(row => row.name === '@team/tools').harnesses.opencode.version, '2.0');
  assert.equal(own.find(row => row.name === 'local').harnesses.opencode.installPath, await realpath(join(dir, 'plugins', 'local.ts')));
  assert.equal(own.find(row => row.name === 'local').harnesses.opencode.source, own.find(row => row.name === 'local').harnesses.opencode.installPath);
  assert.match(state.plugins.errors.opencode, /未找到本地安装/);
  assert.ok(!state.hooks.opencode.length, '插件不伪装成可编辑 Hooks');
});

test('OpenCode 作用域包优先识别分层缓存，兼容旧目录并只报告缺失包名', async t => {
  const { service, dir, cache } = await setup(t);
  const manifest = (root, generation, name) => join(cache, 'npm', root, generation, 'node_modules', name, 'package.json');
  const name = '@team/review';
  await json(join(dir, 'opencode.json'), { plugin: [name, '@team/check@2', '@team/missing@1', 'https://example.org/repo?token=secret'] });
  await json(manifest('@team/review@latest', '100', name), { name, version: '1.0.0' });
  await json(manifest('@team/review@latest', '101', name), { name, version: 'rejected' });
  await file(join(cache, 'npm', '@team/review@latest', '101.rejected'), '');
  await json(manifest('@team_review@latest', '99', name), { name, version: 'old' });
  await json(manifest('@team/check@2', '1', '@team/check'), { name: '@team/check', version: '2.0.0' });
  const { plugins } = await service.state();
  assert.deepEqual(plugins.plugins.map(row => [row.name, row.harnesses.opencode.version]), [
    ['@team/check', '2.0.0'], [name, '1.0.0'],
  ]);
  assert.match(plugins.errors.opencode, /@team\/missing/);
  assert.doesNotMatch(plugins.errors.opencode, /@team\/(review|check)|example\.org|secret/);
});

test('OpenCode 同时读取 plugin 和 plugins，按真实路径去重，单个字段异常不影响另一项', async t => {
  const { home, service, dir, cache } = await setup(t);
  const local = join(home, '.hindsight', 'coding-agents');
  const file = join(dir, 'opencode.json');
  await json(join(local, 'package.json'), { name: '@team/agents', version: '0.9.1' });
  await json(join(cache, 'npm/@team/tools@latest/100/node_modules/@team/tools/package.json'), { name: '@team/tools', version: '5.3.3' });
  await json(file, { plugin: [local], plugins: ['@team/tools'] });
  const both = (await service.state()).plugins;
  assert.deepEqual(both.plugins.map(row => row.name), ['@team/agents', '@team/tools']);
  assert.equal(both.errors.opencode, undefined);
  await json(file, { plugin: [local], plugins: ['~/.hindsight/coding-agents'] });
  assert.equal((await service.state()).plugins.plugins.length, 1);
  for (const key of ['plugin', 'plugins']) {
    await json(file, { plugin: [local], plugins: ['@team/tools'], [key]: 'invalid' });
    const result = (await service.state()).plugins;
    assert.equal(result.errors.opencode, `OpenCode ${key} 必须是数组`);
    assert.deepEqual(result.plugins.map(row => row.name), [key === 'plugin' ? '@team/tools' : '@team/agents']);
  }
});
