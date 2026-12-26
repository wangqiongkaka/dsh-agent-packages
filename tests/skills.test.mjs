import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveCodexPaths, resolveHarnessPaths } from '../src/constants.mjs';
import { listSkills, removeSkill, syncSkill } from '../src/skills.mjs';
import { dshSkillSources, readDshSkillConfigs } from '../src/dsh-skills.mjs';
import { PackageManagerService } from '../src/service.mjs';

delete process.env.DSH_AGENTS_HOME;
delete process.env.DSH_BUNDLED_SKILL_DIR;
for (const key of ['OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) delete process.env[key];

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'ap-skill-discovery-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const paths = resolveHarnessPaths({ homeDir: home, dshHome: join(home, '.dsh'), codexConfigDir: join(home, '.codex'), claudeConfigDir: join(home, '.claude'), piConfigDir: join(home, '.pi', 'agent') });
  paths.codex.adminSkillsDir = join(home, 'etc', 'codex', 'skills');
  const file = async (path, content) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  const json = (path, data) => file(path, JSON.stringify(data));
  const skill = async (dir, name = dir.split('/').at(-1)) => {
    await file(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: 测试 Skill\n---\n`);
    return dir;
  };
  const scan = async () => listSkills(paths);
  return { home, paths, file, json, skill, scan, trashDir: join(home, 'trash') };
}

const exists = async path => { try { await lstat(path); return true; } catch { return false; } };

test('Skills 发现：仅识别 SKILL.md，递归分组、解析名称，忽略空目录、支持文件和软链循环', async t => {
  const { home, paths, skill, file, scan } = await setup(t);
  await mkdir(join(paths.pi.skillsDir, 'empty'), { recursive: true });
  await skill(join(paths.pi.skillsDir, 'group', 'folder'), 'actual-name');
  await skill(join(paths.pi.skillsDir, 'group', 'folder', 'references', 'not-a-skill'));
  await skill(join(paths.pi.skillsDir, '.hidden', 'hidden-skill'));
  await file(join(paths.pi.skillsDir, 'group', 'README.md'), '# 支持文件');
  await symlink(paths.pi.skillsDir, join(paths.pi.skillsDir, 'cycle'));
  await symlink(join(home, 'missing'), join(paths.pi.skillsDir, 'stale'));
  const result = await scan();
  assert.deepEqual(result.rows.map(row => row.name), ['actual-name', 'stale']);
  assert.equal(result.rows[0].harnesses.pi.path, join(paths.pi.skillsDir, 'group', 'folder'));
  assert.equal(result.rows[1].harnesses.pi.broken, true);
});

test('Skills 来源：Codex 与自定义 HOME 的共享目录、管理员和内置目录，以及 Antigravity 旧目录只读', async t => {
  const { home, paths, skill, scan, trashDir } = await setup(t);
  await skill(join(paths.agentsSkillsDir, 'shared'));
  await skill(join(paths.codex.adminSkillsDir, 'admin'));
  await skill(join(paths.codex.skillsDir, '.system', 'builtin'));
  await skill(join(paths.antigravity.legacySkillsDir, 'legacy'));
  const customHome = join(home, 'another-home');
  paths.customHarnessPaths = { custom: { ...resolveCodexPaths(customHome), adminSkillsDir: paths.codex.adminSkillsDir, meta: { id: 'custom', label: '自定义 Codex', kind: 'codex' } } };
  await skill(join(customHome, '.agents', 'skills', 'custom-shared'));
  const result = await scan();
  const shared = result.rows.find(row => row.name === 'shared');
  assert.equal(shared.harnesses.codex.shared, true);
  assert.equal(shared.harnesses.pi.shared, true);
  assert.equal(shared.harnesses.custom, undefined, '自定义 HOME 不继承宿主的共享目录');
  assert.equal(shared.source, join(paths.agentsSkillsDir, 'shared'));
  for (const [name, id] of [['custom-shared', 'custom'], ['admin', 'codex'], ['builtin', 'codex'], ['legacy', 'antigravity']]) {
    const row = result.rows.find(row => row.name === name);
    assert.equal(row.harnesses[id].shared, true);
    assert.equal(row.source, '', name);
  }
  await assert.rejects(() => removeSkill({ harnessPaths: paths, name: 'shared', harness: 'codex', trashDir }), /请在该处管理/);
  assert.equal(await exists(join(paths.agentsSkillsDir, 'shared')), true);
});

test('Skills 同步：标准共享目录可向缺少技能的端建链，已有端不重复安装，移除软链保留源文件', async t => {
  const { paths, skill, trashDir } = await setup(t);
  const name = 'grill-with-ui';
  const source = await skill(join(paths.agentsSkillsDir, name));
  const dest = join(paths['claude-code'].skillsDir, name);
  const { steps } = await syncSkill({ harnessPaths: paths, name, harnesses: ['codex', 'claude-code', 'antigravity'] });
  assert.deepEqual(steps.map(step => step.status), ['error', 'ok', 'ok']);
  assert.equal(await exists(join(paths.codex.skillsDir, name)), false);
  assert.equal(await readlink(dest), source);
  assert.equal(await readlink(join(paths.antigravity.skillsDir, name)), source);
  await removeSkill({ harnessPaths: paths, name, harness: 'claude-code', trashDir });
  assert.equal(await exists(dest), false);
  assert.equal(await exists(join(source, 'SKILL.md')), true);
});

test('Skills 同步：按 Harness 的共享目录读取，切换后只为缺少技能的端创建新链接', async t => {
  const { home, paths, skill, trashDir } = await setup(t);
  const first = join(home, '公共 技能'), second = join(home, 'next');
  const origin = await skill(join(first, 'folder'), 'shared');
  const next = await skill(join(second, 'shared'));
  await skill(join(paths.agentsSkillsDir, 'native-only'));
  let dir = first;
  const manager = new PackageManagerService({ root: join(home, 'manager'), homeDir: home, dshHome: paths.dshHome,
    sharedSkillsDir: () => dir, codexConfigDir: join(home, '.codex'), claudeConfigDir: join(home, '.claude') });
  const current = () => manager.currentHarnessPaths();
  const row = async name => (await listSkills(await current())).rows.find(item => item.name === name);
  const entry = await row('shared');
  assert.equal(entry?.source, origin);
  assert.deepEqual(Object.keys(entry.harnesses), ['dsh'], '其他端仍按各自的原生目录发现技能');
  assert.equal(entry.harnesses.dsh.shared, true);
  assert.ok((await row('native-only')).harnesses.codex);
  assert.equal((await row('native-only')).source, '', '切换后默认共享目录不再用作额外同步源');
  await assert.rejects(removeSkill({ harnessPaths: await current(), name: 'shared', harness: 'dsh', trashDir }), /请在该处管理/);
  const sync = async harnesses => (await syncSkill({ harnessPaths: await current(), name: 'shared', harnesses })).steps.map(step => step.status);
  assert.deepEqual(await sync(['claude-code']), ['ok']);
  dir = second;
  assert.equal((await row('shared')).source, next);
  assert.deepEqual(await sync(['claude-code', 'codex']), ['error', 'ok']);
  assert.equal(await readlink(join(paths['claude-code'].skillsDir, 'shared')), origin);
  assert.equal(await readlink(join(paths.codex.skillsDir, 'shared')), next);
  dir = undefined;
  assert.equal((await row('shared')).harnesses.dsh, undefined);
  assert.equal((await row('native-only')).source, join(paths.agentsSkillsDir, 'native-only'));
});

test('Skills 移除：客户端递归扫描到的共享源也只读，仍可移除其他端的软链', async t => {
  const { paths, skill, trashDir } = await setup(t);
  paths.sharedSkillsDir = join(paths.codex.skillsDir, 'team');
  const source = await skill(join(paths.sharedSkillsDir, 'shared'));
  const args = { harnessPaths: paths, name: 'shared', trashDir };
  await assert.rejects(removeSkill({ ...args, harness: 'codex' }), /请在该处管理/);
  await syncSkill({ ...args, harnesses: ['claude-code'] });
  assert.equal(await readlink(join(paths['claude-code'].skillsDir, 'shared')), source);
  await removeSkill({ ...args, harness: 'claude-code' });
  assert.equal(await exists(join(source, 'SKILL.md')), true);
});

test('Skills 同步：保留普通来源优先级，共享目录中的平铺文件、死链和软链集合不作为源', async t => {
  const { home, paths, skill, file, scan } = await setup(t);
  await skill(join(paths.agentsSkillsDir, 'same'));
  const local = await skill(join(home, 'local'), 'same');
  await mkdir(paths['claude-code'].skillsDir, { recursive: true });
  await symlink(local, join(paths['claude-code'].skillsDir, 'same'));
  await file(join(paths.agentsSkillsDir, 'flat.md'), '---\nname: flat\ndescription: 平铺 Skill\n---\n');
  await symlink(join(home, 'missing'), join(paths.agentsSkillsDir, 'stale'));
  await skill(join(home, 'external', 'child'));
  await symlink(join(home, 'external'), join(paths.agentsSkillsDir, 'group'));
  const { rows } = await scan();
  assert.equal(rows.find(row => row.name === 'same').source, await realpath(local));
  for (const name of ['flat', 'stale', 'child']) assert.equal(rows.find(row => row.name === name).source, '', name);
});

test('插件 Skills：支持清单字符串、数组、根 Skill 与路径边界，普通目录优先且停用插件不列', async t => {
  const { home, paths, json, skill, scan } = await setup(t);
  const roots = Object.fromEntries(['extra', 'root', 'string', 'off', 'bad', 'project', 'linked'].map(name => [name, join(home, 'plugins', name)]));
  await skill(join(roots.extra, 'skills', 'default'));
  await skill(join(roots.extra, 'other', 'custom'));
  await skill(join(roots.extra, 'other', 'plugin-only'));
  await skill(join(roots.string, 'one'), 'string-skill');
  await json(join(roots.string, '.claude-plugin', 'plugin.json'), { skills: './one' });
  await json(join(roots.extra, '.claude-plugin', 'plugin.json'), { skills: ['./other', './other'] });
  await skill(roots.root, 'root-skill');
  await skill(join(roots.project, 'skills', 'project-only'));
  await skill(join(roots.off, 'other', 'disabled'));
  await json(join(roots.off, '.claude-plugin', 'plugin.json'), { skills: './other' });
  await json(join(roots.bad, '.claude-plugin', 'plugin.json'), { skills: '../outside' });
  await skill(join(home, 'plugins', 'outside', 'escaped'));
  await json(join(roots.linked, '.claude-plugin', 'plugin.json'), { skills: './linked-skills' });
  await symlink(join(home, 'plugins', 'outside'), join(roots.linked, 'linked-skills'));
  await json(join(paths['claude-code'].pluginsDir, 'installed_plugins.json'), { plugins: Object.fromEntries(Object.entries(roots).map(([name, installPath]) => [`${name}@test`, [{ scope: name === 'project' ? 'project' : 'user', installPath }]])) });
  await json(join(paths['claude-code'].configDir, 'settings.json'), { enabledPlugins: { 'off@test': false } });
  await skill(join(paths['claude-code'].skillsDir, 'custom'));
  const result = await scan();
  assert.deepEqual(result.rows.map(row => row.name), ['custom', 'default', 'plugin-only', 'root-skill', 'string-skill']);
  assert.equal(result.rows.find(row => row.name === 'plugin-only').harnesses['claude-code'].plugin, 'extra');
  assert.equal(result.rows.find(row => row.name === 'string-skill').harnesses['claude-code'].plugin, 'string');
  assert.equal(result.rows.find(row => row.name === 'custom').harnesses['claude-code'].plugin, undefined);
  assert.equal(result.rows.find(row => row.name === 'root-skill').harnesses['claude-code'].plugin, 'root');
  assert.match(result.errors['claude-code'], /路径|越界/);
});

test('Pi Skills：复用 Git/npm/本地包解析，读取显式清单、默认目录和配置的目录/Markdown/glob，不执行代码', async t => {
  const { home, paths, json, skill, file, scan } = await setup(t);
  const git = join(paths.pi.configDir, 'git', 'github.com', 'example', 'tools');
  const npm = join(paths.pi.configDir, 'npm', 'node_modules', '@example', 'tools');
  const local = join(paths.pi.configDir, 'local');
  await json(join(git, 'package.json'), { pi: { skills: ['./resources/*'] } });
  await skill(join(git, 'resources', 'git-skill'));
  await skill(join(git, 'skills', 'undeclared'));
  await file(join(git, 'extension.js'), 'throw new Error("不得执行");');
  await json(join(npm, 'package.json'), { name: '@example/tools' });
  await skill(join(npm, 'skills', 'npm-skill'));
  await skill(join(local, 'skills', 'local-skill'));
  await skill(join(paths.pi.configDir, 'extra', 'configured'));
  await file(join(home, 'single.md'), '---\nname: standalone\ndescription: 独立 Skill\n---\n');
  await json(join(paths.pi.configDir, 'settings.json'), { packages: ['git:github.com/example/tools@v1', 'npm:@example/tools@1', './local'], skills: ['./extra', '~/single.md'] });
  const result = await scan();
  assert.deepEqual(result.rows.map(row => row.name), ['configured', 'git-skill', 'local-skill', 'npm-skill', 'standalone']);
  assert.ok(result.rows.every(row => row.harnesses.pi.plugin && !row.source));
  assert.deepEqual(result.errors, {});
});

test('Pi Skills 筛选：尊重包 skills: []、清单/用户排除、精确启停与全局自动发现覆盖', async t => {
  const { paths, json, skill, scan } = await setup(t);
  const pkg = join(paths.pi.configDir, 'pkg');
  const empty = join(paths.pi.configDir, 'empty');
  await skill(join(pkg, 'skills', 'keep'));
  await skill(join(pkg, 'skills', 'drop'));
  await skill(join(pkg, 'skills', 'forced'));
  await json(join(pkg, 'package.json'), { pi: { skills: ['./skills', '!skills/drop/**'] } });
  await skill(join(empty, 'skills', 'empty-disabled'));
  await skill(join(paths.pi.skillsDir, 'auto-disabled'));
  await skill(join(paths.pi.skillsDir, 'auto-kept'));
  await skill(join(paths.home, 'extra', 'excluded'));
  await json(join(paths.pi.configDir, 'settings.json'), {
    packages: [{ source: './pkg', skills: ['!**', '+skills/keep', '+skills/forced', '-skills/forced'] }, { source: './empty', skills: [] }],
    skills: ['!skills/auto-disabled/**', '~/extra', '-~/extra/excluded'],
  });
  const result = await scan();
  assert.deepEqual(result.rows.map(row => row.name), ['auto-kept', 'keep']);
});

test('Skills 移除：名称不同于目录的嵌套 Skill 操作真实条目，保护同名邻居、软链祖先与跨名称引用', async t => {
  const { home, paths, skill, scan, trashDir } = await setup(t);
  const nested = await skill(join(paths['claude-code'].skillsDir, 'group', 'folder'), 'renamed');
  await mkdir(join(paths['claude-code'].skillsDir, 'renamed'), { recursive: true });
  await skill(join(paths['claude-code'].skillsDir, 'group', 'neighbor'));
  await mkdir(paths.codex.skillsDir, { recursive: true });
  await symlink(nested, join(paths.codex.skillsDir, 'alias'));
  await assert.rejects(() => removeSkill({ harnessPaths: paths, name: 'renamed', harness: 'claude-code', trashDir }), /软链指向/);
  await removeSkill({ harnessPaths: paths, name: 'renamed', harness: 'codex', trashDir });
  await removeSkill({ harnessPaths: paths, name: 'renamed', harness: 'claude-code', trashDir });
  assert.equal(await exists(nested), false);
  assert.equal(await exists(join(paths['claude-code'].skillsDir, 'renamed')), true, '不误删同名空目录');
  assert.equal(await exists(join(paths['claude-code'].skillsDir, 'group', 'neighbor')), true);
  const external = await skill(join(home, 'external', 'protected'));
  await mkdir(paths.pi.skillsDir, { recursive: true });
  await symlink(dirname(external), join(paths.pi.skillsDir, 'linked-group'));
  assert.equal((await scan()).rows.find(row => row.name === 'protected').harnesses.pi.shared, true);
  await assert.rejects(() => removeSkill({ harnessPaths: paths, name: 'protected', harness: 'pi', trashDir }), /请在该处管理/);
  assert.equal(await exists(external), true);
});

test('Skills 同步：重建实际嵌套死链，不覆盖空目录，也不把平铺 Markdown 文件当目录同步', async t => {
  const { home, paths, skill, file, scan } = await setup(t);
  const source = await skill(join(paths.codex.skillsDir, 'group', 'target'));
  await mkdir(join(paths['claude-code'].skillsDir, 'group'), { recursive: true });
  const stale = join(paths['claude-code'].skillsDir, 'group', 'target');
  await symlink(join(home, 'missing'), stale);
  const result = await syncSkill({ harnessPaths: paths, name: 'target', harnesses: ['claude-code'] });
  assert.equal(result.steps[0].status, 'ok');
  assert.equal(await realpath(stale), await realpath(source));
  assert.equal(await exists(join(paths['claude-code'].skillsDir, 'target')), false);
  await file(join(paths.pi.skillsDir, 'single.md'), '---\nname: single\ndescription: 独立 Skill\n---\n');
  assert.equal((await scan()).rows.find(row => row.name === 'single').source, '');
  await mkdir(join(paths.dsh.skillsDir, 'target'), { recursive: true });
  assert.equal((await syncSkill({ harnessPaths: paths, name: 'target', harnesses: ['dsh'] })).steps[0].status, 'error');
});

test('Skills 错误：配置/清单损坏不泄露内容，子来源失败保留其他条目且提供错误', async t => {
  const { paths, skill, file, json, scan } = await setup(t);
  await skill(join(paths.codex.skillsDir, 'good'));
  await file(join(paths.pi.configDir, 'settings.json'), '{"secret":"do-not-expose",');
  const plugin = join(paths['claude-code'].pluginsDir, 'bad');
  await file(join(plugin, '.claude-plugin', 'plugin.json'), '{"secret":"do-not-expose",');
  await json(join(paths['claude-code'].pluginsDir, 'installed_plugins.json'), { plugins: { 'bad@test': [{ scope: 'user', installPath: plugin }] } });
  const result = await scan();
  assert.equal(result.rows.some(row => row.name === 'good'), true);
  assert.match(result.errors.pi, /JSON/);
  assert.match(result.errors['claude-code'], /JSON/);
  assert.doesNotMatch(JSON.stringify(result.errors), /do-not-expose/);
  await json(join(paths.pi.configDir, 'settings.json'), { skills: ['./missing', 'https://user:do-not-expose@example.com/skills'] });
  const missing = await scan();
  assert.match(missing.errors.pi, /ENOENT/);
  assert.match(missing.errors.pi, /仅支持本地路径/);
  assert.doesNotMatch(JSON.stringify(missing.errors), /do-not-expose/);
  await json(join(paths.pi.configDir, 'settings.json'), { skills: [42] });
  assert.match((await scan()).errors.pi, /路径字符串数组/);
});

test('DSH Skills：共享/平铺/环境目录，以及宿主自定义和内置来源随有效配置更新，禁用默认目录后不再写入', async t => {
  const { home, paths, skill, file, trashDir } = await setup(t);
  await skill(join(paths.dsh.skillsDir, 'owned'));
  await skill(join(paths.dsh.skillsDir, 'group', 'nested-not-loaded'));
  const flat = '---\nname: flat\ndescription: 平铺 Skill\n---\n';
  await file(join(paths.dsh.skillsDir, 'flat.md'), flat);
  const agentsHome = join(home, 'shared-override');
  const bundled = join(home, 'bundled');
  await skill(join(agentsHome, 'skills', 'shared-override'));
  await skill(join(bundled, 'bundled-skill'));
  process.env.DSH_AGENTS_HOME = agentsHome;
  process.env.DSH_BUNDLED_SKILL_DIR = bundled;
  t.after(() => { delete process.env.DSH_AGENTS_HOME; delete process.env.DSH_BUNDLED_SKILL_DIR; });
  let result = await listSkills(paths);
  assert.deepEqual(result.rows.filter(row => row.harnesses.dsh).map(row => row.name), ['bundled-skill', 'flat', 'owned', 'shared-override']);
  assert.equal(result.rows.find(row => row.name === 'flat').harnesses.dsh.isFile, true);
  assert.equal(result.rows.find(row => row.name === 'shared-override').source, '');
  const removed = await removeSkill({ harnessPaths: paths, name: 'flat', harness: 'dsh', trashDir });
  assert.equal(await exists(join(paths.dsh.skillsDir, 'flat.md')), false);
  assert.equal(await readFile(removed.detail.split('回收目录 ')[1], 'utf8'), flat, '平铺文件回收后正文完整');
  const custom = join(home, 'custom-root');
  await skill(join(custom, 'custom'));
  let effectiveConfig = { includeDefaultRoots: false, customSkillDirs: [custom] };
  const getEditor = () => ({ entries: () => [{ options: { name: '@deepseek-ai/dsh-skill-filesystem' }, fiber: { effectiveConfig } }] });
  const service = new PackageManagerService({ root: join(home, 'manager'), homeDir: home, dshHome: paths.dshHome, dshSkillConfigs: () => readDshSkillConfigs(getEditor) });
  await service.init();
  result = (await service.state()).skills;
  assert.deepEqual(result.rows.filter(row => row.harnesses.dsh).map(row => row.name), ['custom']);
  assert.equal(result.rows[0].harnesses.dsh.shared, true);
  await skill(join(paths.codex.skillsDir, 'source'));
  assert.match((await service.action({ type: 'skill.sync', name: 'source', harnesses: ['dsh'] })).steps[0].detail, /默认 Skills 目录未启用/);
  assert.equal(await exists(join(paths.dsh.skillsDir, 'source')), false);
  effectiveConfig = { agentsHome, bundledSkillDir: bundled, customSkillDirs: [custom] };
  const updated = (await service.state()).skills.rows.filter(row => row.harnesses.dsh).map(row => row.name);
  assert.deepEqual(updated, ['bundled-skill', 'custom', 'owned', 'shared-override']);
  assert.equal(dshSkillSources(await service.currentHarnessPaths()).some(source => !source.plugin), true);
});

test('Skills 解析与权限失败：忽略无效名称/元数据、不泄露正文；一个子目录失败不影响其他来源', async t => {
  const { home, paths, skill, file, scan } = await setup(t);
  await skill(join(paths.pi.skillsDir, 'good'));
  await file(join(paths.pi.skillsDir, 'invalid', 'SKILL.md'), '---\nname: [do-not-expose\n---\n');
  await file(join(paths.pi.skillsDir, 'unclosed', 'SKILL.md'), '---\nname: do-not-expose\n');
  await skill(join(paths.pi.skillsDir, 'unsafe'), '../outside');
  await file(join(paths.pi.skillsDir, 'group', 'support.md'), '---\nname: not-root\ndescription: 不是根目录的平铺文件\n---\n');
  await symlink(join(paths.pi.skillsDir, 'group', 'support.md'), join(paths.pi.skillsDir, 'group', 'alias.md'));
  let result = await scan();
  assert.deepEqual(result.rows.map(row => row.name), ['good']);
  assert.match(result.errors.pi, /frontmatter.*格式错误/);
  assert.match(result.errors.pi, /名称不合法/);
  assert.doesNotMatch(JSON.stringify(result.errors), /do-not-expose/);
  if (process.getuid?.() === 0) return;
  await mkdir(join(paths.pi.skillsDir, 'denied'), { recursive: true });
  await chmod(join(paths.pi.skillsDir, 'denied'), 0);
  try {
    result = await scan();
    assert.equal(result.rows.some(row => row.name === 'good'), true);
    assert.match(result.errors.pi, /EACCES/);
  } finally { await chmod(join(paths.pi.skillsDir, 'denied'), 0o700); }
});

test('Pi/Codex 清单边界：Codex 清单优先，Pi autoload 精确启用、显式空清单和扩展包不误扫描', async t => {
  const { paths, json, file, skill, scan } = await setup(t);
  const codex = join(paths.codex.configDir, 'plugins', 'cache', 'test', 'tool', '1');
  await skill(join(codex, 'extra', 'codex-extra'));
  await json(join(codex, '.codex-plugin', 'plugin.json'), { skills: './extra' });
  await json(join(codex, '.claude-plugin', 'plugin.json'), { skills: '../outside' });
  await file(paths.codex.mcpFile, '[plugins."tool@test"]\nenabled = true\n');
  const delta = join(paths.pi.configDir, 'delta');
  const empty = join(paths.pi.configDir, 'empty');
  const extension = join(paths.pi.configDir, 'extension');
  for (const name of ['on', 'off']) await skill(join(delta, 'skills', name));
  await skill(join(empty, 'skills', 'explicit-empty'));
  await json(join(empty, 'package.json'), { pi: { skills: [] } });
  await skill(join(extension, 'skills', 'undeclared'));
  await json(join(extension, 'package.json'), { pi: { extensions: ['./index.js'] } });
  await json(join(paths.pi.configDir, 'settings.json'), { packages: [{ source: './delta', autoload: false, skills: ['+skills/on'] }, './empty', './extension'] });
  const result = await scan();
  assert.deepEqual(result.rows.map(row => row.name), ['codex-extra', 'on']);
  assert.equal(result.rows.find(row => row.name === 'codex-extra').harnesses.codex.plugin, 'tool');
});
