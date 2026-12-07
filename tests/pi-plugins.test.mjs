import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveHarnessPaths } from '../src/constants.mjs';
import { listPlugins, pluginSkillDirs } from '../src/plugins.mjs';
import { listHooks } from '../src/hooks.mjs';

for (const key of ['OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) delete process.env[key];

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'ap-pi-plugins-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const paths = resolveHarnessPaths({ homeDir: home, dshHome: join(home, '.dsh'), claudeConfigDir: join(home, '.claude'), codexConfigDir: join(home, '.codex'), piConfigDir: join(home, 'custom-pi') });
  await mkdir(paths.pi.configDir, { recursive: true });
  const settingsFile = join(paths.pi.configDir, 'settings.json');
  const settings = async data => writeFile(settingsFile, JSON.stringify(data));
  const json = async (file, data) => {
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, JSON.stringify(data));
  };
  return { home, paths, settingsFile, settings, json };
}

test('Pi 插件：Git 资源包并入同名行，读取安装版本而非配置 ref，不执行包或扩展', async t => {
  const { paths, settings, settingsFile, json } = await setup(t);
  const dir = join(paths.pi.configDir, 'git', 'github.com', 'DietrichGebert', 'ponytail');
  await json(join(dir, 'package.json'), { name: '@dietrichgebert/ponytail', version: '5.3.3', pi: { extensions: ['extension.js'] } });
  await json(join(dir, 'plugin.json'), { name: 'ponytail' });
  await writeFile(join(dir, 'extension.js'), 'throw new Error("扫描不得执行扩展");');
  await json(join(dir, 'hooks', 'hooks.json'), { hooks: { Stop: [{ command: '不要当成 Claude hooks' }] } });
  await json(join(paths['claude-code'].pluginsDir, 'installed_plugins.json'), { plugins: { 'ponytail@ponytail': [{ version: '5.3.2', installPath: '/unused' }] } });
  await settings({ packages: ['git:github.com/DietrichGebert/ponytail@v5', { source: 'https://github.com/DietrichGebert/ponytail.git', extensions: [] }] });
  const before = await readFile(settingsFile, 'utf8');
  const result = await listPlugins(paths);
  const rows = result.plugins.filter(row => row.name === 'ponytail');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].harnesses.pi.version, '5.3.3');
  assert.equal(rows[0].harnesses.pi.type, 'package');
  assert.equal(rows[0].harnesses.pi.installPath, await realpath(dir));
  assert.match(rows[0].harnesses.pi.source, /github.com\/DietrichGebert\/ponytail/);
  assert.equal(rows[0].harnesses['claude-code'].version, '5.3.2');
  assert.deepEqual(result.errors, {});
  assert.deepEqual((await listHooks(paths)).pi, [], '不把 Pi 包中的 Claude hooks 当成 Pi hooks');
  assert.equal((await pluginSkillDirs(paths)).pi, undefined, 'Pi Skills 独立解析全局配置与资源包，不混入三端插件清单');
  assert.equal(await readFile(settingsFile, 'utf8'), before, '扫描不写回配置');
});

test('Pi 插件：npm（含 scope/version）、本地目录及文件扩展，Hindsight 取所属包名称与版本', async t => {
  const { home, paths, settings, json } = await setup(t);
  await json(join(paths.pi.configDir, 'npm', 'node_modules', '@example', 'tools', 'package.json'), { name: '@example/tools', version: '2.1.0' });
  const local = join(paths.pi.configDir, 'local-package');
  await json(join(local, 'package.json'), { name: 'local-package', version: '1.0.0' });
  const hindsight = join(home, '.hindsight', 'coding-agents');
  await json(join(hindsight, 'package.json'), { name: '@vectorize-io/hindsight-coding-agents', version: '0.9.1' });
  await mkdir(join(hindsight, 'dist'), { recursive: true });
  const extension = join(hindsight, 'dist', 'pi.js');
  await writeFile(extension, 'throw new Error("扫描不得加载 Hindsight");');
  await symlink(extension, join(paths.pi.configDir, 'hindsight.js'));
  await settings({ packages: ['npm:@example/tools@^2', './local-package', extension], extensions: [extension, './hindsight.js'] });
  const result = await listPlugins(paths);
  assert.equal(result.plugins.find(row => row.name === '@example/tools').harnesses.pi.version, '2.1.0');
  assert.equal(result.plugins.find(row => row.name === 'local-package').harnesses.pi.type, 'package');
  const extensions = result.plugins.filter(row => row.harnesses.pi.type === 'extension');
  assert.equal(extensions.length, 1, '同一扩展的包声明、显式路径和软链只列一次');
  assert.equal(extensions[0].name, 'hindsight-coding-agents');
  assert.equal(extensions[0].harnesses.pi.version, '0.9.1');
  assert.equal(extensions[0].harnesses.pi.installPath, await realpath(extension));
  assert.deepEqual(result.errors, {});
});

test('Pi 插件：全局扩展自动发现仅一层，识别入口与清单，忽略隐藏文件和声明文件', async t => {
  const { paths, settings, json } = await setup(t);
  const dir = join(paths.pi.configDir, 'extensions');
  await mkdir(join(dir, 'with-index'), { recursive: true });
  await mkdir(join(dir, 'nested', 'deep'), { recursive: true });
  for (const file of ['plain.ts', '.hidden.js', 'types.d.ts', 'nested/deep/ignored.ts', 'with-index/index.js']) {
    await writeFile(join(dir, file), 'throw new Error("扫描不得执行");');
  }
  await json(join(dir, 'with-manifest', 'package.json'), { name: 'manifest-extension', version: '3.0.0', pi: { extensions: ['entry.ts'] } });
  await writeFile(join(dir, 'with-manifest', 'entry.ts'), 'export default () => {};');
  await settings({ extensions: ['./extensions/plain.ts', './extensions/with-index', './extensions/with-index/index.js'] });
  const result = await listPlugins(paths);
  assert.deepEqual(result.plugins.map(row => row.name).sort(), ['manifest-extension', 'plain', 'with-index']);
  assert.ok(result.plugins.every(row => row.harnesses.pi.type === 'extension'));
});

test('Pi 插件：缺失资源不显示已安装，损坏配置给出错误且不泄露配置内容', async t => {
  const { paths, settings, settingsFile } = await setup(t);
  await settings({ packages: ['npm:missing@1', 'git:github.com/example/missing'], extensions: ['./missing.js'] });
  let result = await listPlugins(paths);
  assert.equal(result.plugins.length, 0);
  assert.match(result.errors.pi, /未找到/);
  await writeFile(settingsFile, '{"secret":"do-not-expose",');
  result = await listPlugins(paths);
  assert.match(result.errors.pi, /JSON/);
  assert.doesNotMatch(result.errors.pi, /do-not-expose/);
});

test('Pi 插件：拒绝越界的 npm/Git 包路径；来源不泄露 URL 凭据', async t => {
  const { paths, settings, json } = await setup(t);
  await json(join(paths.pi.configDir, 'git', 'example.com', 'owner', 'tool', 'package.json'), { name: 'tool', version: '1' });
  await settings({ packages: ['npm:../../outside', 'git:github.com/owner/../outside', 'git:https://user:secret@example.com/owner/tool.git@main', 'ftp://user:secret@example.com/tool'], extensions: ['https://user:secret@example.com/extension.js'] });
  const result = await listPlugins(paths);
  assert.deepEqual(result.plugins.map(row => row.name), ['tool']);
  assert.match(result.errors.pi, /来源|路径/);
  assert.doesNotMatch(JSON.stringify(result), /user:secret/);
});

test('Pi 插件：同名但不同来源的包不相互覆盖', async t => {
  const { paths, settings, json } = await setup(t);
  await json(join(paths['claude-code'].pluginsDir, 'installed_plugins.json'), { plugins: { 'tool@market': [{ version: '1' }] } });
  for (const owner of ['alice', 'bob']) {
    await json(join(paths.pi.configDir, 'git', 'github.com', owner, 'tool', 'package.json'), { name: 'tool', version: owner === 'alice' ? '2' : '3' });
  }
  await settings({ packages: ['git:github.com/alice/tool', 'git:github.com/bob/tool'] });
  const result = await listPlugins(paths);
  assert.equal(result.plugins.length, 2);
  assert.deepEqual(result.plugins.map(row => row.harnesses.pi.version).sort(), ['2', '3']);
  assert.equal(result.plugins.filter(row => row.harnesses['claude-code']).length, 1);
});

test('Pi 插件：错误的配置字段与扩展目录只报告读取错误，不中断其他端', async t => {
  const { paths, settings } = await setup(t);
  await settings({ packages: 'not-an-array', extensions: {} });
  await writeFile(join(paths.pi.configDir, 'extensions'), '不是目录');
  const result = await listPlugins(paths);
  assert.match(result.errors.pi, /packages 必须是数组/);
  assert.match(result.errors.pi, /extensions 必须是数组/);
  assert.match(result.errors.pi, /ENOTDIR/);
  assert.deepEqual(result.plugins, []);
});
