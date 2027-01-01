import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PackageManagerService } from '../src/service.mjs';
import { readCodexMcpServers, readJsonMcpServers } from '../src/config-editors.mjs';
import { specFromRaw } from '../src/mcp.mjs';
import { readHarnessClaudeCommand, readHarnessClaudeConfigDir, readHarnessCodexCommand, readHarnessCodexConfigDir, readHarnessCustomHarnesses } from '../src/claude-command.mjs';

// 测试只用临时目录，避免经环境变量读到本机真实的 Claude / Codex 配置
delete process.env.CLAUDE_CONFIG_DIR;
for (const key of ['OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) delete process.env[key];
delete process.env.CODEX_HOME;
delete process.env.PI_CODING_AGENT_DIR;
delete process.env.DSH_AGENTS_HOME;
delete process.env.DSH_BUNDLED_SKILL_DIR;

async function setup(t, prefix, options = {}) {
  const base = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(base, { recursive: true, force: true }));
  const homeDir = join(base, 'home');
  const dshHome = join(homeDir, '.dsh');
  const service = new PackageManagerService({ root: join(dshHome, 'dsh-agent-packages'), homeDir, dshHome, ...options });
  await service.init();
  return { base, homeDir, dshHome, service };
}

const exists = async p => { try { await lstat(p); return true; } catch { return false; } };

async function makeSkill(dir, name) {
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
}

test('Skills：按名称合并 4 端；各端副本不同标为不一致，失效软链标出；保留 trashDir 并拒绝旧的 skill.toggle', async t => {
  const { homeDir, dshHome, service } = await setup(t, 'ap-skills-');
  const claudeSkills = join(homeDir, '.claude', 'skills');
  await makeSkill(claudeSkills, 'notes');
  await makeSkill(claudeSkills, 'dup');
  await makeSkill(join(homeDir, '.codex', 'skills'), 'dup');
  const { symlink } = await import('node:fs/promises');
  await mkdir(join(homeDir, '.gemini', 'config', 'skills'), { recursive: true });
  await symlink(join(homeDir, 'missing'), join(homeDir, '.gemini', 'config', 'skills', 'dup'));

  const state = await service.state();
  assert.deepEqual(state.skills.rows.map(r => r.name), ['dup', 'notes']);
  const dup = state.skills.rows.find(r => r.name === 'dup');
  assert.equal(dup.consistent, false);
  assert.equal(dup.harnesses.antigravity.broken, true);
  assert.equal(state.skills.rows.find(r => r.name === 'notes').complete, false);
  assert.equal('providedBy' in dup, false, '不再区分是否由插件提供');
  assert.equal(state.trashDir, join(dshHome, 'dsh-agent-packages', 'trash'));

  await assert.rejects(() => service.action({ type: 'skill.toggle', name: 'notes', harness: 'codex', on: true }), /不支持的操作类型/);
  assert.equal(await exists(join(homeDir, '.codex', 'skills', 'notes')), false);
});

test('Skills 同步：只加不删，在没有的端建软链指向实体目录；已有的端不覆盖，失效软链替换，单端失败不影响其他端', async t => {
  const { homeDir, dshHome, service } = await setup(t, 'ap-skill-sync-');
  const { readlink, realpath, symlink } = await import('node:fs/promises');
  const claudeSkills = join(homeDir, '.claude', 'skills');
  const codexSkills = join(homeDir, '.codex', 'skills');
  const agySkills = join(homeDir, '.gemini', 'config', 'skills');
  await makeSkill(claudeSkills, 'notes');
  await makeSkill(codexSkills, 'notes');
  await writeFile(join(claudeSkills, 'notes', 'SKILL.md'), 'claude 自己的副本');
  await mkdir(agySkills, { recursive: true });
  await symlink(join(homeDir, 'missing'), join(agySkills, 'notes'));
  // DSH 的 skills 路径被一个普通文件占住，让这一端失败
  await writeFile(join(dshHome, 'skills'), 'not a dir');

  const before = (await service.state()).skills.rows.find(r => r.name === 'notes');
  assert.equal(before.source, await realpath(join(codexSkills, 'notes')), '同步源按端顺序取第一个实体目录');

  const result = await service.action({ type: 'skill.sync', name: 'notes', harnesses: ['claude-code', 'antigravity', 'dsh'] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.steps.map(s => [s.harness, s.status]), [['claude-code', 'error'], ['antigravity', 'ok'], ['dsh', 'error']]);
  assert.match(result.steps[0].detail, /已有「notes」，不覆盖/);
  assert.match(result.message, /有 2 端同步失败，已同步到 Antigravity/);
  assert.equal(await readFile(join(claudeSkills, 'notes', 'SKILL.md'), 'utf8'), 'claude 自己的副本', '已有的端不动');
  assert.equal(await readlink(join(agySkills, 'notes')), before.source, '失效软链换成指向同步源');
  assert.equal(result.state.skills.rows.find(r => r.name === 'notes').harnesses.antigravity.broken, false);

  await rm(join(dshHome, 'skills'));
  const ok = await service.action({ type: 'skill.sync', name: 'notes', harnesses: ['dsh'] });
  assert.equal(ok.ok, true);
  assert.equal(ok.message, '已把「notes」同步到 DSH 原生');
  assert.equal(await readlink(join(dshHome, 'skills', 'notes')), before.source, '没有 Skills 目录时自动创建');

  await assert.rejects(() => service.action({ type: 'skill.sync', name: '../notes', harnesses: ['dsh'] }), /本机没有名为/);
  // 中文、带空格的目录名照常同步
  await makeSkill(codexSkills, '写作 助手');
  assert.equal((await service.action({ type: 'skill.sync', name: '写作 助手', harnesses: ['dsh'] })).ok, true);
  assert.equal(await readlink(join(dshHome, 'skills', '写作 助手')), await realpath(join(codexSkills, '写作 助手')));
  await assert.rejects(() => service.action({ type: 'skill.sync', name: 'notes', harnesses: ['nope'] }), /不支持的 Harness/);
  await assert.rejects(() => service.action({ type: 'skill.sync', name: 'notes', harnesses: [] }), /至少选择一个/);
  await assert.rejects(() => service.action({ type: 'skill.sync', name: 'ghost', harnesses: ['dsh'] }), /本机没有名为「ghost」/);
});

test('Skills 移除：软链与失效软链直接删除不动源目录；实体目录有跨端软链依赖时拒绝；无依赖实体目录移入回收目录可恢复；插件 Skill 与非法路径拒绝', async t => {
  const { homeDir, service } = await setup(t, 'ap-skill-remove-');
  const { readdir, realpath, symlink } = await import('node:fs/promises');
  const claudeSkills = join(homeDir, '.claude', 'skills');
  const codexSkills = join(homeDir, '.codex', 'skills');
  const agySkills = join(homeDir, '.gemini', 'config', 'skills');
  await makeSkill(claudeSkills, 'notes');
  await writeFile(join(claudeSkills, 'notes', 'SKILL.md'), 'claude notes content');
  await mkdir(codexSkills, { recursive: true });
  await symlink(await realpath(join(claudeSkills, 'notes')), join(codexSkills, 'notes'));
  await mkdir(agySkills, { recursive: true });
  await symlink(join(homeDir, 'missing'), join(agySkills, 'stale'));

  const claudeDir = join(homeDir, '.claude');
  const tidyDir = join(claudeDir, 'plugins', 'cache', 'tools', 'tidy', '1.0.0');
  await makeSkill(join(tidyDir, 'skills'), 'tidy-helper');
  await writeFile(join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    plugins: { 'tidy@tools': [{ scope: 'user', version: '1.0.0', installPath: tidyDir }] },
  }));

  // 1. 有跨端软链指向实体目录时拒绝删除
  const blocked = await service.action({ type: 'skill.remove', name: 'notes', harness: 'claude-code' });
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /Codex 的软链指向这个目录/);
  assert.equal(await exists(join(claudeSkills, 'notes')), true);

  // 2. 删除软链：只删软链本身，不动源目录
  const unlinked = await service.action({ type: 'skill.remove', name: 'notes', harness: 'codex' });
  assert.equal(unlinked.ok, true);
  assert.equal(await exists(join(codexSkills, 'notes')), false);
  assert.equal(await readFile(join(claudeSkills, 'notes', 'SKILL.md'), 'utf8'), 'claude notes content');

  // 3. 无依赖后删除实体目录：移入回收目录且内容完整可恢复
  const trashed = await service.action({ type: 'skill.remove', name: 'notes', harness: 'claude-code' });
  assert.equal(trashed.ok, true);
  assert.match(trashed.message, /移入回收目录/);
  assert.equal(await exists(join(claudeSkills, 'notes')), false);
  const trashRoot = trashed.state.trashDir;
  const stamps = await readdir(trashRoot);
  assert.equal(stamps.length, 1);
  assert.equal(await readFile(join(trashRoot, stamps[0], 'claude-code', 'notes', 'SKILL.md'), 'utf8'), 'claude notes content');

  // 4. 删除失效软链
  const rmStale = await service.action({ type: 'skill.remove', name: 'stale', harness: 'antigravity' });
  assert.equal(rmStale.ok, true);
  assert.match(rmStale.message, /失效软链/);
  assert.equal(await exists(join(agySkills, 'stale')), false);
  assert.equal(rmStale.state.skills.rows.some(r => r.name === 'stale'), false);

  // 5. 不存在的端幂等返回；插件 Skill 与非法参数拒绝
  const noop = await service.action({ type: 'skill.remove', name: 'notes', harness: 'dsh' });
  assert.equal(noop.ok, true);
  assert.match(noop.message, /无需操作/);

  const pluginBlocked = await service.action({ type: 'skill.remove', name: 'tidy-helper', harness: 'claude-code' });
  assert.equal(pluginBlocked.ok, false);
  assert.match(pluginBlocked.message, /来自插件 tidy/);
  assert.equal(await exists(join(tidyDir, 'skills', 'tidy-helper')), true);

  const badName = await service.action({ type: 'skill.remove', name: '../notes', harness: 'codex' });
  assert.equal(badName.ok, false);
  assert.match(badName.message, /Skill 名称不合法/);
  await assert.rejects(() => service.action({ type: 'skill.remove', name: 'notes', harness: 'nope' }), /不支持的 Harness/);
});

test('MCP：添加按所选端跨格式写入，已存在则拒绝；编辑只改一个端并保留未建模字段；格子只能移除，不再同步', async t => {
  const { homeDir, service } = await setup(t, 'ap-mcp-');
  const claudeFile = join(homeDir, '.claude.json');
  await writeFile(claudeFile, JSON.stringify({
    theme: 'dark',
    mcpServers: { 'Chrome-DevTools': { type: 'stdio', command: 'npx', args: ['chrome-devtools-mcp'], env: { TOKEN: '${TOKEN}', MODE: 'fast' }, alwaysLoad: true } },
  }, null, 2) + '\n');
  const codexFile = join(homeDir, '.codex', 'config.toml');

  let state = await service.state();
  assert.deepEqual(state.mcp.rows.map(r => r.key), ['Chrome-DevTools']);

  // 不再提供点格子同步
  await assert.rejects(() => service.action({ type: 'mcp.toggle', key: 'Chrome-DevTools', harness: 'codex', on: true }), /不支持的操作类型/);

  // 编辑时勾选 Codex：${TOKEN} 转成 env_vars，具体值进 env
  const on = await service.action({
    type: 'mcp.save',
    key: 'Chrome-DevTools',
    harnesses: ['codex'],
    spec: { transport: 'stdio', command: 'npx', args: ['chrome-devtools-mcp'], env: { MODE: 'fast' }, envRefs: ['TOKEN'] },
  });
  assert.equal(on.ok, true);
  const codex = (await readCodexMcpServers(codexFile))['Chrome-DevTools'];
  assert.equal(codex.command, 'npx');
  assert.deepEqual(codex.env_vars, ['TOKEN']);
  assert.equal(codex.env.MODE, 'fast');
  assert.equal(on.state.mcp.rows[0].consistent, true, '归一化后两端定义一致');

  // 不做跨端同步：添加时 key 已在所选端存在则拒绝；编辑只能改一个已有该 key 的端
  await assert.rejects(() => service.action({ type: 'mcp.save', key: 'Chrome-DevTools', harnesses: ['claude-code', 'antigravity'], spec: { command: 'x' } }), /在 Claude Code、Codex 已存在|在 Claude Code 已存在/);
  await assert.rejects(() => service.action({ type: 'mcp.save', mode: 'edit', key: 'Chrome-DevTools', harnesses: ['claude-code', 'codex'], spec: { command: 'x' } }), /编辑只能修改一个已有该 MCP 的端/);
  await assert.rejects(() => service.action({ type: 'mcp.save', mode: 'edit', key: 'Chrome-DevTools', harnesses: ['antigravity'], spec: { command: 'x' } }), /编辑只能修改一个已有该 MCP 的端/);
  assert.equal((await readJsonMcpServers(join(homeDir, '.gemini', 'config', 'mcp_config.json')))['Chrome-DevTools'], undefined, '被拒绝时不写入任何端');

  // 编辑 Claude：alwaysLoad 等未建模字段保留，无关配置不动
  await service.action({
    type: 'mcp.save',
    mode: 'edit',
    key: 'Chrome-DevTools',
    harnesses: ['claude-code'],
    spec: { transport: 'stdio', command: 'npx', args: ['chrome-devtools-mcp', '--headless'], env: { MODE: 'fast' }, envRefs: ['TOKEN'] },
  });
  const claude = JSON.parse(await readFile(claudeFile, 'utf8'));
  assert.equal(claude.theme, 'dark');
  assert.equal(claude.mcpServers['Chrome-DevTools'].alwaysLoad, true);
  assert.deepEqual(claude.mcpServers['Chrome-DevTools'].args, ['chrome-devtools-mcp', '--headless']);
  assert.equal((await service.state()).mcp.rows[0].consistent, false, 'args 不同后标为不一致');

  // 手工新增只写所选端
  await service.action({ type: 'mcp.save', key: 'local-api', harnesses: ['antigravity'], spec: { transport: 'http', url: 'https://example.com/mcp' } });
  assert.equal((await readJsonMcpServers(join(homeDir, '.gemini', 'config', 'mcp_config.json')))['local-api'].url, 'https://example.com/mcp');
  await assert.rejects(() => service.action({ type: 'mcp.save', key: 'x', harnesses: [], spec: { command: 'x' } }), /至少选择一个可写入 MCP 的端/);
  await assert.rejects(() => service.action({ type: 'mcp.save', key: 'bad key', harnesses: ['codex'], spec: { command: 'x' } }), /MCP key/);

  // 按端不同的变量：同一 key 在各端写入各自的值；只是变量值不同仍算一致
  const base = { transport: 'stdio', command: 'node', args: ['mcp-server.js'] };
  await service.action({
    type: 'mcp.save',
    key: 'hindsight',
    harnesses: ['codex', 'claude-code'],
    spec: { ...base, env: { HINDSIGHT_MCP_HARNESS: 'codex' } },
    specs: { 'claude-code': { ...base, env: { HINDSIGHT_MCP_HARNESS: 'claude-code' } } },
  });
  assert.equal((await readCodexMcpServers(codexFile)).hindsight.env.HINDSIGHT_MCP_HARNESS, 'codex');
  assert.equal(JSON.parse(await readFile(claudeFile, 'utf8')).mcpServers.hindsight.env.HINDSIGHT_MCP_HARNESS, 'claude-code');
  assert.equal((await service.state()).mcp.rows.find(r => r.key === 'hindsight').consistent, true, '只是变量值不同算一致');

  // 移除：只删该端的这个 key，其他条目不动
  const off = await service.action({ type: 'mcp.remove', key: 'Chrome-DevTools', harness: 'codex' });
  assert.equal(off.ok, true);
  assert.equal((await readCodexMcpServers(codexFile))['Chrome-DevTools'], undefined);
  assert.equal((await readCodexMcpServers(codexFile)).hindsight.command, 'node');
  // 该端没有这个 key：不报错也不写文件
  const dsh = await service.action({ type: 'mcp.remove', key: 'Chrome-DevTools', harness: 'dsh' });
  assert.match(JSON.stringify(dsh), /无需操作/);
});

test('MCP：Codex 内联表 http_headers 与 env_http_headers 正确读取与写回，不按字符展开', async t => {
  const { homeDir, service } = await setup(t, 'ap-codex-inline-headers-');
  const codexFile = join(homeDir, '.codex', 'config.toml');
  await mkdir(join(homeDir, '.codex'), { recursive: true });
  await writeFile(codexFile, [
    '[mcp_servers.api-to-mcp]',
    'url = "http://127.0.0.1:8088/mcp"',
    'http_headers = { Authorization = "Bearer demo-token", "X-Team" = "codex" }',
    'env_http_headers = { Authorization = "API_KEY_ENV" }',
    '',
  ].join('\n'));

  const state = await service.state();
  const row = state.mcp.rows.find(r => r.key === 'api-to-mcp');
  assert.ok(row?.harnesses.codex);
  assert.deepEqual(row.harnesses.codex.spec.headers, { Authorization: 'Bearer demo-token', 'X-Team': 'codex' });
  assert.deepEqual(row.harnesses.codex.extras, { env_http_headers: { Authorization: 'API_KEY_ENV' } });

  await service.action({
    type: 'mcp.save',
    mode: 'edit',
    key: 'api-to-mcp',
    harnesses: ['codex'],
    spec: { ...row.harnesses.codex.spec, url: 'http://127.0.0.1:9000/mcp' },
  });

  const savedToml = await readFile(codexFile, 'utf8');
  assert.match(savedToml, /\[mcp_servers\.api-to-mcp\.http_headers\]/);
  assert.match(savedToml, /Authorization = "Bearer demo-token"/);
  assert.match(savedToml, /\[mcp_servers\.api-to-mcp\.env_http_headers\]/);
  assert.doesNotMatch(savedToml, /^0 = "\{"$/m);

  const reread = (await service.state()).mcp.rows.find(r => r.key === 'api-to-mcp').harnesses.codex;
  assert.equal(reread.spec.url, 'http://127.0.0.1:9000/mcp');
  assert.deepEqual(reread.spec.headers, { Authorization: 'Bearer demo-token', 'X-Team': 'codex' });
  assert.deepEqual(reread.extras, { env_http_headers: { Authorization: 'API_KEY_ENV' } });

  assert.deepEqual(specFromRaw({ url: 'http://127.0.0.1:8088/mcp', http_headers: '{ broken }' }).headers, {});
});

test('MCP：DSH 原生读两层 cordis.patch.yml；新增写 profile 补丁，编辑改条目所在文件，移除清掉两层；局部修改保留注释与其他配置', async t => {
  const { dshHome, service } = await setup(t, 'ap-dsh-mcp-');
  const patchFile = join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
  await mkdir(join(dshHome, 'profiles', 'desktop'), { recursive: true });
  // <DSH_HOME>/cordis.patch.yml 是全局补丁层，也会加载
  const globalFile = join(dshHome, 'cordis.patch.yml');
  const globalText = "- insert:\n    - id: mcp-server-global\n      name: '@deepseek-ai/dsh-mcp-manager/server'\n      config: { serverName: global, transport: stdio, command: x, cwd: /tmp }\n";
  await writeFile(globalFile, globalText);
  const head = [
    '# HINDSIGHT_START',
    '- insert:',
    '    - id: hindsight',
    '      name: "file:///tmp/dsh.js"',
    '    - id: mcp-legacy',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config: { serverName: legacy, transport: stdio, command: old }',
    '# HINDSIGHT_END',
    '',
    '# MCP_START',
    '- insert:',
    '    - id: mcp-server-github',
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    '        serverName: github',
    '        transport: stdio',
    '        command: npx',
    "        args: [ '-y', '@modelcontextprotocol/server-github' ]",
    '        env:',
    '          GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN',
  ];
  const web = [
    '    - id: mcp-server-web',
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    '        serverName: web',
    '        transport: streamable-http',
    '        url: http://localhost:3000/mcp',
    '        headers:',
    '          X-Team: dsh',
  ];
  // 用 yaml 库的输出风格（flow 列表带空格、文末注释前空一行），未改动的部分才能逐字比对
  const yamlText = [...head, ...web, '', '# MCP_END', ''].join('\n');
  await writeFile(patchFile, yamlText);

  const state = await service.state();
  const dsh = state.harnesses.find(h => h.id === 'dsh');
  assert.equal(dsh.supportsMcp, true);
  assert.equal(dsh.mcpFile, `${globalFile} + ${patchFile}`);
  assert.equal(dsh.mcpWriteFile, patchFile);
  const github = state.mcp.rows.find(r => r.key === 'github').harnesses.dsh.spec;
  assert.deepEqual([github.command, github.args], ['npx', ['-y', '@modelcontextprotocol/server-github']]);
  assert.deepEqual(github.envRefs, ['GITHUB_TOKEN'], '!!js process.env.同名变量 视为引用宿主机变量，不执行');
  const webSpec = state.mcp.rows.find(r => r.key === 'web').harnesses.dsh.spec;
  assert.deepEqual([webSpec.transport, webSpec.url, webSpec.headers], ['http', 'http://localhost:3000/mcp', { 'X-Team': 'dsh' }]);
  assert.equal(state.mcp.rows.some(r => r.key === 'hindsight'), false, '只取 dsh-mcp-manager 条目');
  assert.equal(state.mcp.rows.some(r => r.key === 'legacy'), false, '不再识别旧版 dsh-mcp-client 条目');
  assert.equal(state.mcp.rows.find(r => r.key === 'global').harnesses.dsh.spec.command, 'x', '全局补丁里的也列出');

  // 新增：写入 profile 补丁，追加到已有 MCP 条目的 insert 段末尾；引用变量写成 !!js，其余内容逐字不变
  await service.action({ type: 'mcp.save', key: 'brave', harnesses: ['dsh'], spec: { transport: 'stdio', command: 'npx', args: ['-y', 'brave'], env: { MODE: 'fast' }, envRefs: ['BRAVE_KEY'] } });
  let text = await readFile(patchFile, 'utf8');
  assert.equal(text, [...head, ...web,
    '    - id: mcp-server-brave',
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      config:',
    '        serverName: brave',
    '        transport: stdio',
    '        command: npx',
    '        args:',
    '          - -y',
    '          - brave',
    '        env:',
    "          BRAVE_KEY: !!js process.env.BRAVE_KEY ?? ''",
    '          MODE: fast',
    '', '# MCP_END', ''].join('\n'));
  assert.equal(await readFile(globalFile, 'utf8'), globalText, '新增不动全局补丁');
  assert.deepEqual((await service.state()).mcp.rows.find(r => r.key === 'brave').harnesses.dsh.spec.envRefs, ['BRAVE_KEY']);

  // 已存在拒绝；DSH 的 serverName 规则更严（不能含 . 和 @、最长 32 位）
  await assert.rejects(() => service.action({ type: 'mcp.save', key: 'brave', harnesses: ['dsh'], spec: { command: 'x' } }), /在 DSH 原生 已存在/);
  await assert.rejects(() => service.action({ type: 'mcp.save', key: 'a.b', harnesses: ['dsh', 'codex'], spec: { command: 'x' } }), /DSH 原生的 MCP key/);
  await assert.rejects(() => service.action({ type: 'mcp.save', key: 'x'.repeat(33), harnesses: ['dsh'], spec: { command: 'x' } }), /DSH 原生的 MCP key/);
  // 引用变量名会拼进 !!js 表达式，必须是合法标识符
  await assert.rejects(() => service.action({ type: 'mcp.save', key: 'evil', harnesses: ['dsh'], spec: { command: 'x', envRefs: ['A;require("x")'] } }), /环境变量名不合法/);

  // 编辑：改条目所在的文件；全局里的条目保留未建模字段（cwd），profile 补丁不动
  const profileBefore = await readFile(patchFile, 'utf8');
  await service.action({ type: 'mcp.save', mode: 'edit', key: 'global', harnesses: ['dsh'], spec: { transport: 'stdio', command: 'y', args: ['--v'] } });
  const globalServer = (await service.state()).mcp.rows.find(r => r.key === 'global').harnesses.dsh;
  assert.deepEqual([globalServer.spec.command, globalServer.spec.args, globalServer.extras.cwd], ['y', ['--v'], '/tmp']);
  assert.equal(await readFile(patchFile, 'utf8'), profileBefore);
  // 编辑 http 条目：id、name 不变，transport 写回 streamable-http
  await service.action({ type: 'mcp.save', mode: 'edit', key: 'web', harnesses: ['dsh'], spec: { transport: 'http', url: 'http://localhost:4000/mcp' } });
  text = await readFile(patchFile, 'utf8');
  assert.match(text, /- id: mcp-server-web\n {6}name: '@deepseek-ai\/dsh-mcp-manager\/server'\n {6}config:\n {8}serverName: web\n {8}transport: streamable-http\n {8}url: http:\/\/localhost:4000\/mcp\n/);
  assert.match(text, /GITHUB_TOKEN: !!js process\.env\.GITHUB_TOKEN/, '其他条目的 !!js 原样保留');

  // 移除：两层里的同名条目都删；删空的 insert 段整段移除，上方注释保留
  await writeFile(globalFile, globalText.replaceAll('global', 'github'));
  const removed = await service.action({ type: 'mcp.remove', key: 'github', harness: 'dsh' });
  assert.equal(removed.ok, true);
  assert.equal((await service.state()).mcp.rows.some(r => r.key === 'github'), false);
  assert.equal(await readFile(globalFile, 'utf8'), '[]\n', '全局补丁里唯一的条目删掉后留下空的补丁列表');
  text = await readFile(patchFile, 'utf8');
  assert.match(text, /# HINDSIGHT_START\n- insert:\n {4}- id: hindsight\n/);
  assert.match(text, /# MCP_START\n- insert:\n {4}- id: mcp-server-web\n/, '删掉第一条后，块开始注释仍在段首');
  for (const key of ['web', 'brave']) await service.action({ type: 'mcp.remove', key, harness: 'dsh' });
  text = await readFile(patchFile, 'utf8');
  assert.match(text, /# MCP_START/);
  assert.match(text, /# MCP_END/);
  assert.match(text, /- id: hindsight/, '其他插件配置不动');
  assert.equal((await service.state()).mcp.rows.filter(r => r.harnesses.dsh).length, 0);

  // profile 补丁不存在时新建
  await rm(patchFile);
  await service.action({ type: 'mcp.save', key: 'fresh', harnesses: ['dsh'], spec: { transport: 'http', url: 'https://example.com/mcp', headers: { A: 'b' } } });
  assert.equal(await readFile(patchFile, 'utf8'), '- insert:\n    - id: mcp-server-fresh\n      name: "@deepseek-ai/dsh-mcp-manager/server"\n      config:\n        serverName: fresh\n        transport: streamable-http\n        url: https://example.com/mcp\n        headers:\n          A: b\n');

  // 损坏：报读取错误，不写入
  await writeFile(patchFile, '- insert: [\n');
  const broken = await service.state();
  assert.match(broken.mcp.errors.dsh, /解析 .*cordis\.patch\.yml 失败/);
  await assert.rejects(() => service.action({ type: 'mcp.save', key: 'other', harnesses: ['dsh'], spec: { command: 'x' } }), /解析 .*cordis\.patch\.yml 失败/);
  assert.equal(await readFile(patchFile, 'utf8'), '- insert: [\n');
});

// 三端已装插件的记录：Claude 装了 tidy@tools，Codex 装了内置的 browser@openai-bundled，Antigravity 装了同名的 tidy
async function seedPlugins(homeDir, claudeDir) {
  const tidyDir = join(claudeDir, 'plugins', 'cache', 'tools', 'tidy', '1.0.0');
  await mkdir(tidyDir, { recursive: true });
  await writeFile(join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'tidy@tools': [{ scope: 'user', version: '1.0.0', installPath: tidyDir }] } }));
  await mkdir(join(homeDir, '.codex/plugins/cache/openai-bundled/browser/1.0.0'), { recursive: true });
  await writeFile(join(homeDir, '.codex', 'config.toml'), '[plugins."browser@openai-bundled"]\nenabled = true\n');
  const agyTidy = join(homeDir, '.gemini', 'config', 'plugins', 'tidy');
  await mkdir(agyTidy, { recursive: true });
  await writeFile(join(agyTidy, 'plugin.json'), '{"name":"tidy","version":"1.0.1"}');
}

test('插件：只读展示各端已装插件，按「名称@市场」合并；安装与市场操作已移除', async t => {
  const { homeDir, service } = await setup(t, 'ap-plugins-');
  await seedPlugins(homeDir, join(homeDir, '.claude'));

  const state = await service.state();
  assert.deepEqual(state.plugins.plugins.map(p => p.id), ['browser@openai-bundled', 'tidy@tools']);
  const tidy = state.plugins.plugins.find(p => p.id === 'tidy@tools');
  assert.equal(tidy.harnesses['claude-code'].version, '1.0.0');
  assert.equal(tidy.harnesses.antigravity.version, '1.0.1', 'Antigravity 没有市场名，按名称并入');
  assert.equal(tidy.harnesses.codex, undefined);
  assert.equal(state.plugins.plugins.find(p => p.id === 'browser@openai-bundled').builtin, true);
  assert.equal('marketplaces' in state.plugins, false);
  assert.deepEqual(state.harnesses.map(h => h.command), ['codex', 'claude', 'agy', '', '', 'opencode'], '各端插件命令名，提示手工安装用');

  // 插件由各端原生命令手工安装，页面不再执行任何插件或市场命令
  for (const type of ['plugin.toggle', 'plugin.update', 'marketplace.add', 'marketplace.toggle', 'marketplace.refresh', 'marketplace.plugins']) {
    await assert.rejects(() => service.action({ type, name: 'tidy', marketplace: 'tools', harness: 'claude-code', on: true }), /不支持的操作类型/);
  }
});

test('Skills：一并列出各端已启用插件自带的 Skill，按名称合并；停用的插件不列；Skills 目录里的同名项优先', async t => {
  const { homeDir, service } = await setup(t, 'ap-plugin-skills-');
  const claudeDir = join(homeDir, '.claude');
  await seedPlugins(homeDir, claudeDir);
  // Claude 的 tidy 与 Antigravity 的 tidy 都带 tidy-helper；Claude 另装了停用的 off@tools
  const tidyDir = join(claudeDir, 'plugins', 'cache', 'tools', 'tidy', '1.0.0');
  await makeSkill(join(tidyDir, 'skills'), 'tidy-helper');
  await makeSkill(join(homeDir, '.gemini', 'config', 'plugins', 'tidy', 'skills'), 'tidy-helper');
  const offDir = join(claudeDir, 'plugins', 'cache', 'tools', 'off', '1.0.0');
  await makeSkill(join(offDir, 'skills'), 'off-skill');
  const installed = JSON.parse(await readFile(join(claudeDir, 'plugins', 'installed_plugins.json'), 'utf8'));
  installed.plugins['off@tools'] = [{ scope: 'user', version: '1.0.0', installPath: offDir }];
  await writeFile(join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify(installed));
  await writeFile(join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tidy@tools': true, 'off@tools': false } }));
  // Codex 停用的插件、agy 停用的插件也不列
  const codexOff = join(homeDir, '.codex', 'plugins', 'cache', 'tools', 'quiet', '2.0.0');
  await makeSkill(join(codexOff, 'skills'), 'quiet-skill');
  await writeFile(join(homeDir, '.codex', 'config.toml'), `${await readFile(join(homeDir, '.codex', 'config.toml'), 'utf8')}\n[plugins."quiet@tools"]\nenabled = false\n`);
  await makeSkill(join(homeDir, '.gemini', 'config', 'plugins', 'muted', 'skills'), 'muted-skill');
  await writeFile(join(homeDir, '.gemini', 'config', 'config.json'), JSON.stringify({ plugins: { muted: { enabled: false } } }));
  // Codex 的 Skills 目录里也有一个同名 tidy-helper：以目录为准
  await makeSkill(join(homeDir, '.codex', 'skills'), 'tidy-helper');

  const rows = (await service.state()).skills.rows;
  assert.deepEqual(rows.map(r => r.name), ['tidy-helper']);
  const helper = rows[0];
  assert.equal(helper.harnesses['claude-code'].plugin, 'tidy');
  assert.equal(helper.harnesses.antigravity.plugin, 'tidy');
  assert.equal(helper.harnesses.codex.plugin, '', 'Skills 目录里的同名项优先');
  assert.equal(helper.harnesses['claude-code'].path, join(tidyDir, 'skills', 'tidy-helper'));

  // 同步：插件带来的条目不能作同步源，也不会被覆盖；同名行里有 Skills 目录的条目时仍可从它同步
  assert.equal(helper.source, await (await import('node:fs/promises')).realpath(join(homeDir, '.codex', 'skills', 'tidy-helper')));
  const mixed = await service.action({ type: 'skill.sync', name: 'tidy-helper', harnesses: ['dsh', 'claude-code'] });
  assert.deepEqual(mixed.steps.map(s => [s.harness, s.status]), [['dsh', 'ok'], ['claude-code', 'error']]);
  assert.match(mixed.steps[1].detail, /已有「tidy-helper」（插件 tidy），不覆盖/);
  await makeSkill(join(tidyDir, 'skills'), 'tidy-only');
  assert.equal((await service.state()).skills.rows.find(r => r.name === 'tidy-only').source, '');
  await assert.rejects(() => service.action({ type: 'skill.sync', name: 'tidy-only', harnesses: ['codex'] }), /只来自插件/);
  assert.equal(await exists(join(homeDir, '.codex', 'skills', 'tidy-only')), false);
});

test('Hooks：只读列出三端用户配置与已启用插件的 hooks；插件清单指定的文件优先；Antigravity 按来源名分组；停用插件不列', async t => {
  const { homeDir, dshHome, service } = await setup(t, 'ap-hooks-');
  // DSH：官方桥接读 <DSH_HOME>/hooks.json（Claude Code 格式）
  await mkdir(dshHome, { recursive: true });
  await writeFile(join(dshHome, 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'bash', hooks: [{ type: 'command', command: 'dsh-pre' }] }] } }));
  const claudeDir = join(homeDir, '.claude');
  await seedPlugins(homeDir, claudeDir);
  await writeFile(join(claudeDir, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Skill', hooks: [{ type: 'command', command: 'echo pre', timeout: 5 }] }] } }));
  // Claude 插件 tidy：清单 hooks 指向 a.json，默认的 hooks/hooks.json 不再读
  const tidyDir = join(claudeDir, 'plugins', 'cache', 'tools', 'tidy', '1.0.0');
  await mkdir(join(tidyDir, '.claude-plugin'), { recursive: true });
  await mkdir(join(tidyDir, 'hooks'), { recursive: true });
  await writeFile(join(tidyDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'tidy', hooks: ['./hooks/a.json'] }));
  await writeFile(join(tidyDir, 'hooks', 'a.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'tidy-stop' }] }] } }));
  await writeFile(join(tidyDir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'should-not-read' }] }] } }));
  // Codex：用户 hooks.json；内置插件 browser 把 hooks 直接写在清单里（MCP 工具型）
  await writeFile(join(homeDir, '.codex', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'codex-stop', timeout: 60 }] }] } }));
  const browserManifest = join(homeDir, '.codex', 'plugins', 'cache', 'openai-bundled', 'browser', '1.0.0', '.codex-plugin');
  await mkdir(browserManifest, { recursive: true });
  await writeFile(join(browserManifest, 'plugin.json'), JSON.stringify({ name: 'browser', hooks: { hooks: { Interrupt: [{ hooks: [{ type: 'mcp_tool', server: 'node_repl', tool: 'turn_ended' }] }] } } }));
  // Antigravity：hooks.json 外层是来源名；停用的 tidy 插件不列
  await writeFile(join(homeDir, '.gemini', 'config', 'hooks.json'), JSON.stringify({ 'coding-agents': { PreInvocation: [{ command: 'agy-pre', timeout: 30 }] } }));
  await writeFile(join(homeDir, '.gemini', 'config', 'plugins', 'tidy', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'agy-tidy' }] }] } }));
  await writeFile(join(homeDir, '.gemini', 'config', 'config.json'), JSON.stringify({ plugins: { tidy: { enabled: false } } }));

  const { hooks, harnesses } = await service.state();
  const brief = list => list.map(h => [h.event, h.matcher, h.source, h.command, h.timeout]);
  assert.deepEqual(brief(hooks['claude-code']), [['PreToolUse', 'Skill', '用户配置', 'echo pre', 5], ['Stop', '', '插件 tidy', 'tidy-stop', null]]);
  assert.deepEqual(brief(hooks.codex), [['Stop', '', '用户配置', 'codex-stop', 60], ['Interrupt', '', '插件 browser', 'MCP 工具 node_repl · turn_ended', null]]);
  assert.deepEqual(brief(hooks.antigravity), [['PreInvocation', '', 'coding-agents', 'agy-pre', 30]]);
  assert.deepEqual(brief(hooks.dsh), [['PreToolUse', 'bash', '用户配置', 'dsh-pre', null]]);
  assert.equal(hooks.dsh[0].editable, true);
  assert.equal(hooks['claude-code'][1].editable, false, '插件的 hook 不可编辑');
  assert.equal(hooks['claude-code'][1].ref, undefined);
  assert.equal(hooks['claude-code'][0].editable, true);
  assert.equal(harnesses.find(h => h.id === 'dsh').hooksFile, join(dshHome, 'hooks.json'));
  assert.equal(harnesses.find(h => h.id === 'codex').hooksFile, join(homeDir, '.codex', 'hooks.json'));
});

test('Hooks 增删改：只写用户级配置，保留其他设置与字段，空分组清理；过期或插件的 hook 拒绝', async t => {
  const { homeDir, dshHome, service } = await setup(t, 'ap-hooks-edit-');
  const claudeSettings = join(homeDir, '.claude', 'settings.json');
  await mkdir(join(homeDir, '.claude'), { recursive: true });
  await writeFile(claudeSettings, JSON.stringify({ theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'old-stop', statusMessage: 'Saving', timeout: 10 }] }] } }));
  const hooksOf = async h => (await service.state()).hooks[h];
  const act = input => service.action(input);

  // Claude：新增两条同事件同匹配规则的 hook 并进同一组；其他设置保留
  await act({ type: 'hook.save', harness: 'claude-code', hook: { event: 'PreToolUse', matcher: 'Bash', command: 'check-a', timeout: 5 } });
  await act({ type: 'hook.save', harness: 'claude-code', hook: { event: 'PreToolUse', matcher: 'Bash', command: 'check-b' } });
  let claude = JSON.parse(await readFile(claudeSettings, 'utf8'));
  assert.equal(claude.theme, 'dark');
  assert.deepEqual(claude.hooks.PreToolUse, [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check-a', timeout: 5 }, { type: 'command', command: 'check-b' }] }]);

  // 原地修改：命令与超时变了，statusMessage 保留
  let stop = (await hooksOf('claude-code')).find(h => h.event === 'Stop');
  await act({ type: 'hook.save', harness: 'claude-code', ref: stop.ref, expect: stop, hook: { event: 'Stop', matcher: '', command: 'new-stop', timeout: '' } });
  claude = JSON.parse(await readFile(claudeSettings, 'utf8'));
  assert.deepEqual(claude.hooks.Stop, [{ hooks: [{ type: 'command', command: 'new-stop', statusMessage: 'Saving' }] }]);

  // 改事件：移到新事件下，旧事件空了就删掉
  stop = (await hooksOf('claude-code')).find(h => h.event === 'Stop');
  await act({ type: 'hook.save', harness: 'claude-code', ref: stop.ref, expect: stop, hook: { event: 'SessionEnd', matcher: '', command: 'new-stop' } });
  claude = JSON.parse(await readFile(claudeSettings, 'utf8'));
  assert.equal(claude.hooks.Stop, undefined);
  assert.equal(claude.hooks.SessionEnd[0].hooks[0].statusMessage, 'Saving');

  // 删除：组里删空就删组，事件空了就删事件
  for (const command of ['check-a', 'check-b']) {
    const hook = (await hooksOf('claude-code')).find(h => h.command === command);
    await act({ type: 'hook.remove', harness: 'claude-code', ref: hook.ref, expect: hook });
  }
  assert.equal(JSON.parse(await readFile(claudeSettings, 'utf8')).hooks.PreToolUse, undefined);

  // 配置在别处被改过：拒绝，不写入
  const end = (await hooksOf('claude-code'))[0];
  await assert.rejects(() => act({ type: 'hook.remove', harness: 'claude-code', ref: end.ref, expect: { ...end, command: 'stale' } }), /已在别处被修改或删除/);
  await assert.rejects(() => act({ type: 'hook.save', harness: 'claude-code', hook: { event: 'Bad Event', command: 'x' } }), /事件名/);
  await assert.rejects(() => act({ type: 'hook.save', harness: 'gemini', hook: { event: 'Stop', command: 'x' } }), /不支持的 Harness/);

  // DSH：hooks.json 不存在时新建（Claude Code 格式），提示重启生效
  const dshSaved = await act({ type: 'hook.save', harness: 'dsh', hook: { event: 'Stop', command: 'dsh-stop' } });
  assert.match(JSON.stringify(dshSaved), /重启 DSH 后生效/);
  assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'hooks.json'), 'utf8')), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'dsh-stop' }] }] } });

  // Codex：hooks.json 不存在时新建
  await act({ type: 'hook.save', harness: 'codex', hook: { event: 'Stop', command: 'codex-stop', timeout: 60 } });
  assert.deepEqual(JSON.parse(await readFile(join(homeDir, '.codex', 'hooks.json'), 'utf8')), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'codex-stop', timeout: 60 }] }] } });

  // Antigravity：加进已有来源组（无匹配规则时直接放一条）、新建来源组；删掉组里最后一条时整组删除
  const agyFile = join(homeDir, '.gemini', 'config', 'hooks.json');
  await mkdir(join(homeDir, '.gemini', 'config'), { recursive: true });
  await writeFile(agyFile, JSON.stringify({ 'coding-agents': { Stop: [{ command: 'agy-stop', timeout: 30 }] } }));
  await act({ type: 'hook.save', harness: 'antigravity', group: 'coding-agents', hook: { event: 'PreInvocation', command: 'agy-pre' } });
  await act({ type: 'hook.save', harness: 'antigravity', group: 'user', hook: { event: 'PostToolUse', matcher: 'write_file', command: 'agy-post' } });
  let agy = JSON.parse(await readFile(agyFile, 'utf8'));
  assert.deepEqual(agy['coding-agents'].PreInvocation, [{ type: 'command', command: 'agy-pre' }]);
  assert.deepEqual(agy.user, { PostToolUse: [{ matcher: 'write_file', hooks: [{ type: 'command', command: 'agy-post' }] }] });
  const post = (await hooksOf('antigravity')).find(h => h.command === 'agy-post');
  assert.equal(post.source, 'user');
  await act({ type: 'hook.remove', harness: 'antigravity', ref: post.ref, expect: post });
  agy = JSON.parse(await readFile(agyFile, 'utf8'));
  assert.equal(agy.user, undefined);
  assert.equal(agy['coding-agents'].Stop[0].command, 'agy-stop');

  // 文件损坏时拒绝写入，原内容不变
  await writeFile(agyFile, '{ broken');
  await assert.rejects(() => act({ type: 'hook.save', harness: 'antigravity', group: 'user', hook: { event: 'Stop', command: 'x' } }), /解析 JSON 配置失败/);
  assert.equal(await readFile(agyFile, 'utf8'), '{ broken');
});

test('Claude Code 命令配置为 reclaude：按其账号配置目录读写，插件记录也从该目录读取', async t => {
  const base = await mkdtemp(join(tmpdir(), 'ap-reclaude-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const homeDir = join(base, 'home');
  const dataDir = join(base, 'rec-data');
  const accountDir = join(dataDir, 'claude', 'accounts', '57531', 'config');
  let probes = 0;
  const service = new PackageManagerService({
    root: join(homeDir, '.dsh', 'dsh-agent-packages'),
    homeDir,
    dshHome: join(homeDir, '.dsh'),
    claudeCommand: () => 'reclaude',
    execImpl: async (file, args) => {
      if (file === 'reclaude' && args.join(' ') === 'status --json') {
        probes++;
        return { stdout: JSON.stringify({ global: { data_dir: dataDir }, claude: { current: { device_id: 57531 } } }) };
      }
      throw new Error(`unexpected ${file}`);
    },
  });
  await service.init();
  await seedPlugins(homeDir, accountDir);

  const state = await service.state();
  const claude = state.harnesses.find(h => h.id === 'claude-code');
  assert.equal(claude.skillsDir, join(accountDir, 'skills'));
  assert.equal(claude.mcpFile, join(accountDir, '.claude.json'));
  assert.ok(probes > 0);

  assert.equal(claude.command, 'reclaude');
  assert.ok(state.plugins.plugins.find(p => p.id === 'tidy@tools').harnesses['claude-code'], '插件记录从账号配置目录读取');
});

test('dsh-harness-provider 显式配置 claudeConfigDir：优先于 reclaude 探测，Skills / MCP / 插件都按该目录读写', async t => {
  const base = await mkdtemp(join(tmpdir(), 'ap-config-dir-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const homeDir = join(base, 'home');
  const configDir = join(base, 'claude-config');
  const service = new PackageManagerService({
    root: join(homeDir, '.dsh', 'dsh-agent-packages'),
    homeDir,
    dshHome: join(homeDir, '.dsh'),
    claudeCommand: () => 'reclaude',
    claudeConfigDir: () => configDir,
    execImpl: async () => { throw new Error('显式配置 claudeConfigDir 时不应探测 reclaude'); },
  });
  await service.init();
  await makeSkill(join(configDir, 'skills'), 'alpha');
  await makeSkill(join(homeDir, '.claude', 'skills'), 'stray');
  const rows = (await service.state()).skills.rows;
  assert.deepEqual(rows.filter(row => row.harnesses['claude-code']).map(row => row.name), ['alpha'], 'Claude Code 的 Skills 从配置目录读取，不读默认目录');
  assert.ok(rows.find(row => row.name === 'stray').harnesses.opencode, 'OpenCode 仍按自身规则读取默认 Claude 兼容目录');
  await service.action({ type: 'mcp.save', key: 'dir-mcp', harnesses: ['claude-code'], spec: { command: 'npx', args: ['dir-mcp'] } });
  assert.equal((await readJsonMcpServers(join(configDir, '.claude.json')))['dir-mcp'].command, 'npx');
  assert.equal(await exists(join(homeDir, '.claude.json')), false);
});

test('读取 harness-provider 的 claude/codex 命令与配置目录：缺少设置服务或读取出错时回落为空', () => {
  const settings = rows => () => ({ describe: () => rows });
  assert.equal(readHarnessClaudeCommand(settings([{ ns: 'harness-plugin', value: { claudeCommand: ' reclaude ' } }])), 'reclaude');
  assert.equal(readHarnessClaudeCommand(settings([{ ns: 'other', value: { claudeCommand: 'x' } }])), '');
  assert.equal(readHarnessClaudeCommand(settings([{ ns: 'harness-plugin', value: { claudeCommand: 1 } }])), '');
  assert.equal(readHarnessClaudeCommand(() => undefined), '');
  assert.equal(readHarnessClaudeCommand(() => { throw new Error('no settings'); }), '');
  assert.equal(readHarnessClaudeConfigDir(settings([{ ns: 'harness-plugin', value: { claudeConfigDir: ' ~/.rec/x ' } }])), '~/.rec/x');
  assert.equal(readHarnessClaudeConfigDir(settings([{ ns: 'harness-plugin', value: { claudeConfigDir: null } }])), '');
  assert.equal(readHarnessClaudeConfigDir(() => { throw new Error('no settings'); }), '');
  assert.equal(readHarnessCodexCommand(settings([{ ns: 'harness-plugin', value: { codexCommand: ' codex-dev ' } }])), 'codex-dev');
  assert.equal(readHarnessCodexConfigDir(settings([{ ns: 'harness-plugin', value: { codexConfigDir: ' ~/.codex-alt ' } }])), '~/.codex-alt');
  assert.equal(readHarnessCodexConfigDir(settings([{ ns: 'harness-plugin', value: { codexConfigDir: 123 } }])), '');
  assert.equal(readHarnessCodexConfigDir(() => undefined), '');
  assert.equal(readHarnessCodexConfigDir(() => { throw new Error('no settings'); }), '');
});

test('dsh-harness-provider 显式配置 codexConfigDir：优先于 CODEX_HOME，Skills / MCP / Hooks / 插件 / 规则均按该目录动态读写', async t => {
  const base = await mkdtemp(join(tmpdir(), 'ap-codex-config-dir-'));
  const prevCodexHome = process.env.CODEX_HOME;
  t.after(async () => {
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    await rm(base, { recursive: true, force: true });
  });

  const homeDir = join(base, 'home');
  const codexWork = join(homeDir, 'codex-work');
  const envCodexDir = join(base, 'codex-env');
  const defaultCodexDir = join(homeDir, '.codex');
  process.env.CODEX_HOME = envCodexDir;

  await makeSkill(join(codexWork, 'skills'), 'work-skill');
  await makeSkill(join(envCodexDir, 'skills'), 'env-skill');
  await makeSkill(join(defaultCodexDir, 'skills'), 'default-skill');
  await mkdir(join(codexWork, 'plugins/cache/tools/work-plugin/local'), { recursive: true });
  await writeFile(join(codexWork, 'config.toml'), '[mcp_servers.work-mcp]\ncommand = "node"\nargs = ["work.js"]\n\n[plugins."work-plugin@tools"]\nenabled = true\n');
  await writeFile(join(defaultCodexDir, 'config.toml'), '[mcp_servers.default-mcp]\ncommand = "node"\n\n[plugins."default-plugin@tools"]\nenabled = true\n');
  await writeFile(join(codexWork, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'work-stop' }] }] } }));
  await writeFile(join(codexWork, 'AGENTS.md'), '# Codex Work\n');

  let currentCodexDir = '~/codex-work';
  const service = new PackageManagerService({
    root: join(homeDir, '.dsh', 'dsh-agent-packages'),
    homeDir,
    dshHome: join(homeDir, '.dsh'),
    codexCommand: () => 'codex-custom',
    codexConfigDir: () => currentCodexDir,
  });
  await service.init();

  const s1 = await service.state();
  const codex1 = s1.harnesses.find(h => h.id === 'codex');
  assert.equal(codex1.command, 'codex-custom');
  assert.equal(codex1.skillsDir, join(codexWork, 'skills'));
  assert.equal(codex1.mcpFile, join(codexWork, 'config.toml'));
  assert.equal(codex1.hooksFile, join(codexWork, 'hooks.json'));
  assert.equal(codex1.instructionsFile, join(codexWork, 'AGENTS.md'));
  assert.deepEqual(s1.skills.rows.map(r => r.name), ['work-skill']);
  assert.deepEqual(s1.mcp.rows.map(r => r.key), ['work-mcp']);
  assert.deepEqual(s1.hooks.codex.map(h => h.command), ['work-stop']);
  assert.deepEqual(s1.plugins.plugins.map(p => p.id), ['work-plugin@tools']);
  assert.equal(s1.instructions.harnesses.codex.targetFile, join(codexWork, 'AGENTS.md'));
  assert.equal(s1.instructions.harnesses.codex.exists, true);

  await service.action({ type: 'mcp.save', key: 'added-mcp', harnesses: ['codex'], spec: { command: 'npx', args: ['added'] } });
  await service.action({ type: 'hook.save', harness: 'codex', hook: { event: 'PreToolUse', command: 'work-pre' } });
  assert.equal((await readCodexMcpServers(join(codexWork, 'config.toml')))['added-mcp'].command, 'npx');
  assert.equal((await readCodexMcpServers(join(defaultCodexDir, 'config.toml')))['added-mcp'], undefined);
  assert.equal(JSON.parse(await readFile(join(codexWork, 'hooks.json'), 'utf8')).hooks.PreToolUse[0].hooks[0].command, 'work-pre');

  // 动态清空 codexConfigDir 时依次回落到 CODEX_HOME 和默认 ~/.codex
  currentCodexDir = '';
  const s2 = await service.state();
  assert.equal(s2.harnesses.find(h => h.id === 'codex').mcpFile, join(envCodexDir, 'config.toml'));
  assert.deepEqual(s2.skills.rows.map(r => r.name), ['env-skill']);

  delete process.env.CODEX_HOME;
  const s3 = await service.state();
  assert.equal(s3.harnesses.find(h => h.id === 'codex').mcpFile, join(defaultCodexDir, 'config.toml'));
  assert.deepEqual(s3.skills.rows.map(r => r.name), ['default-skill']);
  assert.deepEqual(s3.mcp.rows.map(r => r.key), ['default-mcp']);
});


test('自定义 Harness：动态识别、独立目录、两种格式的 Skills/MCP/Hooks/插件/规则完整读写', async t => {
  let entries = [];
  const { homeDir, service } = await setup(t, 'ap-custom-', { customHarnesses: () => entries });
  const codexDir = join(homeDir, 'custom-codex');
  const claudeDir = join(homeDir, 'custom-claude');
  entries = [
    { id: 'custom-codex', label: '工作 Codex', kind: 'codex', command: 'work-codex', configDir: codexDir },
    { id: 'custom-claude', label: '工作 Claude', kind: 'claude-code', command: 'work-claude', env: { CLAUDE_CONFIG_DIR: claudeDir } },
    { id: 'custom-codex', kind: 'claude-code', command: 'ignored' },
    { id: 'codex', kind: 'codex', command: 'ignored' },
    { id: '../bad', kind: 'codex', command: 'ignored' },
    { id: 'bad-kind', kind: 'other', command: 'ignored' },
  ];
  const settings = () => ({ describe: () => [{ ns: 'harness-plugin', value: { customHarnesses: entries } }] });
  assert.deepEqual(readHarnessCustomHarnesses(settings), entries);
  assert.deepEqual(readHarnessCustomHarnesses(() => { throw new Error('missing'); }), []);
  await makeSkill(join(codexDir, 'skills'), 'private-skill');
  const pluginDir = join(claudeDir, 'plugins', 'cache', 'private-plugin');
  await makeSkill(join(pluginDir, 'skills'), 'plugin-skill');
  await mkdir(join(pluginDir, 'hooks'), { recursive: true });
  await writeFile(join(pluginDir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'plugin-hook' }] }] } }));
  await writeFile(join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'private@tools': [{ scope: 'user', version: '1', installPath: pluginDir }] } }));
  let state = await service.state();
  assert.equal(state.harnesses.length, 8);
  assert.equal(state.harnesses.find(h => h.id === 'custom-codex').label, '工作 Codex');
  assert.equal(state.skills.rows.find(r => r.name === 'plugin-skill').harnesses['custom-claude'].plugin, 'private');
  assert.equal(state.plugins.plugins[0].harnesses['custom-claude'].version, '1');
  assert.equal(state.hooks['custom-claude'][0].editable, false);
  let result = await service.action({ type: 'skill.sync', name: 'private-skill', harnesses: ['custom-claude'] });
  assert.equal(result.ok, true);
  result = await service.action({ type: 'skill.remove', name: 'private-skill', harness: 'custom-codex' });
  assert.equal(result.ok, false, '自定义端之间的软链依赖也要保护');
  assert.equal((await service.action({ type: 'skill.remove', name: 'private-skill', harness: 'custom-claude' })).ok, true);
  const spec = { transport: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'demo' }, env: {}, envRefs: [] };
  await service.action({ type: 'mcp.save', key: 'private', harnesses: ['custom-codex', 'custom-claude'], spec });
  assert.equal((await readCodexMcpServers(join(codexDir, 'config.toml'))).private.http_headers.Authorization, 'demo');
  assert.equal((await readJsonMcpServers(join(claudeDir, '.claude.json'))).private.type, 'http');
  await service.action({ type: 'mcp.save', mode: 'edit', key: 'private', harnesses: ['custom-codex'], spec: { ...spec, url: 'https://example.test/changed' } });
  await service.action({ type: 'mcp.remove', key: 'private', harness: 'custom-claude' });
  for (const id of ['custom-codex', 'custom-claude']) {
    await service.action({ type: 'hook.save', harness: id, hook: { event: 'Stop', command: 'echo custom' } });
    const hook = (await service.state()).hooks[id].find(h => h.editable);
    assert.equal(hook.command, 'echo custom');
    await service.action({ type: 'hook.save', harness: id, ref: hook.ref, expect: hook, hook: { event: 'Stop', command: 'echo edited' } });
    const edited = (await service.state()).hooks[id].find(h => h.editable);
    await service.action({ type: 'hook.remove', harness: id, ref: edited.ref, expect: edited });
  }
  const snippets = [{ id: 'custom', title: '自定义规则', content: '只写自定义端', harnesses: ['custom-codex', 'custom-claude'] }];
  assert.equal((await service.action({ type: 'rules.save', snippets })).ok, true);
  assert.equal(await readFile(join(codexDir, 'AGENTS.md'), 'utf8'), '只写自定义端\n');
  assert.equal(await readFile(join(claudeDir, 'CLAUDE.md'), 'utf8'), '只写自定义端\n');
  assert.equal((await service.action({ type: 'rules.import', harness: 'custom-claude' })).content, '只写自定义端\n');
  for (const file of ['.codex/config.toml', '.codex/AGENTS.md', '.claude.json', '.claude/settings.json', '.claude/CLAUDE.md']) assert.equal(await exists(join(homeDir, file)), false, file);
  entries = [];
  state = await service.state();
  assert.equal(state.harnesses.length, 6);
  assert.deepEqual(state.instructions.snippets[0].harnesses, snippets[0].harnesses, '移除端配置时仍保留规则选择');
  await assert.rejects(service.action({ type: 'hook.save', harness: 'custom-codex' }), /不支持/);
});


test('自定义 Harness：默认目录不继承内置覆盖值、支持同名内部字段与 reclaude 探测', async t => {
  const { homeDir, service } = await setup(t, 'ap-custom-paths-', {
    codexConfigDir: '/unused/builtin-codex', claudeConfigDir: '/unused/builtin-claude',
    execImpl: async (command, args, options) => {
      assert.equal(command, 'rec');
      assert.deepEqual(args, ['status', '--json']);
      assert.equal(options.env.CUSTOM_ACCOUNT, 'test');
      return { stdout: JSON.stringify({ global: { data_dir: '/tmp/custom-account' }, claude: { current: { device_id: 7 } } }) };
    },
  });
  service.customHarnesses = [
    { id: 'home', kind: 'codex', command: 'codex' },
    { id: 'constructor', kind: 'claude-code', command: 'claude', configDir: '~/isolated' },
    { id: 'account', kind: 'claude-code', command: 'rec', env: { CUSTOM_ACCOUNT: 'test' } },
  ];
  const state = await service.state();
  assert.equal(state.harnesses.find(h => h.id === 'home').skillsDir, join(homeDir, '.codex', 'skills'));
  assert.equal(state.harnesses.find(h => h.id === 'constructor').instructionsFile, join(homeDir, 'isolated', 'CLAUDE.md'));
  assert.equal(state.harnesses.find(h => h.id === 'account').skillsDir, '/tmp/custom-account/claude/accounts/7/config/skills');
  service.customHarnesses = service.customHarnesses.slice(0, 2);
  await service.action({ type: 'rules.save', snippets: [{ id: 'safe', title: '安全', content: 'test', harnesses: ['constructor'] }] });
  assert.equal(await readFile(join(homeDir, 'isolated', 'CLAUDE.md'), 'utf8'), 'test\n');
});

test('自定义 Harness：Settings 不暴露 YAML 专属字段时，从宿主有效配置读取 Reclaude', () => {
  const entries = [{ id: 'reclaude', label: 'Reclaude', kind: 'claude-code', command: 'reclaude', configDir: '~/reclaude-config' }];
  const getSettings = () => ({ describe: () => [{ ns: 'harness-plugin', value: { claudeCommand: 'claude' } }] });
  let effectiveConfig = { customHarnesses: entries };
  const getConfigEditor = () => ({ entries: () => [{ options: { id: 'harness-plugin' }, fiber: { get effectiveConfig() { return effectiveConfig; } } }] });
  assert.deepEqual(readHarnessCustomHarnesses(getSettings, getConfigEditor), entries);
  effectiveConfig = { customHarnesses: [] };
  assert.deepEqual(readHarnessCustomHarnesses(getSettings, getConfigEditor), [], '配置变化后读取最新有效值');
  assert.deepEqual(readHarnessCustomHarnesses(getSettings, () => { throw new Error('未就绪'); }), []);
});


test('插件入口：Settings 缺少 customHarnesses 时，后台接口仍展示有效配置中的 Reclaude', async t => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { apply } = await import('../src/index.mjs');
  const { base } = await setup(t, 'ap-custom-entry-');
  const entries = [{ id: 'reclaude', label: 'Reclaude', kind: 'claude-code', command: 'reclaude', configDir: join(base, 'reclaude') }];
  let handler;
  let catalogCalls = 0;
  const services = {
    harness: { harnessCatalog: async input => { assert.deepEqual(input, {}); catalogCalls++; return [{ id: 'opencode', kind: 'opencode', label: '工作 OpenCode' }, { id: 'reclaude', kind: 'claude-code', label: 'Reclaude' }]; } },
    settings: { describe: () => [{ ns: 'harness-plugin', value: {} }], configure: () => () => {} },
    configEditor: { entries: () => [{ options: { id: 'harness-plugin' }, fiber: { effectiveConfig: { customHarnesses: entries } } }] },
  };
  const ctx = {
    get: name => services[name],
    logger: { warn: message => assert.fail(message) },
    inject: (names, callback) => callback({ effect: fn => fn(), settings: services.settings, webServer: { register: route => { handler = route.handler; } } }),
  };
  const previousEnv = { HOME: process.env.HOME, DSH_HOME: process.env.DSH_HOME };
  try {
    process.env.HOME = join(base, 'home');
    process.env.DSH_HOME = join(base, 'home', '.dsh');
    await apply(ctx, { root: join(base, 'plugin') });
  } finally {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  const server = createServer(handler);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/dsh-agent-packages`);
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.harnesses.find(h => h.id === 'reclaude')?.label, 'Reclaude');
  assert.deepEqual(state.harnesses.map(h => h.id), ['opencode', 'reclaude']);
  assert.equal(state.harnesses[0].label, '工作 OpenCode');
  assert.equal(catalogCalls, 1, '入口通过宿主 harness 服务读取目录');
});

test('mcp.save 支持直传 configs 写回额外字段/删除 extra 并校验拒绝非法配置', async t => {
  const { homeDir, dshHome, service } = await setup(t, 'ap-mcp-direct-');
  const dshProfilePatch = join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
  const customCodex = join(homeDir, 'custom-codex');
  await mkdir(join(dshHome, 'profiles', 'desktop'), { recursive: true });
  await mkdir(customCodex, { recursive: true });
  await writeFile(join(homeDir, '.claude.json'), JSON.stringify({
    mcpServers: {
      demo: { type: 'stdio', command: 'npx', args: ['-y', 'demo'], alwaysLoad: true },
    },
  }, null, 2));
  await writeFile(dshProfilePatch, '- insert:\n    - id: mcp-server-web\n      name: "@deepseek-ai/dsh-mcp-manager/server"\n      config:\n        serverName: web\n        transport: streamable-http\n        url: https://example.com/mcp\n        headers:\n          Authorization: Bearer old\n');

  service.customHarnesses = [{ id: 'work-codex', label: '工作 Codex', kind: 'codex', command: 'codex', configDir: customCodex }];

  await service.action({
    type: 'mcp.save',
    mode: 'edit',
    key: 'web',
    harnesses: ['dsh'],
    configs: {
      dsh: { transport: 'streamable-http', url: 'https://example.com/v2', headers: { Authorization: 'Bearer new' }, timeout: 15000 },
    },
  });
  const dshContent = await readFile(dshProfilePatch, 'utf8');
  assert.match(dshContent, /id: mcp-server-web/);
  assert.match(dshContent, /url: https:\/\/example\.com\/v2/);
  assert.match(dshContent, /Authorization: Bearer new/);
  assert.match(dshContent, /timeout: 15000/);

  await service.action({
    type: 'mcp.save',
    mode: 'edit',
    key: 'demo',
    harnesses: ['claude-code'],
    configs: {
      'claude-code': { type: 'stdio', command: 'npx', args: ['-y', 'demo'] },
    },
  });
  const claudeServers = await readJsonMcpServers(join(homeDir, '.claude.json'));
  assert.equal('alwaysLoad' in claudeServers.demo, false, '直传 configs 时可删除原有的未建模 extra 字段');

  await service.action({
    type: 'mcp.save',
    mode: 'add',
    key: 'custom-http',
    harnesses: ['work-codex'],
    configs: {
      'work-codex': { url: 'http://127.0.0.1:9000/mcp', http_headers: { 'X-Env': 'prod' }, startup_timeout_sec: 25 },
    },
  });
  const workCodexServers = await readCodexMcpServers(join(customCodex, 'config.toml'));
  assert.deepEqual(workCodexServers['custom-http'], {
    url: 'http://127.0.0.1:9000/mcp',
    http_headers: { 'X-Env': 'prod' },
    startup_timeout_sec: 25,
  });

  await assert.rejects(
    service.action({
      type: 'mcp.save',
      mode: 'edit',
      key: 'web',
      harnesses: ['dsh'],
      configs: { dsh: { transport: 'stdio', command: 'npx', env: { BAD: "!!js require('fs')" } } },
    }),
    /!!js/,
  );
  await assert.rejects(
    service.action({
      type: 'mcp.save',
      mode: 'edit',
      key: 'web',
      harnesses: ['dsh'],
      configs: 'bad-payload',
    }),
    /configs/,
  );
});

test('Pi 内置端：~/.pi/agent 下的 Skills / MCP / 规则可读写，~/.agents/skills 只读展示，插件可读、Hooks 不可写', async t => {
  const { homeDir, service } = await setup(t, 'ap-pi-');
  const piDir = join(homeDir, '.pi', 'agent');
  await makeSkill(join(homeDir, '.claude', 'skills'), 'notes');
  await makeSkill(join(homeDir, '.agents', 'skills'), 'shared-skill');
  await mkdir(piDir, { recursive: true });
  await writeFile(join(piDir, 'mcp.json'), JSON.stringify({ $schema: 'https://pi.dev/schemas/mcp.schema.json', mcpServers: { fs: { command: 'npx', args: ['-y', 'fs'], exposure: 'direct' } } }));

  let state = await service.state();
  const pi = state.harnesses.find(h => h.id === 'pi');
  assert.equal(pi.label, 'Pi');
  assert.equal(pi.skillsDir, join(piDir, 'skills'));
  assert.equal(pi.mcpFile, join(piDir, 'mcp.json'));
  assert.equal(pi.instructionsFile, join(piDir, 'AGENTS.md'));
  assert.equal(pi.supportsMcp, true);
  assert.equal(pi.supportsPlugins, true);
  assert.equal(pi.pluginsFile, join(piDir, 'settings.json'));
  assert.equal(pi.hooksFile, undefined);
  assert.deepEqual(state.hooks.pi, []);
  assert.deepEqual(state.mcp.rows.find(r => r.key === 'fs').harnesses.pi.extras, { exposure: 'direct' });

  // ~/.agents/skills：Pi 会自动加载，列为只读来源，不再往 Pi 目录建同名软链
  const shared = state.skills.rows.find(r => r.name === 'shared-skill').harnesses.pi;
  assert.equal(shared.shared, true);
  assert.equal(shared.plugin, '~/.agents/skills');
  assert.equal((await service.action({ type: 'skill.remove', name: 'shared-skill', harness: 'pi' })).ok, false);
  assert.equal((await service.action({ type: 'skill.sync', name: 'notes', harnesses: ['pi'] })).ok, true);
  assert.equal(await exists(join(piDir, 'skills', 'notes')), true);

  // MCP：stdio 与 http 均写成 Pi 的 mcpServers 格式，保留文件原有键与未建模字段
  await service.action({ type: 'mcp.save', key: 'docs', harnesses: ['pi'], spec: { transport: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${DOCS_TOKEN}' }, env: {}, envRefs: [] } });
  await service.action({ type: 'mcp.save', mode: 'edit', key: 'fs', harnesses: ['pi'], spec: { transport: 'stdio', command: 'npx', args: ['-y', 'fs2'], env: {}, envRefs: ['TOKEN'] } });
  const saved = JSON.parse(await readFile(join(piDir, 'mcp.json'), 'utf8'));
  assert.equal(saved.$schema, 'https://pi.dev/schemas/mcp.schema.json');
  assert.deepEqual(saved.mcpServers.docs, { url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${DOCS_TOKEN}' } });
  assert.deepEqual(saved.mcpServers.fs, { command: 'npx', args: ['-y', 'fs2'], env: { TOKEN: '${TOKEN}' }, exposure: 'direct' });
  await assert.rejects(service.action({ type: 'mcp.save', key: 'bad.key', harnesses: ['pi'], spec: { transport: 'stdio', command: 'x', args: [], env: {}, envRefs: [] } }), /Pi 的 MCP key/);
  await assert.rejects(service.action({ type: 'mcp.save', key: 'old', harnesses: ['pi'], configs: { pi: { type: 'sse', url: 'https://example.test/sse' } } }), /不支持 sse/);

  // Hooks 没有配置文件：拒绝写入；规则只在开启 Pi 的片段时写入
  await assert.rejects(service.action({ type: 'hook.save', harness: 'pi', hook: { event: 'Stop', command: 'echo' } }), /没有可写入的 hooks 配置/);
  assert.equal(state.instructions.harnesses.pi.hasSourceContent, false);
  await service.action({ type: 'rules.save', snippets: [{ id: 'pi', title: 'Pi 规则', content: '只写 Pi', harnesses: ['pi'] }] });
  assert.equal(await readFile(join(piDir, 'AGENTS.md'), 'utf8'), '只写 Pi\n');
});

test('Pi 内置端：PI_CODING_AGENT_DIR 指定配置目录', async t => {
  process.env.PI_CODING_AGENT_DIR = '~/custom-pi';
  t.after(() => { delete process.env.PI_CODING_AGENT_DIR; });
  const { homeDir, service } = await setup(t, 'ap-pi-dir-');
  const pi = (await service.state()).harnesses.find(h => h.id === 'pi');
  assert.equal(pi.mcpFile, join(homeDir, 'custom-pi', 'mcp.json'));
});

test('MCP 共享只更新 DSH 服务的桥接权限，保留其他排除项和全局开关', async t => {
  const value = { excludedSharedMcpServers: ['other'], shareMcpTools: false };
  const settings = {
    describe: () => [{ ns: 'harness-plugin', revision: 7, value }],
    update(ns, patch, revision) {
      assert.equal(ns, 'harness-plugin');
      assert.equal(revision, 7);
      assert.deepEqual(Object.keys(patch), ['excludedSharedMcpServers']);
      Object.assign(value, patch);
    },
  };
  const { service, dshHome } = await setup(t, 'ap-sharing-', { getSettings: () => settings });
  const dir = join(dshHome, 'profiles', 'desktop');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'cordis.patch.yml');
  const original = "- insert:\n    - id: mcp-server-demo\n      name: '@deepseek-ai/dsh-mcp-manager/server'\n      config: { serverName: demo, transport: stdio, command: x }\n";
  await writeFile(file, original);
  const share = (allowed, key = 'demo') => service.action({ type: 'mcp.share', key, allowed });
  assert.equal((await service.state()).mcp.rows[0].allowSharing, true);
  await assert.rejects(share('false'), /共享设置无效/);
  await assert.rejects(share(false, 'absent'), /没有该 MCP/);
  const { state } = await share(false);
  assert.equal(state.mcp.sharingEnabled, false);
  assert.equal(state.mcp.rows[0].allowSharing, false);
  assert.deepEqual(value.excludedSharedMcpServers, ['other', 'demo']);
  settings.update = () => { throw Object.assign(new Error('Settings revision conflict'), { code: 'SETTINGS_CONFLICT' }); };
  await assert.rejects(share(true), error => error.status === 409 && /已被其他操作修改/.test(error.message));
  settings.update = () => { throw new Error('保存失败'); };
  await assert.rejects(share(true), /保存失败/);
  assert.equal((await service.state()).mcp.rows[0].allowSharing, false);
  assert.equal(await readFile(file, 'utf8'), original);
  delete value.excludedSharedMcpServers;
  assert.equal((await service.state()).mcp.rows[0].allowSharing, undefined);
  await assert.rejects(share(true), /共享设置不可用/);
  settings.describe = () => { throw new Error('读取失败'); };
  assert.equal((await service.state()).mcp.rows[0].allowSharing, undefined);
  await assert.rejects(share(false), /共享设置不可用/);
});

test('DSH 原生 MCP 兼容 dsh-mcp-manager/server 独立行与 mcp.config.servers 字典', async t => {
  const value = { excludedSharedMcpServers: [], shareMcpTools: true };
  const settings = {
    describe: () => [{ ns: 'harness-plugin', revision: 1, value }],
    update(_ns, patch) { Object.assign(value, patch); },
  };
  const { service, dshHome } = await setup(t, 'ap-dsh-mgr-', { getSettings: () => settings });
  const dir = join(dshHome, 'profiles', 'desktop');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'cordis.patch.yml');
  await writeFile(file, [
    '- id: mcp',
    '  config:',
    '    servers:',
    '      managed:',
    '        transport: streamable-http',
    '        command: ""',
    '        url: https://mcp.example.com/v1',
    '        enabled: true',
    '        toolLoading: on-demand',
    '      keep:',
    '        transport: stdio',
    '        url: ""',
    '        command: npx',
    '        args: ["-y", "keep-mcp"]',
    '- insert:',
    '    - id: mcp-server-recraft',
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      config:',
    '        serverName: recraft',
    '        transport: streamable-http',
    '        url: https://mcp.recraft.ai/mcp',
    '        headers: {}',
    '',
  ].join('\n'));

  let state = await service.state();
  const recraft = state.mcp.rows.find(r => r.key === 'recraft');
  assert.equal(recraft.allowSharing, true);
  assert.deepEqual([recraft.harnesses.dsh.spec.transport, recraft.harnesses.dsh.spec.url], ['http', 'https://mcp.recraft.ai/mcp']);
  const managed = state.mcp.rows.find(r => r.key === 'managed');
  assert.equal(managed.allowSharing, true);
  assert.deepEqual([managed.harnesses.dsh.spec.transport, managed.harnesses.dsh.spec.command, managed.harnesses.dsh.spec.url], ['http', '', 'https://mcp.example.com/v1']);
  assert.equal(managed.harnesses.dsh.extras.toolLoading, 'on-demand');
  const keep = state.mcp.rows.find(r => r.key === 'keep');
  assert.deepEqual([keep.harnesses.dsh.spec.transport, keep.harnesses.dsh.spec.command, keep.harnesses.dsh.spec.url], ['stdio', 'npx', '']);

  // 共享开关对 dsh-mcp-manager/server 与 config.servers 均生效
  await service.action({ type: 'mcp.share', key: 'recraft', allowed: false });
  await service.action({ type: 'mcp.share', key: 'managed', allowed: false });
  assert.deepEqual(value.excludedSharedMcpServers, ['recraft', 'managed']);
  state = await service.state();
  assert.equal(state.mcp.rows.find(r => r.key === 'recraft').allowSharing, false);
  assert.equal(state.mcp.rows.find(r => r.key === 'managed').allowSharing, false);

  // 编辑：dsh-mcp-manager/server 保留原 id/name；config.servers 不写 serverName 且保留 extras 与同级项
  await service.action({ type: 'mcp.save', mode: 'edit', key: 'recraft', harnesses: ['dsh'], spec: { transport: 'http', url: 'https://mcp.recraft.ai/v2' } });
  await service.action({ type: 'mcp.save', mode: 'edit', key: 'managed', harnesses: ['dsh'], spec: { transport: 'http', url: 'https://mcp.example.com/v2' } });
  let text = await readFile(file, 'utf8');
  assert.match(text, /- id: mcp-server-recraft\n {6}name: "@deepseek-ai\/dsh-mcp-manager\/server"\n {6}config:\n {8}serverName: recraft\n {8}transport: streamable-http\n {8}url: https:\/\/mcp\.recraft\.ai\/v2\n/);
  assert.match(text, /managed:\n {8}transport: streamable-http\n {8}url: https:\/\/mcp\.example\.com\/v2\n {8}enabled: true\n {8}toolLoading: on-demand\n/);
  assert.doesNotMatch(text, /serverName: managed/);

  // 移除：独立行删空 insert 段；config.servers 只删该 key 并保留 keep
  await service.action({ type: 'mcp.remove', key: 'recraft', harness: 'dsh' });
  await service.action({ type: 'mcp.remove', key: 'managed', harness: 'dsh' });
  text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /mcp-server-recraft|managed:/);
  assert.match(text, /keep:/);
  state = await service.state();
  assert.deepEqual(state.mcp.rows.filter(r => r.harnesses.dsh).map(r => r.key), ['keep']);
});
