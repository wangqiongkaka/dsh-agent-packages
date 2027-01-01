import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, expect, webkit } from '@playwright/test';
import { PackageManagerService } from '../src/service.mjs';
import { apiHandler, ENDPOINT } from '../src/api.mjs';
import { readCodexMcpServers, readJsonMcpServers } from '../src/config-editors.mjs';

// 验收只用临时目录，避免经环境变量读到本机真实的 Claude / Codex 配置
delete process.env.CLAUDE_CONFIG_DIR;
for (const key of ['OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) delete process.env[key];
delete process.env.CODEX_HOME;
delete process.env.PI_CODING_AGENT_DIR;
delete process.env.DSH_AGENTS_HOME;
delete process.env.DSH_BUNDLED_SKILL_DIR;

const base = await mkdtemp(join(tmpdir(), 'ap-ui-'));
const homeDir = join(base, 'home');
const dshHome = join(homeDir, '.dsh');
const claudeDir = join(homeDir, '.claude');
const codexDir = join(homeDir, '.codex');
const agyDir = join(homeDir, '.gemini', 'config');
let server;
let browser;

async function makeSkill(dir, name) {
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
}

try {
  // —— Skills：notes 只在 Claude（实体目录）；other 只在 Codex；shared-a / shared-b 四端一致；stale 在 Antigravity 是失效软链
  const source = join(homeDir, '.agents', 'skills');
  await makeSkill(source, 'shared-only');
  await makeSkill(join(claudeDir, 'skills'), 'notes');
  await makeSkill(join(codexDir, 'skills'), 'other');
  for (const name of ['shared-a', 'shared-b']) {
    await makeSkill(source, name);
    for (const dir of [join(codexDir, 'skills'), join(claudeDir, 'skills'), join(agyDir, 'skills'), join(dshHome, 'skills')]) {
      await mkdir(dir, { recursive: true });
      await symlink(join(source, name), join(dir, name));
    }
  }
  await symlink(join(base, 'deleted'), join(agyDir, 'skills', 'stale'));

  // —— MCP：Codex 有 codegraph；Claude 有 playwright（带 alwaysLoad 与环境变量引用）
  await writeFile(join(codexDir, 'config.toml'), [
    'model = "gpt-6.2-sol"',
    '',
    '[mcp_servers.codegraph]',
    'command = "codegraph"',
    'args = ["serve", "--mcp"]',
    '',
    '[mcp_servers.hindsight]',
    'command = "node"',
    'args = ["mcp-server.js"]',
    '',
    '[mcp_servers.hindsight.env]',
    'HINDSIGHT_MCP_HARNESS = "codex"',
    '',
    '[mcp_servers.api-to-mcp]',
    'url = "http://127.0.0.1:8088/mcp"',
    'http_headers = { Authorization = "Bearer demo-token", "X-Team" = "codex" }',
    '',
    '[plugins."browser@openai-bundled"]',
    'enabled = true',
    '',
    '[plugins."ponytail@ponytail"]',
    'enabled = true',
    '',
  ].join('\n'));
  await writeFile(join(homeDir, '.claude.json'), JSON.stringify({
    theme: 'dark',
    mcpServers: {
      playwright: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'], env: { TOKEN: '${TOKEN}' }, alwaysLoad: true },
      hindsight: { type: 'stdio', command: 'node', args: ['mcp-server.js'], env: { HINDSIGHT_MCP_HARNESS: 'claude-code' } },
    },
  }, null, 2) + '\n');

  // —— 插件（各端手工安装，页面只读）：Claude 装了 tidy@tools，Antigravity 装了同名 tidy，Codex 装了内置的 browser
  await mkdir(join(codexDir, 'plugins/cache/openai-bundled/browser/1.0.0'), { recursive: true });
  await mkdir(join(codexDir, 'plugins/cache/ponytail/ponytail/5.3.3'), { recursive: true });
  const tidyDir = join(claudeDir, 'plugins', 'cache', 'tools', 'tidy', '1.0.0');
  await mkdir(tidyDir, { recursive: true });
  await makeSkill(join(tidyDir, 'skills'), 'tidy-helper');
  await writeFile(join(tidyDir, '.mcp.json'), JSON.stringify({ mcpServers: {
    'tidy-lint': { command: 'node', env: { SECRET: 'do-not-expose' } },
    'tidy-format': { command: 'node' },
  } }));
  await writeFile(join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: {
    'tidy@tools': [{ scope: 'user', version: '1.0.0', installPath: tidyDir }],
    'ponytail@ponytail': [{ scope: 'user', version: '5.3.3' }],
  } }));
  await mkdir(join(agyDir, 'plugins', 'tidy'), { recursive: true });
  await writeFile(join(agyDir, 'plugins', 'tidy', 'plugin.json'), '{"name":"tidy","version":"1.0.1"}');
  await writeFile(join(agyDir, 'config.json'), JSON.stringify({ plugins: { tidy: { enabled: false } } }));
  await writeFile(join(agyDir, 'plugins', 'tidy', 'hooks.json'), JSON.stringify({ hooks: { PreInvocation: [{ command: 'do-not-expose' }] } }));
  await makeSkill(join(agyDir, 'plugins', 'tidy', 'skills'), 'tidy-review');
  await writeFile(join(agyDir, 'plugins', 'tidy', 'mcp_config.json'), JSON.stringify({ mcpServers: {
    'tidy-review-workspace-configuration-and-formatting': { command: 'do-not-expose' },
  } }));
  await mkdir(join(agyDir, 'plugins', 'ponytail'), { recursive: true });
  await writeFile(join(agyDir, 'plugins', 'ponytail', 'plugin.json'), '{"name":"ponytail","version":"5.3.3"}');
  const piDir = join(homeDir, '.pi', 'agent');
  const piPackage = join(piDir, 'git', 'github.com', 'DietrichGebert', 'ponytail');
  await mkdir(piPackage, { recursive: true });
  await writeFile(join(piPackage, 'package.json'), '{"name":"@dietrichgebert/ponytail","version":"5.3.3"}');
  await writeFile(join(piPackage, 'plugin.json'), '{"name":"ponytail"}');
  await makeSkill(join(piPackage, 'skills'), 'pi-package-skill');
  await mkdir(join(piDir, 'skills', 'empty-folder'), { recursive: true });
  await writeFile(join(piDir, 'skills', 'single.md'), '---\nname: standalone-skill\ndescription: 平铺 Skill\n---\n');
  const hindsightDir = join(homeDir, '.hindsight', 'coding-agents');
  await mkdir(join(hindsightDir, 'dist'), { recursive: true });
  await writeFile(join(hindsightDir, 'package.json'), '{"name":"@vectorize-io/hindsight-coding-agents","version":"0.9.1"}');
  const piExtension = join(hindsightDir, 'dist', 'pi.js');
  await writeFile(piExtension, 'throw new Error("只读扫描不得执行扩展");');
  const piSettings = { packages: ['git:github.com/DietrichGebert/ponytail'], extensions: [piExtension] };
  await writeFile(join(piDir, 'settings.json'), JSON.stringify(piSettings));

  // —— DSH 原生的 MCP：cordis.patch.yml 里一条 dsh-mcp-manager/server 配置
  await mkdir(join(dshHome, 'profiles', 'desktop'), { recursive: true });
  await writeFile(join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), "- insert:\n    - id: mcp-server-codegraph\n      name: '@deepseek-ai/dsh-mcp-manager/server'\n      config:\n        serverName: codegraph\n        transport: stdio\n        command: codegraph\n        args: [serve, --mcp]\n    - id: mcp-server-web\n      name: '@deepseek-ai/dsh-mcp-manager/server'\n      config:\n        serverName: web\n        transport: streamable-http\n        url: http://localhost:3000/mcp\n        headers:\n          Authorization: Bearer abc\n");

  // —— Hooks：Claude 用户配置一条；Antigravity 按来源名分组一条
  await writeFile(join(claudeDir, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Skill', hooks: [{ type: 'command', command: 'echo skill-used', timeout: 5 }] }] } }));
  await writeFile(join(agyDir, 'hooks.json'), JSON.stringify({ 'coding-agents': { PreInvocation: [{ command: 'node agy-hook.js', timeout: 30 }] } }));

  // —— 规则：Codex 有 AGENTS.md，DSH 的 AGENTS.md 是指向它的软链
  await writeFile(join(codexDir, 'AGENTS.md'), '# 全局协作规则\n\n- 所有回复使用中文。\n');
  await symlink(join(codexDir, 'AGENTS.md'), join(dshHome, 'AGENTS.md'));
  await writeFile(join(claudeDir, 'CLAUDE.md'), '# Claude 规则\n');

  let customHarnesses = [];
  let harnessCatalog = null;
  const sharing = { shareMcpTools: true, excludedSharedMcpServers: [] };
  let failSharing = false;
  const getSettings = () => ({
    describe: () => [{ ns: 'harness-plugin', value: sharing }],
    update: (_, patch) => {
      if (failSharing) throw new Error('共享设置保存失败');
      Object.assign(sharing, patch);
    },
  });
  const service = new PackageManagerService({ getSettings, harnessCatalog: () => harnessCatalog, customHarnesses: () => customHarnesses, root: join(dshHome, 'dsh-agent-packages'), homeDir, dshHome });
  await service.init();

  const bundled = await build({
    entryPoints: ['tests/fixtures/preview.jsx'],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'text' },
    alias: { '@deepseek-ai/dsh-client-ui-primitives': resolve('tests/fixtures/button.jsx') },
  });
  const handler = apiHandler(service);
  server = createServer((req, res) => {
    if (req.url === ENDPOINT) return void handler(req, res);
    if (req.url === '/preview.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return res.end(bundled.outputFiles[0].contents);
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Skills & MCP 管理验收</title><body style="margin:0;padding:24px;background:#181818;color:#f2f2f2;--dsw-alias-border-l2:#3a3e47;--dsw-alias-label-secondary:#a8b0be;--dsw-alias-label-primary:#f2f2f2;--dsw-alias-bg-layer-1:#22252b;--dsw-alias-state-active-primary:#608dff;--dsw-alias-state-error-primary:#ff8989;--dsw-alias-state-success-primary:#7fd8ab"><div id="app"></div><script src="/preview.js"></script></body></html>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/`;

  await mkdir('artifacts', { recursive: true });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 1000 }, locale: 'zh-CN', colorScheme: 'dark' });
  const pageErrors = [];
  const failedRequests = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  page.on('requestfailed', req => failedRequests.push(req.url()));
  const exists = async p => { try { await lstat(p); return true; } catch { return false; } };
  const row = (text, extra = '') => page.locator(`.ap-pkg-card${extra}`, { hasText: text }).first();
  const notice = re => page.locator('.ap-banner-notice', { hasText: re }).waitFor();
  // 端选择下拉：选「全部」对比 4 端，或只看某一端
  const pickAll = async () => {
    await page.locator('.ap-paths-btn').click();
    await page.getByLabel('全部', { exact: true }).check();
    await page.keyboard.press('Escape');
  };
  const pickOnly = async name => {
    await page.locator('.ap-paths-btn').click();
    await page.locator('.ap-pick-only', { hasText: name }).click();
    await page.keyboard.press('Escape');
  };
  const sw = (locator, harness) => locator.getByRole('switch', { name: new RegExp(`^${harness}：`) }).first();
  const waitForMatrixSync = target => target.waitForFunction(() => {
    const body = document.querySelector('.ap-matrix-scroll');
    const head = document.querySelector('.ap-matrix-head-scroll');
    return !body || !head || Math.abs(body.scrollLeft - head.scrollLeft) < 1;
  });

  const checkDetailOverflow = async (target, detail) => {
    const scroller = target.locator('.ap-matrix-scroll');
    await detail.waitFor();
    const before = await detail.boundingBox();
    await scroller.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await waitForMatrixSync(target);
    assert.ok(await scroller.evaluate(el => el.scrollLeft > 0));
    const after = await detail.boundingBox();
    assert.ok(Math.abs(before.x - after.x) < 1 && after.x >= 0 && after.x + after.width <= target.viewportSize().width,
      '横向滚动端列时，展开内容保持在可见面板内');
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await waitForMatrixSync(target);
  };

  const checkPluginOverflow = target => checkDetailOverflow(target, target.locator('.ap-plugin-details').filter({ hasText: 'tidy-review' }));

  await page.goto(url);
  await page.getByRole('tab', { name: /Skills/ }).waitFor();
  const tabNames = await page.getByRole('tab').allInnerTexts();
  assert.deepEqual(tabNames.map(t => t.replace(/\d+|需处理|待同步/g, '').trim()), ['Skills', 'MCP', 'Hooks', '插件', '规则']);
  assert.equal(await page.getByRole('button', { name: /添加包|解析仓库|检查更新/ }).count(), 0, '不再有清单、解析与版本检查入口');

  // 1. Skills：默认只看 Claude Code，只列该端有的、不显示状态格；没有分组、筛选与一致性徽章
  await row('notes').waitFor();
  assert.equal(await page.locator('.ap-paths-btn').innerText(), 'Claude Code');
  assert.equal(await page.locator('.ap-pkg-card', { hasText: 'other' }).count(), 0, '只列所选端有的 Skill');
  assert.equal(await page.locator('.ap-matrix .ap-cells').count(), 0, '单端不显示状态格');
  assert.doesNotMatch(await row('tidy-helper').innerText(), /插件 tidy/);
  await row('tidy-helper').getByRole('button').click();
  assert.match(await row('tidy-helper').innerText(), /插件 tidy/);
  await row('tidy-helper').getByRole('button').click();
  assert.equal(await page.getByRole('group', { name: '筛选' }).count(), 0);
  assert.equal(await page.getByText(/需处理|端一致|各端内容不同|各端配置不同/).count(), 0, '去掉分组与一致性说明');
  await page.screenshot({ path: 'artifacts/packages-desktop.png', fullPage: true });
  // 选「全部」：对比 4 端，已有格可点移除，没有该 Skill 的格只读，插件 Skill 格置灰禁用
  await pickAll();
  assert.equal(await page.locator('.ap-paths-btn').innerText(), '全部端');
  await row('other').waitFor();
  await row('shared-a').waitFor();
  assert.match(await row('stale').innerText(), /失效软链/);
  assert.equal(await sw(row('notes'), 'Claude Code').getAttribute('aria-checked'), 'true');
  assert.equal(await row('notes').getByRole('img', { name: 'Codex：没有' }).count(), 1);
  const tidySw = sw(row('tidy-helper'), 'Claude Code');
  assert.equal(await tidySw.isDisabled(), true, '插件 Skill 开关禁用');
  assert.match(await tidySw.getAttribute('aria-label'), /由插件 tidy 提供/);
  // 横滚矩阵只展开有记录的端，完整路径在可见面板内换行。
  const skillSearch = page.locator('.ap-search');
  await skillSearch.fill('tidy-helper');
  const skill = row('tidy-helper');
  const detail = skill.locator('.ap-row-detail');
  await skill.locator('.ap-row-toggle').click();
  assert.deepEqual(await detail.locator('strong').allTextContents(), ['Claude Code']);
  assert.equal(await detail.locator('code').innerText(), join(tidyDir, 'skills', 'tidy-helper'));
  for (const width of [1120, 585, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth));
    if (width === 390) await checkDetailOverflow(page, detail);
    await page.locator('.ap-matrix-frame').screenshot({ path: `artifacts/packages-skill-details-${width}.png` });
  }
  await skill.locator('.ap-row-toggle').click();
  await skillSearch.fill('');
  await row('stale').locator('.ap-row-toggle').click();
  assert.match(await row('stale').locator('.ap-row-detail').innerText(), /失效软链.*\/skills\/stale/s);
  await row('stale').locator('.ap-row-toggle').click();
  await page.setViewportSize({ width: 1360, height: 1000 });
  // 同步到其他端：只加不删；插件带来的、4 端都有的 Skill 没有同步入口
  assert.equal(await row('tidy-helper').getByRole('button', { name: /同步到其他端/ }).count(), 0, '插件 Skill 不能同步');
  assert.equal(await row('shared-a').getByRole('button', { name: /同步到其他端/ }).count(), 0, '4 端都有时不显示');
  assert.equal(await row('stale').getByRole('button', { name: /同步到其他端/ }).count(), 0, '只有失效软链时没有同步源');
  await row('notes').getByRole('button', { name: '把 notes 同步到其他端' }).click();
  const syncPanel = page.getByRole('group', { name: '把 notes 同步到其他端' });
  assert.match(await syncPanel.innerText(), /建软链指向 .*\/\.claude\/skills\/notes/);
  assert.equal(await syncPanel.getByRole('checkbox', { name: /Claude Code/ }).isDisabled(), true, '已有的端不能勾选');
  for (const name of [/Codex/, /Antigravity/, /DSH 原生/, /^Pi/]) assert.equal(await syncPanel.getByRole('checkbox', { name }).isChecked(), true, '默认勾选还没有的端');
  await page.screenshot({ path: 'artifacts/packages-skills-sync.png', fullPage: true });
  await page.setViewportSize({ width: 585, height: 1000 });
  await page.screenshot({ path: 'artifacts/packages-skills-sync-narrow.png', fullPage: true });
  await page.setViewportSize({ width: 1360, height: 1000 });
  await syncPanel.getByRole('checkbox', { name: /DSH 原生/ }).uncheck();
  await syncPanel.getByRole('checkbox', { name: /^Pi/ }).uncheck();
  await syncPanel.getByRole('button', { name: '同步到 2 端' }).click();
  await notice(/已把「notes」同步到 Codex、Antigravity/);
  assert.equal(await syncPanel.count(), 0, '成功后收起面板');
  assert.match(await sw(row('notes'), 'Codex').getAttribute('aria-label'), /Codex：软链 → .*\/\.claude\/skills\/notes/);
  assert.equal(await row('notes').getByRole('img', { name: 'DSH 原生：没有' }).count(), 1, '没勾选的端不动');
  assert.equal(await exists(join(dshHome, 'skills', 'notes')), false);
  await page.screenshot({ path: 'artifacts/packages-skills.png', fullPage: true });
  // 关掉提示条，下面的吸顶检查按原来的列表位置滚动
  await page.getByRole('button', { name: '关闭提示' }).click();
  // 表头吸顶：页面往下滚后，标题与端名列头停在视口顶部；超过 4 端进入横向滚动模式不吸顶，这里取消 Pi 按 4 端检查
  await page.locator('.ap-paths-btn').click();
  await page.getByLabel('对比 Pi', { exact: true }).uncheck();
  await page.getByLabel('对比 OpenCode', { exact: true }).uncheck();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1360, height: 360 });
  await page.evaluate(() => window.scrollTo(0, 240));
  const matrixTop = (await page.locator('.ap-matrix').first().boundingBox()).y;
  const headTop = (await page.locator('.ap-matrix > .ap-matrix-group').first().boundingBox()).y;
  assert.ok(matrixTop < -10 && Math.abs(headTop) <= 1, `表头应吸顶：列表顶 ${matrixTop}，表头 ${headTop}`);
  await page.screenshot({ path: 'artifacts/packages-sticky.png' });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 1360, height: 1000 });
  await pickAll();

  // Skills 移除：有跨端软链依赖时行内阻止提示；软链直接删除不动源目录；失效软链直接清理；单端行末移除实体目录进回收目录
  await sw(row('notes'), 'Claude Code').click();
  await row('notes').locator('.ap-row-error').getByText(/Codex、Antigravity 的软链指向/).waitFor();
  await page.screenshot({ path: 'artifacts/packages-skills-blocked.png', fullPage: true });
  await row('notes').locator('.ap-row-error').getByRole('button', { name: '知道了' }).click();

  await sw(row('notes'), 'Codex').click();
  await row('notes').locator('.ap-confirm p').getByText(/将删除 Codex 的软链.*源目录不受影响/).waitFor();
  await page.screenshot({ path: 'artifacts/packages-skills-remove.png', fullPage: true });
  await row('notes').locator('.ap-confirm').getByRole('button', { name: '确认删除' }).click();
  await notice(/已删除 Codex 的软链/);
  assert.equal(await exists(join(codexDir, 'skills', 'notes')), false);
  assert.equal(await exists(join(claudeDir, 'skills', 'notes')), true, '删除软链不动源目录');

  await sw(row('stale'), 'Antigravity').click();
  await row('stale').locator('.ap-confirm p').getByText(/将删除 Antigravity 的失效软链/).waitFor();
  await row('stale').locator('.ap-confirm').getByRole('button', { name: '确认删除' }).click();
  await row('stale').waitFor({ state: 'detached' });
  assert.equal(await exists(join(agyDir, 'skills', 'stale')), false);

  await pickOnly('Claude Code');
  await row('tidy-helper').waitFor();
  assert.equal(await row('tidy-helper').getByRole('button', { name: /移除/ }).count(), 0, '单端下插件 Skill 无移除按钮');
  await row('notes').getByRole('button', { name: '从 Claude Code 移除 notes' }).waitFor();

  await pickOnly('Codex');
  await row('other').getByRole('button', { name: '从 Codex 移除 other' }).waitFor();
  await page.screenshot({ path: 'artifacts/packages-skills-single.png', fullPage: true });
  await row('other').getByRole('button', { name: '从 Codex 移除 other' }).click();
  await row('other').locator('.ap-confirm p').getByText(/移入回收目录/).waitFor();
  await row('other').locator('.ap-confirm').getByRole('button', { name: '确认移入回收目录' }).click();
  await notice(/已把 Codex 的「other」移入回收目录/);
  await row('other').waitFor({ state: 'detached' });
  assert.equal(await exists(join(codexDir, 'skills', 'other')), false);
  const trashStamps = await readdir(join(dshHome, 'dsh-agent-packages', 'trash'));
  assert.equal(await exists(join(dshHome, 'dsh-agent-packages', 'trash', trashStamps[0], 'codex', 'other', 'SKILL.md')), true);
  await pickAll();

  // 标准共享目录只读，只有未读取该技能的端可以建链。
  const sharedRow = row('shared-only');
  await sharedRow.getByRole('button', { name: /同步到其他端/ }).click();
  const sharedPanel = sharedRow.getByRole('group', { name: /同步到其他端/ });
  assert.equal(await sharedPanel.locator('.ap-mono').innerText(), join(source, 'shared-only'));
  assert.equal(await sharedPanel.getByText('已有（共享目录）', { exact: true }).count(), 4);
  for (const name of ['Codex', 'DSH 原生', 'Pi', 'OpenCode']) {
    assert.equal(await sw(sharedRow, name).isDisabled(), true, `${name} 的共享 Skill 只读`);
    assert.equal(await sharedPanel.getByRole('checkbox', { name: new RegExp('^' + name) }).isDisabled(), true);
  }
  for (const name of [/Claude Code/, /Antigravity/]) assert.equal(await sharedPanel.getByRole('checkbox', { name }).isChecked(), true);
  await page.locator('.ap-matrix-frame').screenshot({ path: 'artifacts/packages-skills-shared-sync.png' });
  await page.setViewportSize({ width: 390, height: 1000 });
  await checkDetailOverflow(page, sharedPanel);
  assert.ok(await sharedPanel.evaluate(el => el.scrollWidth <= el.clientWidth), '共享路径和操作按钮应留在同步面板内');
  await page.locator('.ap-matrix-frame').screenshot({ path: 'artifacts/packages-skills-shared-sync-mobile.png' });
  await page.setViewportSize({ width: 1360, height: 1000 });
  await sharedPanel.getByRole('checkbox', { name: /Antigravity/ }).uncheck();
  await sharedPanel.getByRole('button', { name: '同步到 1 端' }).click();
  await notice(/已把「shared-only」同步到 Claude Code/);
  assert.match(await sw(sharedRow, 'Claude Code').getAttribute('aria-label'), /软链 → .*\/\.agents\/skills\/shared-only/);
  assert.equal(await exists(join(agyDir, 'skills', 'shared-only')), false);
  await pickOnly('Pi');
  await page.getByRole('button', { name: '关闭提示' }).evaluateAll(buttons => buttons.forEach(button => button.click()));
  await row('pi-package-skill').getByRole('button', { name: 'pi-package-skill', exact: true }).click();
  assert.match(await row('pi-package-skill').innerText(), /插件 .*ponytail/);
  assert.equal(await row('pi-package-skill').getByRole('button', { name: /移除|同步到其他端/ }).count(), 0);
  assert.equal(await sharedRow.getByRole('button', { name: /移除/ }).count(), 0);
  assert.equal(await sharedRow.getByRole('button', { name: /同步到其他端/ }).count(), 1);
  assert.equal(await page.locator('.ap-pkg-title', { hasText: 'empty-folder' }).count(), 0, '空目录不误报安装');
  await row('standalone-skill').getByRole('button', { name: 'standalone-skill', exact: true }).click();
  const fileDetail = row('standalone-skill').locator('.ap-row-detail');
  assert.equal(await fileDetail.locator('h4 span').innerText(), '文件');
  assert.equal(await fileDetail.locator('code').innerText(), join(piDir, 'skills', 'single.md'));
  assert.equal(await row('standalone-skill').getByRole('button', { name: /同步到其他端/ }).count(), 0, '文件不能作为目录同步');
  for (const width of [1360, 585, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: `artifacts/packages-skills-sources-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1360, height: 1000 });
  await row('standalone-skill').getByRole('button', { name: '从 Pi 移除 standalone-skill' }).click();
  assert.match(await row('standalone-skill').locator('.ap-confirm p').innerText(), /将把 Pi 的文件 .*single\.md 移入回收目录/);
  await row('standalone-skill').getByRole('button', { name: '确认移入回收目录' }).click();
  await row('standalone-skill').waitFor({ state: 'detached' });
  assert.equal(await exists(join(piDir, 'skills', 'single.md')), false);
  assert.equal(await exists(join(piPackage, 'skills', 'pi-package-skill', 'SKILL.md')), true, '包内文件未受影响');
  await pickAll();

  // 2. MCP：添加 / 编辑写入所选端、跨格式翻译、格子只能移除；DSH 原生写 cordis.patch.yml
  await page.getByRole('tab', { name: /MCP/ }).click();
  assert.equal(await page.locator('.ap-logs').count(), 0, '执行记录不跨视图');
  const graph = row('codegraph');
  await graph.locator('.ap-row-toggle').click();
  const share = graph.getByRole('switch', { name: '允许共享' });
  await expect(share).toBeChecked();
  await graph.screenshot({ path: 'artifacts/mcp-sharing-dark.png' });
  await share.click();
  await notice(/已禁止共享/);
  await expect(share).not.toBeChecked();
  assert.deepEqual(sharing.excludedSharedMcpServers, ['codegraph']);
  const darkStyle = await page.locator('body').getAttribute('style');
  await page.evaluate(() => document.body.setAttribute('style', 'margin:0;padding:24px;background:white;color:#202631'));
  for (const width of [585, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await checkDetailOverflow(page, graph.locator('.ap-mcp-sharing'));
    if (width === 390) await page.locator('.ap-matrix-frame').screenshot({ path: 'artifacts/mcp-sharing-light.png' });
  }
  await page.evaluate(style => document.body.setAttribute('style', style), darkStyle);
  await page.setViewportSize({ width: 1360, height: 1000 });
  failSharing = true;
  await share.click();
  await expect(page.locator('.ap-banner-error')).toContainText('共享设置保存失败');
  await expect(share).not.toBeChecked();
  failSharing = false;
  await share.click();
  await notice(/已允许共享/);
  await expect(share).toBeChecked();
  assert.deepEqual(sharing.excludedSharedMcpServers, []);
  await graph.locator('.ap-row-toggle').click();
  const pw = row('playwright');
  await pw.locator('.ap-row-toggle').click();
  await expect(pw.getByRole('switch', { name: '允许共享' })).toHaveCount(0);
  await pw.locator('.ap-row-toggle').click();
  // 没有该 MCP 的端不能点亮同步，提示改用「编辑」
  assert.equal(await sw(pw, 'Codex').count(), 0, '没有该 MCP 的端不是开关');
  assert.equal(await pw.getByRole('img', { name: 'Codex：没有，要写入该端请用「编辑」' }).count(), 1);
  assert.equal(await pw.getByRole('img', { name: 'DSH 原生：没有，要写入该端请用「编辑」' }).count(), 1);
  // 添加到 Codex：key 已在 Claude Code 存在时不能勾选写入（不覆盖、不同步），取消后只新增到 Codex
  const check = (label, on = true) => page.locator('.ap-editor .ap-check-item', { hasText: label }).locator('input').setChecked(on);
  const addBtn = () => page.locator('.ap-editor').getByRole('button', { name: /^添加到/ });
  await page.getByRole('button', { name: '添加 MCP' }).click();
  await page.locator('#ap-mcp-key').fill('playwright');
  await page.locator('#ap-mcp-command').fill('npx');
  await page.locator('#ap-mcp-args').fill('@playwright/mcp@latest');
  await page.locator('#ap-mcp-env-key-0').fill('TOKEN');
  await page.locator('.ap-editor [role="alert"]').getByText(/「playwright」在 Claude Code 已存在/).waitFor();
  assert.equal(await addBtn().isDisabled(), true, 'key 已存在的端被勾选时不能保存');
  await check('Claude Code', false);
  await check('Antigravity', false);
  await check('DSH 原生', false);
  await check(/^Pi/, false);
  await check('OpenCode', false);
  await addBtn().click();
  await notice(/已把「playwright」写入 Codex$/);
  // 成功提示 3 秒后自动消失
  await page.locator('.ap-banner-notice').waitFor({ state: 'detached', timeout: 5000 });
  const codexPw = (await readCodexMcpServers(join(codexDir, 'config.toml'))).playwright;
  assert.equal(codexPw.command, 'npx');
  assert.deepEqual(codexPw.env_vars, ['TOKEN']);
  // 手工添加 HTTP
  await page.getByRole('button', { name: '添加 MCP' }).click();
  await page.locator('#ap-mcp-key').fill('local-api');
  await page.getByRole('radio', { name: /HTTP/ }).check();
  await page.locator('#ap-mcp-url').fill('https://example.com/mcp');
  await check('Codex', false);
  await check('Claude Code', false);
  await check('DSH 原生', false);
  await check(/^Pi/, false);
  await check('OpenCode', false);
  assert.match(await page.locator('.ap-form-side .ap-code').inputValue(), /"url": "https:\/\/example.com\/mcp"/);
  await page.screenshot({ path: 'artifacts/packages-mcp-form.png', fullPage: true });
  await addBtn().click();
  await row('local-api').waitFor();
  assert.equal((await readJsonMcpServers(join(agyDir, 'mcp_config.json')))['local-api'].url, 'https://example.com/mcp');
  // 编辑只改一个端：没有「写入到」与「按端不同」，用「修改哪一端」切换；改 Claude Code 时 alwaysLoad 保留、Codex 不动
  await page.getByRole('button', { name: '编辑 playwright' }).click();
  assert.equal(await page.locator('#ap-mcp-key').isDisabled(), true);
  assert.equal(await page.locator('.ap-editor').getByText('写入到').count(), 0);
  assert.equal(await page.locator('.ap-editor').getByRole('button', { name: '按端不同' }).count(), 0);
  await page.locator('.ap-editor').getByRole('radio', { name: 'Claude Code' }).check();
  assert.match(await page.locator('.ap-form-side .ap-code').inputValue(), /"alwaysLoad": true/);
  await page.locator('#ap-mcp-args').fill('@playwright/mcp@latest --headless');
  await page.screenshot({ path: 'artifacts/packages-mcp-edit.png', fullPage: true });
  await page.locator('.ap-editor').getByRole('button', { name: '保存到 Claude Code' }).click();
  await notice(/已把「playwright」写入 Claude Code$/);
  const claudeJson = JSON.parse(await readFile(join(homeDir, '.claude.json'), 'utf8'));
  assert.equal(claudeJson.theme, 'dark');
  assert.equal(claudeJson.mcpServers.playwright.alwaysLoad, true);
  assert.deepEqual(claudeJson.mcpServers.playwright.args, ['@playwright/mcp@latest', '--headless']);
  assert.deepEqual((await readCodexMcpServers(join(codexDir, 'config.toml'))).playwright.args, ['@playwright/mcp@latest'], '编辑一端不改其他端');
  // 编辑带内联表 http_headers 的 Codex HTTP MCP：「将写入」正确显示表结构，保存后不写坏
  await page.getByRole('button', { name: '编辑 api-to-mcp' }).click();
  const codexHttpPreview = await page.locator('.ap-form-side .ap-code').inputValue();
  assert.match(codexHttpPreview, /\[mcp_servers\.api-to-mcp\.http_headers\]/);
  assert.match(codexHttpPreview, /Authorization = "Bearer demo-token"/);
  assert.match(codexHttpPreview, /X-Team = "codex"/);
  assert.doesNotMatch(codexHttpPreview, /0 = "\{"/);
  await page.setViewportSize({ width: 585, height: 1000 });
  await page.screenshot({ path: 'artifacts/packages-mcp-codex-http-edit.png', fullPage: true });
  await page.setViewportSize({ width: 1360, height: 1000 });
  await page.locator('#ap-mcp-url').fill('http://127.0.0.1:8089/mcp');
  await page.locator('.ap-editor').getByRole('button', { name: '保存到 Codex' }).click();
  await notice(/已把「api-to-mcp」写入 Codex$/);
  const savedApiToMcp = (await readCodexMcpServers(join(codexDir, 'config.toml')))['api-to-mcp'];
  assert.equal(savedApiToMcp.url, 'http://127.0.0.1:8089/mcp');
  assert.deepEqual(savedApiToMcp.http_headers, { Authorization: 'Bearer demo-token', 'X-Team': 'codex' });
  // 展开：逐字段对比，参数一行高亮
  await row('playwright').getByRole('button', { name: 'playwright', exact: true }).click();
  assert.match(await row('playwright').locator('.ap-diff tr.is-diff').first().innerText(), /参数/);
  // 移除需确认
  await sw(row('codegraph'), 'Codex').click();
  await row('codegraph').locator('.ap-confirm p').getByText(/将从 Codex 的 MCP 配置移除「codegraph」/).waitFor();
  await page.locator('.ap-confirm').screenshot({ path: 'artifacts/packages-confirm.png' });
  await row('codegraph').locator('.ap-confirm').getByRole('button', { name: '取消' }).click();
  // 添加到其他端：用已有端的配置预填，key 锁定，已有该 key 的端不能勾选；保存走添加，已有的端不动
  await page.getByRole('button', { name: '把 codegraph 添加到其他端' }).click();
  assert.equal(await page.locator('#ap-mcp-key').isDisabled(), true);
  assert.equal(await page.locator('#ap-mcp-key').inputValue(), 'codegraph');
  assert.equal(await page.locator('#ap-mcp-command').inputValue(), 'codegraph');
  const codexBox = page.locator('.ap-editor .ap-check-item', { hasText: 'Codex' }).locator('input');
  assert.equal(await codexBox.isChecked(), false);
  assert.equal(await codexBox.isDisabled(), true, '已有该 key 的端不能勾选');
  await check('Claude Code', false);
  await check(/^Pi/, false);
  await check('OpenCode', false);
  await page.screenshot({ path: 'artifacts/packages-mcp-add-elsewhere.png', fullPage: true });
  await addBtn().click();
  await notice(/已把「codegraph」写入 Antigravity$/);
  assert.equal((await readJsonMcpServers(join(agyDir, 'mcp_config.json'))).codegraph.command, 'codegraph');
  assert.equal((await readCodexMcpServers(join(codexDir, 'config.toml'))).codegraph.command, 'codegraph');
  // 把 hindsight 添加到 Antigravity：只新增这一端，已有端各自的值不动
  await page.getByRole('button', { name: '添加 MCP' }).click();
  await page.locator('#ap-mcp-key').fill('hindsight');
  await page.locator('#ap-mcp-command').fill('node');
  await page.locator('#ap-mcp-args').fill('mcp-server.js');
  await page.locator('#ap-mcp-env-key-0').fill('HINDSIGHT_MCP_HARNESS');
  await page.locator('#ap-mcp-env-val-0').fill('antigravity');
  await check('Codex', false);
  await check('Claude Code', false);
  await check('DSH 原生', false);
  await check(/^Pi/, false);
  await check('OpenCode', false);
  await addBtn().click();
  await notice(/已把「hindsight」写入 Antigravity$/);
  assert.equal((await readCodexMcpServers(join(codexDir, 'config.toml'))).hindsight.env.HINDSIGHT_MCP_HARNESS, 'codex');
  assert.equal(JSON.parse(await readFile(join(homeDir, '.claude.json'), 'utf8')).mcpServers.hindsight.env.HINDSIGHT_MCP_HARNESS, 'claude-code');
  assert.equal((await readJsonMcpServers(join(agyDir, 'mcp_config.json'))).hindsight.env.HINDSIGHT_MCP_HARNESS, 'antigravity');
  // 添加时变量可按端取不同的值：一次写入多端，各端各自的值
  await page.getByRole('button', { name: '添加 MCP' }).click();
  await page.locator('#ap-mcp-key').fill('multi-env');
  await page.locator('#ap-mcp-command').fill('node');
  await page.locator('#ap-mcp-env-key-0').fill('MODE');
  await check('Claude Code', false);
  await check('DSH 原生', false);
  await check(/^Pi/, false);
  await check('OpenCode', false);
  await page.locator('.ap-editor').getByRole('button', { name: '按端不同' }).click();
  const modeVal = h => page.getByRole('textbox', { name: `MODE 在 ${h} 的值` });
  await modeVal('Codex').fill('fast');
  await modeVal('Antigravity').fill('safe');
  await page.screenshot({ path: 'artifacts/packages-mcp-env-split.png', fullPage: true });
  await page.setViewportSize({ width: 585, height: 1000 });
  await page.screenshot({ path: 'artifacts/packages-mcp-env-split-panel.png', fullPage: true });
  await page.setViewportSize({ width: 1360, height: 1000 });
  await addBtn().click();
  await notice(/已把「multi-env」写入 Codex、Antigravity$/);
  assert.equal((await readCodexMcpServers(join(codexDir, 'config.toml')))['multi-env'].env.MODE, 'fast');
  assert.equal((await readJsonMcpServers(join(agyDir, 'mcp_config.json')))['multi-env'].env.MODE, 'safe');
  await page.screenshot({ path: 'artifacts/packages-mcp.png', fullPage: true });
  // DSH 原生：格子可点移除；添加写入 profile 的 cordis.patch.yml，预览按补丁 YAML 显示；key 按 DSH 规则校验
  const dshPatch = join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
  const dshCell = sw(row('codegraph'), 'DSH 原生');
  assert.equal(await dshCell.isDisabled(), false);
  assert.equal(await dshCell.getAttribute('aria-checked'), 'true');
  await page.getByRole('button', { name: '添加 MCP' }).click();
  await page.locator('#ap-mcp-key').fill('a.b');
  await page.locator('#ap-mcp-command').fill('npx');
  await page.locator('.ap-editor [role="alert"]').getByText(/DSH 原生的 key 只能包含字母、数字、下划线和短横线/).waitFor();
  await page.locator('.ap-editor [role="alert"]').getByText(/Pi 的 key 只能包含字母、数字、下划线和短横线/).waitFor();
  assert.match(await page.locator('.ap-editor .ap-check-item', { hasText: 'DSH 原生' }).innerText(), /key 只能含字母、数字、_ 和 -/);
  assert.equal(await addBtn().isDisabled(), true, 'key 不符合 DSH 规则且勾选了 DSH 时不能保存');
  await page.locator('#ap-mcp-key').fill('brave');
  await page.locator('#ap-mcp-args').fill('-y brave-mcp');
  await page.locator('#ap-mcp-env-key-0').fill('BRAVE_KEY');
  await check('Codex', false);
  await check('Claude Code', false);
  await check('Antigravity', false);
  await check(/^Pi/, false);
  await check('OpenCode', false);
  const side = await page.locator('.ap-form-side').innerText();
  const dshCode = await page.locator('.ap-form-side .ap-code').inputValue();
  assert.match(side, new RegExp(`DSH 原生 · ${dshPatch.replaceAll('/', '\\/')}`), '新增预览写明 profile 补丁');
  assert.match(dshCode, /config:\n {2}serverName: "brave"\n {2}transport: "stdio"/);
  assert.match(dshCode, /BRAVE_KEY: !!js process\.env\.BRAVE_KEY \?\? ''/);
  await page.screenshot({ path: 'artifacts/packages-mcp-dsh-form.png', fullPage: true });
  await addBtn().click();
  await notice(/已把「brave」写入 DSH 原生$/);
  let dshText = await readFile(dshPatch, 'utf8');
  assert.match(dshText, /- id: mcp-server-brave\n {6}name: "@deepseek-ai\/dsh-mcp-manager\/server"\n {6}config:\n {8}serverName: brave\n {8}transport: stdio\n {8}command: npx\n/);
  assert.match(dshText, /BRAVE_KEY: !!js process\.env\.BRAVE_KEY \?\? ''\n/);
  // 只看 DSH：行末有「编辑」「移除」；编辑只改这个条目
  await pickOnly('DSH 原生');
  await row('codegraph').waitFor();
  await page.getByRole('button', { name: '编辑 codegraph' }).click();
  await page.locator('#ap-mcp-args').fill('serve --mcp --verbose');
  await page.screenshot({ path: 'artifacts/packages-mcp-dsh-edit.png', fullPage: true });
  await page.locator('.ap-editor').getByRole('button', { name: '保存到 DSH 原生' }).click();
  await notice(/已把「codegraph」写入 DSH 原生$/);
  dshText = await readFile(dshPatch, 'utf8');
  assert.match(dshText, /serverName: codegraph\n {8}transport: stdio\n {8}command: codegraph\n {8}args:\n {10}- serve\n {10}- --mcp\n {10}- --verbose\n/);
  assert.match(dshText, /- id: mcp-server-brave/, '编辑不动其他条目');
  // 编辑 HTTP 条目：支持在「将写入」中校验、还原并直接编辑 headers 与 timeout 等额外字段
  await page.getByRole('button', { name: '编辑 web' }).click();
  const dshEditor = page.locator('#ap-mcp-code-dsh');
  const dshSaveBtn = page.locator('.ap-editor').getByRole('button', { name: '保存到 DSH 原生' });
  await dshEditor.fill('config:\n  serverName: "other"\n  transport: "streamable-http"\n  url: "http://localhost:3000/mcp"');
  await page.locator('.ap-form-side .ap-code-editor.is-bad').waitFor();
  await page.locator('.ap-form-side [role="alert"]').getByText(/serverName/).waitFor();
  assert.equal(await dshSaveBtn.isDisabled(), true, '配置校验失败时应禁用保存');
  await page.getByRole('button', { name: '还原 DSH 原生 配置' }).click();
  assert.equal(await page.locator('.ap-form-side [role="alert"]').count(), 0);
  await page.locator('#ap-mcp-url').fill('http://localhost:4000/mcp');
  await dshSaveBtn.click();
  await notice(/已把「web」写入 DSH 原生$/);
  assert.match(await readFile(dshPatch, 'utf8'), /url: http:\/\/localhost:4000\/mcp\n {8}headers:\n {10}Authorization: Bearer abc\n/, '编辑不丢 headers');

  await page.getByRole('button', { name: '编辑 web' }).click();
  await dshEditor.fill([
    'config:',
    '  serverName: "web"',
    '  transport: "streamable-http"',
    '  url: "http://localhost:4000/mcp"',
    '  headers:',
    '    Authorization: "Bearer updated"',
    '  timeout: 15000',
  ].join('\n'));
  // 右侧编辑会反向同步 headers 与额外字段到表单；接着在左侧改 url，确认不会丢掉右侧修改
  await page.locator('#ap-mcp-url').fill('http://localhost:4100/mcp');
  assert.match(await dshEditor.inputValue(), /Authorization: "Bearer updated"/);
  assert.match(await dshEditor.inputValue(), /timeout: 15000/);
  await page.screenshot({ path: 'artifacts/packages-mcp-dsh-code-edit.png', fullPage: true });
  await dshSaveBtn.click();
  await notice(/已把「web」写入 DSH 原生$/);
  const updatedDshText = await readFile(dshPatch, 'utf8');
  assert.match(updatedDshText, /url: http:\/\/localhost:4100\/mcp\n {8}headers:\n {10}Authorization: Bearer updated\n {8}timeout: 15000/);
  // 移除需确认，提示会删两层里的同名条目
  await page.getByRole('button', { name: '从 DSH 原生 移除 brave' }).click();
  await row('brave').locator('.ap-confirm p').getByText(/全局与 profile 两层里的同名条目都会删除/).waitFor();
  await page.screenshot({ path: 'artifacts/packages-mcp-dsh.png', fullPage: true });
  await row('brave').locator('.ap-confirm').getByRole('button', { name: '确认移除' }).click();
  await page.locator('.ap-pkg-card', { hasText: 'brave' }).waitFor({ state: 'detached' });
  assert.doesNotMatch(await readFile(dshPatch, 'utf8'), /brave/);
  await pickAll();
  // 只看 Claude Code：没有状态格，行末「编辑」「移除」；移除前确认
  await pickOnly('Claude Code');
  assert.equal(await page.locator('.ap-matrix .ap-cells').count(), 0);
  assert.equal(await page.locator('.ap-pkg-card', { hasText: 'codegraph' }).count(), 0, '只列 Claude Code 有的 MCP');
  await page.getByRole('button', { name: '从 Claude Code 移除 playwright' }).click();
  await row('playwright').locator('.ap-confirm p').getByText(/将从 Claude Code 的 MCP 配置移除「playwright」/).waitFor();
  await page.screenshot({ path: 'artifacts/packages-mcp-single.png', fullPage: true });
  await row('playwright').locator('.ap-confirm').getByRole('button', { name: '取消' }).click();
  await pickAll();

  // 3. 插件：只读，状态格展示各端安装情况；没有开关、市场分组和「添加市场」
  await page.getByRole('tab', { name: /插件/ }).click();
  // 单端仅展示该端的本地资源；停用项可查，不向全局列表提供资源。
  await pickOnly('Antigravity');
  assert.doesNotMatch(await row('tidy').innerText(), /1\.0\.1/);
  await row('tidy').getByRole('button').click();
  const agyDetail = row('tidy').getByRole('region', { name: 'Antigravity', exact: true });
  assert.match(await agyDetail.innerText(), /1\.0\.1/);
  assert.match(await agyDetail.innerText(), /已停用/);
  assert.match(await agyDetail.innerText(), /PreInvocation/);
  assert.match(await agyDetail.innerText(), /tidy-review-workspace/);
  assert.doesNotMatch(await row('tidy').innerText(), /tidy-helper|do-not-expose/);
  await pickOnly('DSH 原生');
  await page.getByText('DSH 原生 没有插件机制。').waitFor();
  await pickAll();
  const tidy = row('tidy');
  await tidy.waitFor();
  const claudeDetail = tidy.getByRole('region', { name: 'Claude Code', exact: true });
  assert.match(await claudeDetail.innerText(), /1\.0\.0/);
  assert.match(await claudeDetail.innerText(), /已启用/);
  assert.match(await claudeDetail.innerText(), /tidy-helper/);
  assert.match(await claudeDetail.innerText(), /tidy-lint/);
  assert.doesNotMatch(await claudeDetail.innerText(), /tidy-review|do-not-expose/);
  assert.equal(await tidy.locator('.ap-plugin-detail').count(), 2);
  for (const width of [1360, 585, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const detail = tidy.locator('.ap-plugin-details');
    assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth), `插件详情 ${width}px 应在面板内换行`);
    if (width === 390) await checkPluginOverflow(page);
    await page.locator('.ap').screenshot({ path: `artifacts/packages-plugin-details-${width}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 1000 });
  assert.equal(await tidy.getByRole('switch').count(), 0, '插件格只读');
  assert.equal(await tidy.getByRole('img', { name: 'Claude Code：已安装 1.0.0' }).count(), 1);
  assert.equal(await tidy.getByRole('img', { name: 'Codex：未安装' }).count(), 1);
  assert.equal(await tidy.getByRole('img', { name: 'DSH 原生：没有插件机制' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '添加市场' }).count(), 0);
  assert.equal(await page.locator('.ap-matrix-group', { hasText: '市场' }).count(), 0);
  assert.equal(await page.locator('.ap-pkg-card', { hasText: 'ponytail' }).count(), 1, 'Pi Ponytail 与其他端合并同一行');
  assert.equal(await row('ponytail').getByRole('img', { name: 'Pi：已安装 5.3.3（资源包）', exact: true }).count(), 1);
  await page.locator('.ap-matrix-frame').screenshot({ path: 'artifacts/packages-pi-plugins-matrix.png' });
  const codexFile = join(codexDir, 'config.toml');
  const savedConfig = await readFile(codexFile, 'utf8');
  await writeFile(codexFile, savedConfig + '\n[plugins."missing@tools"]\nenabled = true\n');
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.ap-plugin-errors').getByText(/missing@tools/).waitFor();
  assert.equal(await page.locator('.ap-pkg-card', { hasText: 'missing' }).count(), 0);
  await page.setViewportSize({ width: 585, height: 1000 });
  await page.locator('.ap').screenshot({ path: 'artifacts/packages-plugin-missing.png' });
  await mkdir(join(codexDir, 'plugins/cache/tools/missing/local'), { recursive: true });
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await row('missing').waitFor();
  assert.equal(await page.locator('.ap-plugin-errors').count(), 0);
  await writeFile(codexFile, savedConfig);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await row('missing').waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1360, height: 1000 });
  await pickOnly('Pi');
  assert.equal(await row('ponytail').locator('.ap-row-meta').innerText(), '资源包');
  await row('ponytail').getByRole('button').click();
  assert.match(await row('ponytail').locator('.ap-row-detail').innerText(), /pi-package-skill/);
  await row('ponytail').getByRole('button').click();
  assert.equal(await page.locator('.ap-pkg-card').count(), 2, 'Pi 单端列出资源包及本地扩展');
  await row('hindsight-coding-agents').getByRole('button').click();
  assert.match(await row('hindsight-coding-agents').innerText(), /本地扩展/);
  assert.match(await row('hindsight-coding-agents').locator('.ap-row-detail').innerText(), /0\.9\.1/);
  assert.match(await row('hindsight-coding-agents').locator('.ap-row-detail').innerText(), /dist\/pi\.js/);
  await page.locator('.ap-paths-btn').click();
  await page.locator('.ap-paths-list').getByText(join(piDir, 'settings.json'), { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  for (const width of [1360, 585, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Pi 插件 ${width}px 无整页横向溢出`);
    await page.locator('.ap').screenshot({ path: `artifacts/packages-pi-plugins-${width}.png` });
  }
  await writeFile(join(piDir, 'settings.json'), '{}');
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.getByText('还没有已安装的资源包或本地扩展。', { exact: true }).waitFor();
  await writeFile(join(piDir, 'settings.json'), '{"secret":"do-not-expose",');
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.ap-read-errors').getByText(/JSON 格式错误/).waitFor();
  assert.doesNotMatch(await page.locator('.ap-read-errors').innerText(), /do-not-expose/);
  await writeFile(join(piDir, 'settings.json'), JSON.stringify(piSettings));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await row('ponytail').waitFor();
  await pickAll();
  await page.setViewportSize({ width: 1360, height: 1000 });
  assert.equal(await page.locator('.ap-read-errors').count(), 0, '修复配置并刷新后清除错误');
  // 本机路径收在下拉里：插件视图给出各端命令或 Pi 配置文件；Esc 或点别处收起
  assert.equal(await page.locator('.ap-paths-list').isVisible(), false);
  await page.locator('.ap-paths-btn').click();
  await page.locator('.ap-paths-list').getByText('claude plugin').waitFor();
  assert.equal(await page.getByLabel('全部', { exact: true }).isChecked(), true);
  // 浮层不超出插件区域（宽屏与面板宽度、按钮右侧还有其他按钮时都一样）
  const inside = async label => {
    const ap = await page.locator('.ap').boundingBox();
    const list = await page.locator('.ap-paths-list').boundingBox();
    assert.ok(list.x >= ap.x - 1 && list.x + list.width <= ap.x + ap.width + 1, `${label} 下拉浮层超出页面：${JSON.stringify({ ap, list })}`);
    const spill = await page.locator('.ap-paths-list span').evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > el.closest('.ap-paths-list').getBoundingClientRect().right + 1).length);
    assert.equal(spill, 0, `${label} 下拉里的路径应换行，不能伸出浮层`);
  };
  await inside('宽屏插件视图');
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /MCP/ }).click();
  await page.setViewportSize({ width: 585, height: 1000 });
  await page.locator('.ap-paths-btn').click();
  await inside('面板宽度 MCP 视图');
  await page.screenshot({ path: 'artifacts/packages-paths-panel.png' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1360, height: 1000 });
  await page.getByRole('tab', { name: /插件/ }).click();
  await page.locator('.ap-paths-btn').click();
  await page.screenshot({ path: 'artifacts/packages-paths.png', fullPage: true });
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.ap-paths-list').isVisible(), false, 'Esc 收起');
  await page.locator('.ap-paths-btn').click();
  await page.locator('.ap-matrix-group').first().click();
  assert.equal(await page.locator('.ap-paths-list').isVisible(), false, '点别处收起');
  assert.equal(await page.getByText(/插件请用各端原生命令手工安装|直接读取 4 端/).count(), 0, '视图说明文字已去掉');
  assert.equal(await page.locator('.ap-pkg-card', { hasText: 'browser' }).count(), 0, '内置插件默认折叠');
  assert.equal((await row('tidy').locator('.ap-row-meta').textContent()).trim(), 'tools', '插件所属市场显示在名称下一行');
  await page.locator('.ap-matrix-group', { hasText: '内置插件' }).getByRole('button', { name: '展开' }).click();
  await row('browser').waitFor();
  await page.screenshot({ path: 'artifacts/packages-plugins.png', fullPage: true });

  // 3b. Hooks：按所选端分组；DSH 原生读 ~/.dsh/hooks.json，提示改后重启；展开看完整命令与所在文件
  await page.getByRole('tab', { name: /Hooks/ }).click();
  const hookRow = page.locator('.ap-pkg-card', { hasText: 'PreToolUse' });
  // 按端折叠，默认收起；标题仍显示条数；搜索时自动展开
  const hookGroup = name => page.locator('.ap-matrix-group', { hasText: name }).getByRole('button', { expanded: false });
  await hookGroup('Claude Code').waitFor();
  assert.equal(await page.locator('.ap-pkg-card').count(), 0, '默认收起，不列条目');
  await page.getByPlaceholder('搜索名称').fill('agy-hook');
  await page.locator('.ap-pkg-card', { hasText: 'PreInvocation' }).waitFor();
  assert.equal(await hookRow.count(), 0, '搜索只列匹配的条目');
  await page.getByPlaceholder('搜索名称').fill('');
  assert.equal(await page.locator('.ap-pkg-card').count(), 0, '清空搜索恢复收起');
  const hookGroupStyle = await page.locator('.ap-hooks-list > .ap-matrix-group').first().evaluate(el => {
    const cs = getComputedStyle(el);
    const h3 = getComputedStyle(el.querySelector('h3'));
    return { bg: cs.backgroundColor, pos: cs.position, height: Math.round(el.getBoundingClientRect().height), fontSize: h3.fontSize };
  });
  assert.equal(hookGroupStyle.bg, 'rgba(0, 0, 0, 0)', 'Hooks 分组底色与列表容器一致');
  assert.equal(hookGroupStyle.pos, 'static', 'Hooks 分组不做吸顶');
  assert.ok(hookGroupStyle.height >= 44, `Hooks 分组行高应与常规条目一致（>= 44px）：${hookGroupStyle.height}`);
  assert.equal(hookGroupStyle.fontSize, '14px', 'Hooks 分组标题字号应与常规行一致');
  await page.screenshot({ path: 'artifacts/packages-hooks-collapsed.png', fullPage: true });
  await hookGroup('Claude Code').click();
  await hookGroup('Antigravity').click();
  await hookRow.waitFor();
  const chevronAlign = await page.evaluate(() => {
    const groupX = document.querySelector('.ap-hooks-list > .ap-matrix-group .ap-row-chevron')?.getBoundingClientRect().left;
    const itemX = document.querySelector('.ap-hooks-list > .ap-pkg-card .ap-row-chevron')?.getBoundingClientRect().left;
    return { groupX, itemX };
  });
  assert.ok(Math.abs(chevronAlign.groupX - chevronAlign.itemX) <= 1, `Hooks 分组箭头应与条目箭头左对齐：${JSON.stringify(chevronAlign)}`);
  assert.match(await hookRow.innerText(), /Skill[\s\S]*用户配置 · echo skill-used · 超时 5s/);
  assert.match(await page.locator('.ap-pkg-card', { hasText: 'PreInvocation' }).innerText(), /coding-agents · node agy-hook\.js/);
  await page.locator('.ap-matrix-group', { hasText: 'DSH 原生' }).getByText('改后重启 DSH 生效').waitFor();
  assert.equal(await page.locator('.ap-matrix').getByRole('switch').count(), 0, 'Hooks 只读');
  await hookRow.getByRole('button', { name: 'PreToolUse', exact: true }).click();
  await hookRow.locator('.ap-code').getByText('echo skill-used').waitFor();
  await page.screenshot({ path: 'artifacts/packages-hooks.png', fullPage: true });
  // 增删改：只有用户配置的 hook 有编辑、删除；新增一次一个端
  const claudeSettingsFile = join(claudeDir, 'settings.json');
  await page.getByRole('button', { name: '添加 Hook' }).click();
  await page.locator('.ap-editor').getByRole('radio', { name: 'Claude Code' }).check();
  await page.locator('#ap-hook-event').fill('Stop');
  await page.locator('#ap-hook-command').fill('echo done');
  await page.locator('#ap-hook-timeout').fill('10');
  await page.screenshot({ path: 'artifacts/packages-hooks-form.png', fullPage: true });
  await page.locator('.ap-editor').getByRole('button', { name: '添加到 Claude Code' }).click();
  await notice(/已新增 Claude Code 的 Stop hook/);
  let claudeSettings = JSON.parse(await readFile(claudeSettingsFile, 'utf8'));
  assert.deepEqual(claudeSettings.hooks.Stop, [{ hooks: [{ type: 'command', command: 'echo done', timeout: 10 }] }]);
  assert.equal(claudeSettings.hooks.PreToolUse[0].hooks[0].command, 'echo skill-used', '其他 hook 不动');
  await page.getByRole('button', { name: '编辑 Stop hook：echo done' }).click();
  await page.locator('#ap-hook-command').fill('echo bye');
  await page.locator('.ap-editor').getByRole('button', { name: '保存', exact: true }).click();
  await notice(/已修改 Claude Code 的 Stop hook/);
  assert.equal(JSON.parse(await readFile(claudeSettingsFile, 'utf8')).hooks.Stop[0].hooks[0].command, 'echo bye');
  await page.getByRole('button', { name: '删除 Stop hook：echo bye' }).click();
  await page.locator('.ap-confirm').getByRole('button', { name: '确认删除' }).click();
  await notice(/已删除 Claude Code 的 Stop hook/);
  claudeSettings = JSON.parse(await readFile(claudeSettingsFile, 'utf8'));
  assert.equal(claudeSettings.hooks.Stop, undefined);
  assert.equal(claudeSettings.hooks.PreToolUse.length, 1);
  await pickOnly('Claude Code');
  assert.equal(await page.locator('.ap-pkg-card', { hasText: 'PreInvocation' }).count(), 0, '只看 Claude Code 时不列其他端');
  assert.match(await page.getByRole('tab', { name: /Hooks/ }).innerText(), /Hooks\s*1/);
  await pickAll();

  // 4. 规则：无工具栏与「本机路径」，「新建片段」在「规则片段」表头右侧；纳管本机文件 → 新建片段 → 开启 DSH（软链拆分）→ 预览；不再提供排序
  await page.getByRole('tab', { name: /规则/ }).click();
  await page.getByText('还没有规则片段').waitFor();
  assert.equal(await page.locator('.ap-toolbar').count(), 0, '规则视图不显示顶部工具栏');
  assert.equal(await page.getByText('本机路径').count(), 0, '规则视图去掉本机路径');
  const rulesGroup = page.locator('.ap-rules-main > .ap-matrix-group').first();
  const newSnippetBtn = rulesGroup.getByRole('button', { name: '新建片段' });
  await newSnippetBtn.waitFor();
  const [groupBox, titleBox, btnBox] = await Promise.all([
    rulesGroup.boundingBox(),
    rulesGroup.locator('h3').boundingBox(),
    newSnippetBtn.boundingBox(),
  ]);
  assert.ok(btnBox.height <= 28, `表头「新建片段」按钮应缩小（<= 28px）：${btnBox.height}`);
  assert.ok(Math.abs(titleBox.y + titleBox.height / 2 - (btnBox.y + btnBox.height / 2)) < 6, '「新建片段」应与「规则片段」标题垂直居中对齐');
  assert.ok(btnBox.x + btnBox.width <= groupBox.x + groupBox.width + 1, '「新建片段」不应超出表头容器');
  const checkRuleActions = async () => {
    const area = await rulesGroup.locator('.ap-group-action').boundingBox();
    const button = await newSnippetBtn.boundingBox();
    assert.ok(area.width <= 96, `规则操作列收窄：${area.width}px`);
    assert.ok(Math.abs(area.x + area.width / 2 - button.x - button.width / 2) <= 1, '新建片段在操作列内水平居中');
    assert.ok(Math.abs(area.y + area.height / 2 - button.y - button.height / 2) <= 1, '新建片段在操作列内垂直居中');
    assert.equal(await page.getByRole('button', { name: /^(上移|下移) / }).count(), 0, '不再提供片段排序操作');
    for (const action of await page.locator('.ap-rule-actions').all()) {
      const box = await action.boundingBox();
      const buttons = action.getByRole('button');
      assert.equal(await buttons.count(), 1, '片段行仅保留删除操作');
      const removeBox = await buttons.boundingBox();
      assert.ok(Math.abs(box.x + box.width / 2 - removeBox.x - removeBox.width / 2) <= 1, '删除按钮在操作列内居中');
    }
  };
  await checkRuleActions();
  assert.equal(await page.locator('.ap-rules-main .ap-matrix-group', { hasText: '各端文件' }).count(), 0, '不再渲染冗余的「各端文件」分组标题行');
  assert.equal(await page.getByText('写入状态', { exact: true }).count(), 0, '规则矩阵不再显示写入状态行');
  // 纳管读取失败：错误留在该行，什么都没改；刷新后该行消失
  await rm(join(claudeDir, 'CLAUDE.md'));
  const claudeFileRow = page.locator('.ap-unmanaged-row', { hasText: 'Claude Code · CLAUDE.md' });
  await claudeFileRow.getByRole('button', { name: '纳管' }).click();
  await page.getByRole('button', { name: '确认纳管' }).click();
  await claudeFileRow.locator('.ap-row-error').getByText(/纳管失败：目标文件不存在/).waitFor();
  assert.equal(await page.locator('.ap-banner-error').count(), 0, '读取失败不再只显示在页面顶部');
  await page.screenshot({ path: 'artifacts/packages-adopt-fail.png', fullPage: true });
  await claudeFileRow.getByRole('button', { name: '刷新' }).click();
  await claudeFileRow.waitFor({ state: 'detached' });
  const codexAgents = await readFile(join(codexDir, 'AGENTS.md'), 'utf8');
  const dshFileRow = page.locator('.ap-unmanaged-row', { hasText: 'DSH 原生 · AGENTS.md' });
  await dshFileRow.getByRole('button', { name: '纳管' }).click();
  await dshFileRow.locator('.ap-confirm p').getByText(/的软链，写入时会拆分为独立文件/).waitFor();
  await dshFileRow.locator('.ap-confirm').getByRole('button', { name: '取消' }).click();
  const codexFileRow = page.locator('.ap-unmanaged-row', { hasText: 'Codex · AGENTS.md' });
  await codexFileRow.getByRole('button', { name: '纳管' }).click();
  await page.getByRole('button', { name: '确认纳管' }).click();
  await page.locator('.ap-rule-row', { hasText: 'Codex 现有 AGENTS.md' }).waitFor();
  assert.equal(await readFile(join(codexDir, 'AGENTS.md'), 'utf8'), codexAgents, '纳管后 Codex 文件内容不变');
  await page.getByRole('button', { name: '新建片段' }).click();
  await page.locator('#ap-rule-title-__new__').fill('DSH 私有规则');
  await page.locator('#ap-rule-content-__new__').fill('## DSH 原生私有规则\n- 简短汇报执行进展');
  assert.equal(await page.getByRole('tab', { name: /规则.*未保存/ }).count(), 1);
  await page.getByRole('button', { name: '添加片段' }).click();
  const dshRule = page.locator('.ap-rule-row', { hasText: 'DSH 私有规则' });
  await dshRule.waitFor();
  // 写入失败：不恢复状态行；预览区保留同步确认和重试入口，重试只写这一端
  await chmod(dshHome, 0o555);
  try {
    await sw(dshRule, 'DSH 原生').click();
    await notice(/已保存规则，1 端写入失败/);
  } finally {
    await chmod(dshHome, 0o755);
  }
  assert.match(await page.locator('.ap-banner-notice').getAttribute('class'), /is-warn/);
  assert.equal(await page.getByText('写入状态', { exact: true }).count(), 0, '写入失败时也不显示状态行');
  const writeActions = page.locator('.ap-rule-preview .ap-rule-write-actions');
  await writeActions.getByRole('button', { name: '重试写入 DSH', exact: true }).waitFor();
  await writeActions.getByRole('button', { name: /^同步 \d+ 端$/ }).click();
  const syncConfirm = page.locator('.ap-rule-preview .ap-confirm');
  await syncConfirm.getByRole('button', { name: '确认同步', exact: true }).waitFor();
  await syncConfirm.getByRole('button', { name: '取消', exact: true }).click();
  await page.screenshot({ path: 'artifacts/packages-rules-fail.png', fullPage: true });
  await page.setViewportSize({ width: 585, height: 1000 });
  await page.screenshot({ path: 'artifacts/packages-rules-fail-panel.png', fullPage: true });
  await page.setViewportSize({ width: 1360, height: 1000 });
  // 部分失败的警示提示不自动消失
  await page.waitForTimeout(3500);
  assert.equal(await page.locator('.ap-banner-notice.is-warn').count(), 1, '警示提示应保留到手动关闭');
  await writeActions.getByRole('button', { name: '重试写入 DSH', exact: true }).click();
  await notice(/规则同步完成/);
  assert.equal((await lstat(join(dshHome, 'AGENTS.md'))).isSymbolicLink(), false);
  assert.equal(await readFile(join(dshHome, 'AGENTS.md'), 'utf8'), '## DSH 原生私有规则\n- 简短汇报执行进展\n');
  assert.equal(await readFile(join(codexDir, 'AGENTS.md'), 'utf8'), codexAgents, '只写变化的端');
  await page.locator('.ap-rule-preview .ap-seg-item', { hasText: 'DSH' }).click();
  assert.match(await page.locator('.ap-instr-preview').innerText(), /DSH 原生私有规则/);
  // 编辑未保存时预览即时反映，并标注
  await dshRule.getByRole('button', { name: 'DSH 私有规则', exact: true }).click();
  await page.locator('textarea[id^="ap-rule-content-snippet-"]').fill('## DSH 原生私有规则\n- 编辑中的内容');
  await page.locator('.ap-rule-preview').getByText('预览包含未保存的编辑').waitFor();
  assert.match(await page.locator('.ap-instr-preview').innerText(), /编辑中的内容/);
  await dshRule.getByRole('button', { name: '取消' }).click();
  assert.deepEqual((await page.locator('.ap-rule-row .ap-pkg-title').allTextContents()).map(title => title.trim()), ['Codex 现有 AGENTS.md', 'DSH 私有规则'], '编辑、开关和写入重试不改变现有片段顺序，新片段追加到末尾');
  await dshRule.getByRole('button', { name: 'DSH 私有规则', exact: true }).click();
  for (const width of [1360, 585, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await checkRuleActions();
    const frame = page.locator('.ap-matrix-frame:has(.ap-rules-main)');
    await frame.screenshot({ path: `artifacts/packages-rules-actions-${width}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 1000 });
  await page.screenshot({ path: 'artifacts/packages-rules.png', fullPage: true });

  // 5. 窄屏 390：无横向溢出，表头隐藏、格子显示端名，菜单不出视口
  await page.setViewportSize({ width: 390, height: 844 });
  for (const name of [/Skills/, /MCP/, /Hooks/, /插件/, /规则/]) {
    await page.getByRole('tab', { name }).click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 2, `移动端出现横向溢出（${name}）：${overflow}px`);
  }
  await page.screenshot({ path: 'artifacts/packages-rules-mobile.png', fullPage: true });
  assert.equal(await page.getByText('写入状态', { exact: true }).count(), 0, '手机端也不显示写入状态行');
  await page.getByRole('tab', { name: /插件/ }).click();
  const pluginCellStyle = await page.locator('.ap-cell-static.is-ok').first().evaluate(el => ({
    dir: getComputedStyle(el).flexDirection,
    cellColor: getComputedStyle(el).color,
    labelColor: getComputedStyle(el.querySelector('.ap-cell-label')).color,
  }));
  assert.equal(pluginCellStyle.dir, 'row', '手机端插件已安装格应与开关格一致横向排列');
  assert.equal(pluginCellStyle.labelColor, pluginCellStyle.cellColor, '手机端插件已安装格端名应与 ✓ 同为绿色');
  await page.screenshot({ path: 'artifacts/packages-plugins-mobile.png', fullPage: true });
  await page.getByRole('tab', { name: /MCP/ }).click();
  // 4 端布局：表头隐藏、格子显示端名（超过 4 端走横向滚动布局，保留表头）
  await page.locator('.ap-paths-btn').click();
  await page.getByLabel('对比 Pi', { exact: true }).uncheck();
  await page.getByLabel('对比 OpenCode', { exact: true }).uncheck();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.ap-col-head').isVisible(), false);
  assert.ok(await page.locator('.ap-pkg-card .ap-cell-label').first().isVisible());
  const editBox = await page.getByRole('button', { name: '编辑 playwright' }).boundingBox();
  assert.ok(editBox.x >= 0 && editBox.x + editBox.width <= 390, `移动端行末按钮超出视口：${JSON.stringify(editBox)}`);
  await page.screenshot({ path: 'artifacts/packages-mobile.png', fullPage: true });
  await pickAll();
  // 手机端：端选择浮层只列端名、不超一屏；「将写入」默认收起、点开才展开；保存按钮不被遮挡
  await page.locator('.ap-paths-btn').click();
  assert.equal(await page.locator('.ap-pick-only span').first().isVisible(), false, '手机端浮层不铺完整路径');
  const pickList = await page.locator('.ap-paths-list').boundingBox();
  assert.ok(pickList.y >= 0 && pickList.y + pickList.height <= 844, `手机端端选择浮层应在一屏内：${JSON.stringify(pickList)}`);
  await page.screenshot({ path: 'artifacts/packages-mobile-picker.png' });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '添加 MCP' }).click();
  const fold = page.locator('.ap-preview-fold');
  // 新表单还没填命令，预览区是「填写命令后显示」的提示文字；用折叠区里的说明文字判断是否展开
  const foldBody = fold.locator(':scope > .ap-help');
  assert.equal(await foldBody.isVisible(), false, '手机端「将写入」默认收起');
  const sideH = async () => Math.round((await page.locator('.ap-form-side').boundingBox()).height);
  const collapsedH = await sideH();
  await page.screenshot({ path: 'artifacts/packages-mobile-form.png', fullPage: true });
  await fold.locator('summary').click();
  assert.equal(await foldBody.isVisible(), true, '点标题行后展开');
  assert.ok(await sideH() > collapsedH + 100, `展开后预览区应变高：${collapsedH} → ${await sideH()}`);
  await fold.locator('summary').click();
  assert.equal(await foldBody.isVisible(), false, '再点收起');
  assert.equal(await sideH(), collapsedH, '收起后回到一行');
  await page.locator('.ap-editor').getByRole('button', { name: '取消' }).click();
  // 320px 宽的手机：五个 Tab 仍完整可见（页面不溢出不够，滚动条会把放不下的 Tab 藏起来）
  await page.setViewportSize({ width: 320, height: 568 });
  for (const name of [/Skills/, /MCP/, /Hooks/, /插件/, /规则/]) {
    await page.getByRole('tab', { name }).click();
    const tabs = await page.locator('.ap-tablist').evaluate(el => ({ fits: el.scrollWidth <= el.clientWidth + 1, right: Math.round(el.lastElementChild.getBoundingClientRect().right), edge: Math.round(el.getBoundingClientRect().right) }));
    assert.ok(tabs.fits && tabs.right <= tabs.edge, `320px 下 Tab 栏应完整放得下：${name} ${JSON.stringify(tabs)}`);
  }
  // 最小屏幕（320×568）上端选择浮层仍在一屏内，每行够手指点
  await page.getByRole('tab', { name: /MCP/ }).click();
  await page.locator('.ap-paths-btn').click();
  const small = await page.locator('.ap-paths-list').evaluate(el => {
    const box = el.getBoundingClientRect();
    return { bottom: box.bottom, vh: innerHeight, rowH: [...el.querySelectorAll('li')].map(li => Math.round(li.getBoundingClientRect().height)) };
  });
  assert.ok(small.bottom <= small.vh && small.rowH.every(h => h >= 44), `最小屏幕上端选择浮层应在一屏内且每行 ≥ 44px：${JSON.stringify(small)}`);
  await page.screenshot({ path: 'artifacts/packages-mobile-320.png', fullPage: true });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });

  // 6. 面板宽度 585：状态列对齐、标题行不换行、工具栏一行、表头与分组标题同一行
  await page.setViewportSize({ width: 585, height: 1000 });
  for (const [name, file] of [[/Skills/, 'packages-panel'], [/MCP/, 'packages-mcp-panel'], [/插件/, 'packages-plugins-panel'], [/规则/, 'packages-rules-panel']]) {
    await page.getByRole('tab', { name }).click();
    const lefts = await page.locator('.ap-matrix > .ap-matrix-row > .ap-cells, .ap-matrix > .ap-matrix-group > .ap-cells').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().left)));
    assert.equal(new Set(lefts).size, 1, `${name} 状态列应对齐：${lefts}`);
    const heights = await page.locator('.ap-pkg-card .ap-pkg-title-row').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().height)));
    assert.ok(heights.every(h => h <= 28), `${name} 标题行不应换行：${heights}`);
    await page.screenshot({ path: `artifacts/${file}.png`, fullPage: true });
  }
  await page.getByRole('tab', { name: /Skills/ }).click();
  const searchBox = await page.locator('.ap-search').boundingBox();
  const refreshBox = await page.getByRole('button', { name: '刷新' }).boundingBox();
  assert.ok(Math.abs(searchBox.y + searchBox.height / 2 - (refreshBox.y + refreshBox.height / 2)) < 6, '面板宽度下工具栏不应换行');
  const groupTitle = await page.locator('.ap-matrix-group').first().locator('h3').boundingBox();
  const colHead = await page.locator('.ap-col-head').first().boundingBox();
  assert.ok(Math.abs(groupTitle.y + groupTitle.height / 2 - (colHead.y + colHead.height / 2)) < 4, '端名表头与分组标题同一行');

  await page.getByRole('tab', { name: /MCP/ }).click();
  await page.getByRole('button', { name: '添加 MCP' }).click();
  assert.equal(await page.locator('.ap-preview-fold > .ap-help').isVisible(), true, '面板宽度下「将写入」默认展开（桌面行为不变）');
  await page.screenshot({ path: 'artifacts/packages-mcp-form-panel.png', fullPage: true });
  await page.locator('.ap-editor').getByRole('button', { name: '取消' }).click();

  // 亮色主题：宿主变量换成亮色值后截图核对
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.body.setAttribute('style', 'margin:0;padding:24px;background:#ffffff;color:#202631;--dsw-alias-border-l2:#d9dfe7;--dsw-alias-label-secondary:#5c6573;--dsw-alias-label-primary:#202631;--dsw-alias-bg-layer-1:#ffffff;--dsw-alias-state-active-primary:#386bdd;--dsw-alias-state-error-primary:#b32f35;--dsw-alias-state-success-primary:#18704a'));
  await page.getByRole('tab', { name: /Skills/ }).click();
  await page.screenshot({ path: 'artifacts/packages-light.png', fullPage: true });

  await skillSearch.fill('shared-a');
  const sharedSkill = row('shared-a');
  await sharedSkill.locator('.ap-row-toggle').click();
  assert.ok(await sharedSkill.locator('.ap-row-detail section').count() >= 4);
  await page.locator('.ap-matrix-frame').screenshot({ path: 'artifacts/packages-skill-details-light.png' });
  await sharedSkill.locator('.ap-row-toggle').click();
  await skillSearch.fill('');

  // 7. 动态加入两种自定义端：名称、目录、表单、规则列与移动端布局。
  const customCodex = join(homeDir, 'work-codex');
  const customClaude = join(homeDir, 'work-claude');
  await makeSkill(join(customCodex, 'skills'), 'custom-only');
  await mkdir(customClaude, { recursive: true });
  customHarnesses = [
    { id: 'work-codex', label: '工作 Codex', kind: 'codex', command: 'work-codex', configDir: customCodex },
    { id: 'work-claude', label: '工作 Claude', kind: 'claude-code', command: 'work-claude', configDir: customClaude },
  ];
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.ap-paths-btn').click();
  await page.locator('button[title="只看 工作 Codex"]').click();
  await page.keyboard.press('Escape');
  await row('custom-only').waitFor();
  await page.reload();
  await row('custom-only').waitFor();
  assert.match(await page.locator('.ap-paths-btn').innerText(), /工作 Codex/, '刷新页面后保留自定义端选择');
  await page.getByRole('tab', { name: /MCP/ }).click();
  await page.getByRole('button', { name: '添加 MCP', exact: true }).click();
  await page.locator('.ap-target', { hasText: '工作 Codex' }).waitFor();
  await page.locator('.ap-editor').getByRole('button', { name: '取消' }).click();
  await page.getByRole('tab', { name: /Hooks/ }).click();
  await page.getByRole('button', { name: '添加 Hook', exact: true }).click();
  assert.equal(await page.getByRole('radio', { name: '工作 Codex', exact: true }).isChecked(), true);
  await page.locator('.ap-editor').getByRole('button', { name: '取消' }).click();
  await page.getByRole('tab', { name: /Skills/ }).click();
  await pickAll();
  for (const width of [1360, 585, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `自定义端 ${width}px 无横向溢出`);
    const scroller = page.locator('.ap-matrix-scroll');
    const checkColumns = async () => {
      await waitForMatrixSync(page);
      const headers = await page.locator('.ap-col-head .ap-cell').evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return r.x + r.width / 2; }));
      const cells = await row('custom-only').locator('.ap-cell').evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
      assert.equal(new Set(cells.map(c => c.y)).size, 1, '所有端状态始终同一行');
      assert.ok(cells.every((c, i) => Math.abs(c.x - headers[i]) < 1), '表头与状态一端一列严格对齐');
    };
    await checkColumns();
    if (width === 1360) {
      assert.equal(await scroller.evaluate(el => el.scrollWidth > el.clientWidth), false, '宽屏能放得下 6 端时不需要横向滚动');
    }
    if (width < 760) {
      assert.equal(await scroller.evaluate(el => getComputedStyle(el).overscrollBehaviorX), 'none', '禁止横向越界回弹带动固定列');
      assert.equal(await scroller.evaluate(el => el.scrollWidth > el.clientWidth), true, '空间不足时矩阵可横向滚动');
      await scroller.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      await checkColumns();
      const last = row('custom-only').locator('.ap-cell').last();
      assert.equal(await last.evaluate(el => { const r = el.getBoundingClientRect(); const s = el.closest('.ap-matrix-scroll').getBoundingClientRect(); return r.left >= s.left && r.right <= s.right; }), true, '滚动后可完整查看最后一个端');
      await scroller.evaluate(el => { el.scrollLeft = 0; });
      if (width === 585) {
        assert.equal(await page.locator('.ap-scroll-bar').count(), 0, '不显示矩阵上方的横移控制栏');
        const scrollbar = page.locator('.ap-matrix-scrollbar');
        const barOpacity = () => scrollbar.evaluate(el => getComputedStyle(el).opacity);
        await expect.poll(() => scrollbar.evaluate(el => {
          const style = getComputedStyle(el);
          return { opacity: style.opacity, pointerEvents: style.pointerEvents };
        }), { message: '静止时横向滚动条隐藏且不遮挡末行' }).toEqual({ opacity: '0', pointerEvents: 'none' });
        const idleHeight = (await scroller.boundingBox()).height;
        const headBox = await page.locator('.ap-col-head').boundingBox();
        await page.mouse.move(headBox.x + headBox.width / 2, headBox.y + headBox.height / 2);
        await page.mouse.wheel(0, 30);
        await page.waitForFunction(() => document.querySelector('.ap-matrix-scroll')?.scrollLeft > 0);
        await page.waitForFunction(() => document.querySelector('.ap-matrix-scroll')?.classList.contains('is-scrolling'));
        assert.equal(await barOpacity(), '1', '滚动时显示横向滚动条');
        assert.equal((await scroller.boundingBox()).height, idleHeight, '滚动条显示时卡片不变高');
        assert.equal(await scrollbar.evaluate(el => el.scrollLeft), await scroller.evaluate(el => el.scrollLeft), '内容滚动后同步原生滚动条');
        await scrollbar.evaluate(el => { el.scrollLeft = el.scrollWidth; });
        await page.waitForFunction(() => { const el = document.querySelector('.ap-matrix-scroll'); return Math.abs(el.scrollLeft - (el.scrollWidth - el.clientWidth)) < 1; });
        assert.equal(await scrollbar.evaluate(el => el.scrollLeft), await scroller.evaluate(el => el.scrollLeft), '操作滚动条能滚到内容末端');
        await page.screenshot({ path: 'artifacts/packages-custom-scroll-controls.png', fullPage: true });
        await page.waitForFunction(() => !document.querySelector('.ap-matrix-scroll')?.classList.contains('is-scrolling'));
        await expect.poll(barOpacity, { message: '停止滚动后滚动条重新隐藏' }).toBe('0');
        assert.equal((await scroller.boundingBox()).height, idleHeight, '滚动条隐藏时卡片不变高');
        await scroller.focus();
        await page.keyboard.press('ArrowLeft');
        await page.waitForFunction(() => { const el = document.querySelector('.ap-matrix-scroll'); return el.scrollLeft < el.scrollWidth - el.clientWidth; });
        const bottomGap = await scroller.evaluate(el => {
          const rowRect = el.querySelector('.ap-matrix-row:last-child').getBoundingClientRect();
          const boxRect = el.getBoundingClientRect();
          return Math.round(boxRect.bottom - rowRect.bottom);
        });
        assert.ok(bottomGap <= 2, `底部不为横向滚动条预留空白：gap=${bottomGap}`);
        await scroller.evaluate(el => { el.scrollLeft = 0; });
        await page.waitForFunction(() => document.querySelector('.ap-matrix-scroll')?.scrollLeft === 0);
      }
    }
    await page.screenshot({ path: `artifacts/packages-custom-${width}.png`, fullPage: true });
  }
  await page.getByRole('tab', { name: /规则/ }).click();
  await page.getByRole('group', { name: '预览的端' }).getByRole('button', { name: '工作 Codex', exact: true }).click();
  await page.screenshot({ path: 'artifacts/packages-custom-rules.png', fullPage: true });

  // 与 Claude Code 共用 CLAUDE.md 的端：并成一列、一个预览标签，纳管不改文件，开关整组生效。
  const separateHarnesses = customHarnesses;
  await page.setViewportSize({ width: 1360, height: 900 });
  const reloadRules = async () => {
    await page.getByRole('tab', { name: /Skills/ }).click();
    await Promise.all([
      page.waitForResponse(res => res.url().includes('/api/dsh-agent-packages')),
      page.getByRole('button', { name: '刷新', exact: true }).click(),
    ]);
    await page.getByRole('tab', { name: /规则/ }).click();
  };
  customHarnesses = [...separateHarnesses, { id: 'agentone', label: 'AgentOne', kind: 'claude-code', command: 'aione' }];
  const sharedFile = join(claudeDir, 'CLAUDE.md');
  const sharedBefore = '# Claude 规则\n';
  await writeFile(sharedFile, sharedBefore);
  await reloadRules();
  await page.locator('.ap-col-head .is-shared').waitFor();
  assert.equal(await page.locator('.ap-col-head .ap-cell').count(), 8, '9 端共 8 个文件，规则页 8 列');
  assert.equal(await page.locator('.ap-col-head .is-shared').getAttribute('title'), 'Claude Code、AgentOne');
  assert.equal(await page.locator('.ap-col-head .is-shared .ap-col-short').evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth)), true, '合并列的端名完整显示');
  await page.locator('.ap-unmanaged-row', { hasText: 'CLAUDE.md' }).getByRole('button', { name: '纳管' }).click();
  await page.getByRole('button', { name: '确认纳管' }).click();
  const sharedRule = page.locator('.ap-rule-row', { hasText: 'Claude Code、AgentOne 现有 CLAUDE.md' });
  await sharedRule.waitFor();
  assert.equal(await readFile(sharedFile, 'utf8'), sharedBefore, '纳管后文件内容不变');
  assert.equal(await page.locator('.ap-unmanaged-row', { hasText: 'CLAUDE.md' }).count(), 0);
  await page.getByRole('group', { name: '预览的端' }).getByRole('button', { name: 'Claude + AgentOne', exact: true }).click();
  await page.getByText('Claude Code、AgentOne 共用此文件').waitFor();
  const dshSwitch = page.locator('.ap-rule-row', { hasText: 'DSH 私有规则' }).getByRole('switch', { name: /^Claude Code、AgentOne：/ });
  await dshSwitch.click();
  await page.waitForFunction(() => [...document.querySelectorAll('.ap-rule-row')].find(el => el.textContent.includes('DSH 私有规则')).querySelector('[aria-label^="Claude Code、AgentOne："]').getAttribute('aria-checked') === 'true');
  assert.match(await readFile(sharedFile, 'utf8'), /DSH 原生私有规则/);
  for (const width of [1120, 585, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px 没有整页横向溢出`);
    await page.screenshot({ path: `artifacts/packages-rules-shared-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await dshSwitch.click();
  await page.getByRole('button', { name: '确认移除' }).click();
  await page.waitForFunction(() => !document.querySelector('.ap-confirm'));
  await page.waitForFunction(() => [...document.querySelectorAll('.ap-rule-row')].find(el => el.textContent.includes('DSH 私有规则')).querySelector('[aria-label^="Claude Code、AgentOne："]').getAttribute('aria-checked') === 'false');
  assert.equal(await readFile(sharedFile, 'utf8'), sharedBefore, '关闭后整组移除，不残留');
  customHarnesses = separateHarnesses;
  await reloadRules();
  await page.locator('.ap-col-head .is-shared').waitFor({ state: 'detached' });

  // 手机端首、中、尾位置：左右固定列贴住边框，只移动中间端列。
  const checkMobilePinnedColumns = async (target, engine) => {
    for (const width of [390, 320]) {
      await target.setViewportSize({ width, height: 1000 });
      for (const name of [/Skills/, /MCP/, /插件/, /规则/]) {
        await target.getByRole('tab', { name }).click();
        const scrolling = target.locator('.ap-matrix-scroll');
        assert.equal(await scrolling.evaluate(el => getComputedStyle(el).overscrollBehaviorX), 'none', '禁止横向越界回弹带动固定列');
        assert.equal(await target.locator('.ap-matrix-scrollbar').evaluate(el => getComputedStyle(el).overscrollBehaviorX), 'none', '覆盖滚动条也不产生横向回弹');
        let start;
        for (const fraction of [0, 0.5, 1]) {
          await scrolling.evaluate((el, fraction) => { el.scrollLeft = (el.scrollWidth - el.clientWidth) * fraction; }, fraction);
          await target.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const positions = await scrolling.evaluate(el => {
            const frame = el.getBoundingClientRect();
            const row = el.querySelector('.ap-pkg-card');
            const head = el.closest('.ap-matrix-frame').querySelector('.ap-matrix-group');
            const fixed = [head.querySelector('.ap-group-title'), head.querySelector('.ap-group-end'), row.querySelector('.ap-row-main'), row.querySelector('.ap-pkg-actions')].filter(Boolean).map(col => {
              const r = col.getBoundingClientRect();
              return { left: r.left, right: r.right, end: col.matches('.ap-group-end, .ap-pkg-actions') };
            });
            return { left: frame.left + el.clientLeft, right: frame.left + el.clientLeft + el.clientWidth, fixed, cellX: row.querySelector('.ap-cell').getBoundingClientRect().left, offset: el.scrollLeft, max: el.scrollWidth - el.clientWidth };
          });
          if (!start) start = positions;
          assert.ok(Math.abs(positions.offset - positions.max * fraction) <= 1, `${engine} ${width}px ${name} 滚动位置没有被同步回旧值`);
          for (const col of positions.fixed) {
            assert.ok(Math.abs(col.end ? col.right - positions.right : col.left - positions.left) <= 1, `${engine} ${width}px ${name} 左右列始终贴住矩阵边缘`);
          }
          assert.ok(Math.abs(positions.cellX - start.cellX + positions.offset) <= 1, '只有中间端列随横滑移动');
          if (width === 390 && name.source === '规则' && fraction === 1) {
            await target.mouse.move(0, 0);
            await target.locator('.ap-matrix-frame').screenshot({ path: `artifacts/packages-pinned-${engine}-390.png` });
          }
        }
        assert.equal(await target.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, '手机端没有整页横向溢出');
      }
    }
  };

  // 六端（用户截图场景 + Pi）和十端：首尾滚动、固定操作区与所有视图的列对齐。
  const configuredCustom = [...customHarnesses];
  for (const total of [6, 10]) {
    customHarnesses = Array.from({ length: total - 6 }, (_, i) => ({ ...configuredCustom[0], configDir: join(homeDir, `extra-${i}`), id: `extra-${i}`, label: i === 0 ? 'Reclaude' : `测试端 ${i + 1}` }));
    await page.getByRole('tab', { name: /Skills/ }).click();
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.locator('.ap-paths-btn').click();
    await page.waitForFunction(expected => document.querySelectorAll('.ap-pick-list .ap-pick-only').length === expected, total);
    await page.getByLabel('全部', { exact: true }).check();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 585, height: 900 });
    for (const tabName of [/Skills/, /MCP/, /插件/, /规则/]) {
      await page.getByRole('tab', { name: tabName }).click();
      const scrolling = page.locator('.ap-matrix-scroll');
      const card = page.locator('.ap-matrix-row:has(> .ap-cells)').first();
      const verify = async () => {
        await waitForMatrixSync(page);
        const positions = await card.locator(':scope > .ap-cells > .ap-cell').evaluateAll(els => els.map(el => { const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}; }));
        const headers = await page.locator('.ap-col-head .ap-cell').evaluateAll(els=>els.map(el=>{const r=el.getBoundingClientRect();return r.x+r.width/2;}));
        assert.equal(positions.length, total);
        assert.equal(new Set(positions.map(p=>p.y)).size, 1);
        assert.ok(positions.every((p,i)=>Math.abs(p.x-headers[i])<1), `${total} 端 ${tabName} 首尾滚动均对齐`);
        if (tabName.source === '规则') {
          assert.equal(await page.getByText('写入状态', { exact: true }).count(), 0, '多端横滑前后都不显示写入状态行');
        }
      };
      await verify();
      const bottomGap = () => scrolling.evaluate(el => el.getBoundingClientRect().bottom - el.firstElementChild.getBoundingClientRect().bottom);
      assert.ok(await bottomGap() <= 2, `${tabName} 底部不留滚动条占位`);
      if (tabName.source === '插件') {
        const borders = await page.locator('.ap-group-end').evaluateAll(els => els.map(el => getComputedStyle(el).borderLeftWidth));
        assert.ok(borders.every(width => width === '0px'), '插件页无操作列时不显示右侧竖线');
      }
      if (tabName.source === 'MCP') {
        const coverage = await card.evaluate(el => {
          const area = el.querySelector('.ap-pkg-actions');
          const row = el.getBoundingClientRect();
          const box = area.getBoundingClientRect();
          const fixed = document.elementFromPoint(box.right - 2, row.top + 2)?.closest('.ap-pkg-actions');
          return { fillsHeight: box.top <= row.top + 2 && box.bottom >= row.bottom - 1, covered: fixed === area };
        });
        assert.equal(coverage.fillsHeight, true, '固定操作栏覆盖整行高度，不只覆盖图标');
        assert.equal(coverage.covered, true, '操作栏空白位置不能露出或点击后面的状态格');
        assert.equal(await page.locator('.ap-matrix-group').first().locator('.ap-group-end').count(), 1, '表头也有完整的固定操作区');
        await card.hover();
        const colors = await card.evaluate(el => [el, el.querySelector('.ap-row-main'), el.querySelector('.ap-pkg-actions')].map(n => getComputedStyle(n).backgroundColor));
        assert.equal(new Set(colors).size, 1, '悬停时整行和左右固定区底色相同');
      }
      if (tabName.source === '规则') {
        await scrolling.evaluate(el => { el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2; });
        await verify();
        await scrolling.evaluate(el => { el.scrollLeft = 0; });
      }
      const name = await card.locator('.ap-row-main').boundingBox();
      if (total === 10 && tabName.source === 'Skills') {
        await scrolling.evaluate(el => { el.scrollLeft = el.clientWidth / 2; });
        await page.waitForFunction(() => document.querySelector('.ap-matrix-scroll')?.scrollLeft > 0);
        await page.mouse.move(0, 0);
        await page.screenshot({ path: 'artifacts/packages-ten-skills-controls.png', fullPage: true });
      }
      await scrolling.evaluate(el=>{el.scrollLeft=el.scrollWidth;});
      await verify();
      const scrolledName = await card.locator('.ap-row-main').boundingBox();
      assert.ok(Math.abs(name.x-scrolledName.x)<16, '横向滚动时名称保持可见');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      if (total === 5 && ['Skills', 'MCP', '规则'].includes(tabName.source)) {
        await page.mouse.move(0, 0);
        await page.screenshot({path: `artifacts/packages-five-${tabName.source.toLowerCase()}-scrolled.png`});
      }
      await scrolling.evaluate(el=>{el.scrollLeft=0;});
      assert.ok(await bottomGap() <= 2, `${tabName} 横向滚动后仍无底部占位`);
      if (total === 6 && ['插件', '规则'].includes(tabName.source)) {
        await page.mouse.move(0, 0);
        await page.waitForFunction(() => !document.querySelector('.ap-matrix-scroll')?.classList.contains('is-scrolling'));
        await page.screenshot({ path: `artifacts/packages-overlay-${tabName.source === '插件' ? 'plugins' : 'rules'}.png`, fullPage: true });
      }
      if (total === 5 && ['Skills', 'MCP', '规则'].includes(tabName.source)) {
        await page.mouse.move(0, 0);
        await page.screenshot({path: `artifacts/packages-five-${tabName.source.toLowerCase()}.png`});
        if (tabName.source === 'MCP') {
          await card.hover();
          await page.screenshot({path: 'artifacts/packages-five-mcp-hover.png'});
        }
      }
    }
  }

  // 长插件列表复现用户截图；使用临时安装记录，不动本机配置。
  const installedFile = join(claudeDir, 'plugins', 'installed_plugins.json');
  const installed = JSON.parse(await readFile(installedFile, 'utf8'));
  for (let i = 1; i <= 16; i++) installed.plugins[`scroll-check-${String(i).padStart(2, '0')}@test-market`] = [{ scope: 'user', version: '1.0.0' }];
  await writeFile(installedFile, JSON.stringify(installed));

  const checkStickyHeaders = async (target, engine) => {
    await target.getByRole('tab', { name: /插件/ }).click();
    await target.getByRole('button', { name: '刷新', exact: true }).click();
    await target.getByRole('button', { name: 'scroll-check-16', exact: true }).waitFor();
    const readPosition = () => target.locator('.ap-matrix-scroll').evaluate(el => {
      const frame = el.closest('.ap-matrix-frame');
      const head = frame.querySelector('.ap-matrix-group');
      const rect = head.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const host = document.getElementById('sticky-scroll-host');
      const top = host ? host.getBoundingClientRect().top + host.clientTop : 0;
      const cells = node => [...node.querySelectorAll(':scope > .ap-cells > .ap-cell')].map(cell => cell.getBoundingClientRect().x);
      const hit = document.elementFromPoint(box.left + el.clientWidth / 2, rect.top + rect.height / 2);
      return { top, y: rect.top, bottom: rect.bottom, matrixBottom: frame.getBoundingClientRect().bottom, columnsMatch: cells(head).every((x, i) => Math.abs(x - cells(el.querySelector('.ap-matrix-row:has(> .ap-cells)'))[i]) < 1), covers: head.contains(hit) };
    });
    const settle = () => target.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    for (const total of [5, 6, 10]) {
      await target.locator('.ap-paths-btn').click();
      await target.getByLabel('全部', { exact: true }).check();
      const choices = target.getByRole('checkbox', { name: /^对比 / });
      for (let i = 9; i >= total; i--) await choices.nth(i).uncheck();
      await target.keyboard.press('Escape');
      for (const width of [1360, 585, 390, 320]) {
        await target.setViewportSize({ width, height: 800 });
        const tabs = total === 6 && width === 390 ? [/插件/, /Skills/, /MCP/, /规则/] : [/插件/];
        for (const tab of tabs) {
          await target.getByRole('tab', { name: tab }).click();
          for (const nested of [false, true]) {
            const immediate = await target.evaluate(nested => {
              window.scrollTo(0, 0);
              document.body.style.paddingBottom = '110vh';
              if (nested) {
                const host = document.createElement('div');
                host.id = 'sticky-scroll-host';
                host.style.cssText = 'height:560px;overflow:auto;margin-top:48px;border:1px solid #555';
                const app = document.getElementById('app');
                app.before(host);
                host.append(app);
                app.style.paddingBottom = '110vh';
              }
              const frame = document.querySelector('.ap-matrix-frame');
              const head = frame.querySelector('.ap-matrix-group');
              const distance = Math.min(100, (frame.clientHeight - head.offsetHeight) / 2);
              const host = document.getElementById('sticky-scroll-host');
              if (host) host.scrollTop = frame.getBoundingClientRect().top - host.getBoundingClientRect().top - host.clientTop + 1 + distance;
              else window.scrollTo(0, frame.getBoundingClientRect().top + 1 + distance);
              return { y: head.getBoundingClientRect().top, top: host ? host.getBoundingClientRect().top + host.clientTop : 0 };
            }, nested);
            assert.ok(Math.abs(immediate.y - immediate.top) <= 1, `${engine} 滚动当下即贴顶，不能等待 JavaScript 补位：${JSON.stringify(immediate)}`);
            const moving = await target.evaluate(() => {
              const host = document.getElementById('sticky-scroll-host');
              const head = document.querySelector('.ap-matrix-frame .ap-matrix-group');
              const positions = [];
              for (const delta of [8, 12, -5, -15, 20, -20]) {
                if (host) host.scrollTop += delta;
                else window.scrollBy(0, delta);
                positions.push(Math.abs(head.getBoundingClientRect().top - (host ? host.getBoundingClientRect().top + host.clientTop : 0)));
              }
              return positions;
            });
            assert.ok(moving.every(offset => offset <= 1), '主线程连续滚动时保持原生吸顶，无需等待 scroll 事件或动画帧');
            await settle();
            const position = await readPosition();
            assert.ok(Math.abs(position.y - position.top) <= 1, `${engine} ${total} 端 ${width}px ${nested ? '弹窗' : '整页'}表头吸顶：${JSON.stringify(position)}`);
            for (const fraction of [0, 0.5, 1]) {
              await target.locator('.ap-matrix-scroll').evaluate((el, fraction) => { el.scrollLeft = (el.scrollWidth - el.clientWidth) * fraction; }, fraction);
              await settle();
              const pinned = await readPosition();
              assert.ok(Math.abs(pinned.y - pinned.top) <= 1 && pinned.columnsMatch && pinned.covers, '吸顶后横滑仍对齐，表头盖住数据行且没有副本');
            }
            await target.locator('.ap-matrix-head-scroll').evaluate(el => { el.scrollLeft = 0; });
            await waitForMatrixSync(target);
            await settle();
            const aligned = await readPosition();
            assert.ok(aligned.columnsMatch && aligned.covers, '表头横滑可反向带动表体，仍保持固定列与对齐');
            assert.equal(await target.locator('.ap-matrix-sticky-head').count(), 1, '只渲染一个原生吸顶表头');
            if (total === 6 && width === 390 && nested && tab.source === '插件') await target.screenshot({ path: `artifacts/packages-sticky-modal-${engine}-390.png` });
            if (total === 6 && width === 1360 && !nested && engine === 'chromium') await target.screenshot({ path: 'artifacts/packages-sticky-plugins-desktop.png' });
            await target.evaluate(() => {
              const frame = document.querySelector('.ap-matrix-frame');
              const head = frame.querySelector('.ap-matrix-group');
              const host = document.getElementById('sticky-scroll-host');
              const distance = frame.clientHeight - head.offsetHeight + 20;
              if (host) host.scrollTop += frame.getBoundingClientRect().top - host.getBoundingClientRect().top - host.clientTop + 1 + distance;
              else window.scrollBy(0, frame.getBoundingClientRect().top + 1 + distance);
            });
            await settle();
            const end = await readPosition();
            assert.ok(end.y < end.top - 5 && end.bottom <= end.matrixBottom + 1, '列表底部推走表头，不遮住后续内容');
            await target.evaluate(() => {
              const host = document.getElementById('sticky-scroll-host');
              const app = document.getElementById('app');
              if (host) { host.before(app); host.remove(); app.style.removeProperty('padding-bottom'); }
              document.body.style.paddingBottom = '24px';
              window.scrollTo(0, 0);
            });
            await settle();
          }
        }
      }
    }
  };

  await checkMobilePinnedColumns(page, 'chromium');
  await checkStickyHeaders(page, 'chromium');
  const mobileBrowser = await webkit.launch({ headless: true });
  try {
    const mobilePage = await mobileBrowser.newPage({ viewport: { width: 390, height: 1000 }, isMobile: true, hasTouch: true, locale: 'zh-CN', colorScheme: 'dark' });
    mobilePage.on('pageerror', err => pageErrors.push(`WebKit: ${err.message}`));
    await mobilePage.goto(url);
    await mobilePage.locator('.ap-paths-btn').click();
    await mobilePage.getByLabel('全部', { exact: true }).check();
    await mobilePage.keyboard.press('Escape');
    await mobilePage.getByRole('tab', { name: /插件/ }).click();
    await mobilePage.getByRole('button', { name: 'tidy', exact: true }).click();
    await checkPluginOverflow(mobilePage);
    await mobilePage.locator('.ap-plugin-details').screenshot({ path: 'artifacts/packages-plugin-details-webkit.png' });
    await mobilePage.getByRole('button', { name: 'tidy', exact: true }).click();
    await checkMobilePinnedColumns(mobilePage, 'webkit');
    await checkStickyHeaders(mobilePage, 'webkit');
  } finally {
    await mobileBrowser.close();
  }

  // provider 目录驱动的 OpenCode：动态名称、四类资源、MCP 编辑和端移除后的选择回退。
  customHarnesses = [];
  const openCodeDir = join(homeDir, '.config', 'opencode');
  await makeSkill(join(openCodeDir, 'skills'), 'opencode-only');
  await mkdir(join(openCodeDir, 'plugins'), { recursive: true });
  await writeFile(join(openCodeDir, 'plugins', 'local-review.ts'), 'throw new Error("不得执行");');
  await writeFile(join(openCodeDir, 'opencode.jsonc'), '{\n  // 保留我的配置\n  "plugin": [' + JSON.stringify(hindsightDir) + '],\n  "plugins": ["@team/review"],\n  "model": "keep",\n  "mcp": { "servers": { "oc-tools": { "type": "local", "command": ["node", "server.js"], "environment": { "TOKEN": "{env:TOKEN}" }, "disabled": true } } }\n}\n');
  harnessCatalog = ['dsh', 'codex', 'claude-code', 'antigravity', 'pi', 'opencode'].map(id => ({ id, kind: id, label: id === 'opencode' ? 'OpenCode 工作端' : ({ dsh: 'DSH 原生', codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity', pi: 'Pi' })[id] }));
  await page.getByRole('tab', { name: /Skills/ }).click();
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await pickOnly('OpenCode 工作端');
  await row('opencode-only').waitFor();
  await page.setViewportSize({ width: 585, height: 900 });
  await page.screenshot({ path: 'artifacts/packages-opencode-skills.png', fullPage: true });
  await page.getByRole('tab', { name: /MCP/ }).click();
  await row('oc-tools').waitFor();
  await page.getByRole('button', { name: '编辑 oc-tools' }).click();
  assert.match(await page.locator('#ap-mcp-code-opencode').inputValue(), /"type": "local"/);
  assert.equal(await page.locator('#ap-mcp-command').inputValue(), 'node');
  await page.locator('#ap-mcp-args').fill('next.js');
  await page.screenshot({ path: 'artifacts/packages-opencode-mcp.png', fullPage: true });
  await page.getByRole('button', { name: '保存到 OpenCode 工作端', exact: true }).click();
  await notice(/已把「oc-tools」写入 OpenCode 工作端/);
  assert.match(await readFile(join(openCodeDir, 'opencode.jsonc'), 'utf8'), /保留我的配置/);
  assert.match(await readFile(join(openCodeDir, 'opencode.jsonc'), 'utf8'), /next.js/);
  await page.getByRole('button', { name: '从 OpenCode 工作端 移除 oc-tools', exact: true }).click();
  await row('oc-tools').locator('.ap-confirm').getByRole('button', { name: '确认移除' }).click();
  await row('oc-tools').waitFor({ state: 'detached' });
  await page.getByRole('tab', { name: /插件/ }).click();
  await row('local-review').waitFor();
  await page.locator('.ap-plugin-errors').getByText(/插件「@team\/review」未找到本地安装文件/).waitFor();
  await page.locator('.ap').screenshot({ path: 'artifacts/packages-opencode-missing.png' });
  const scopedDir = join(homeDir, '.cache/opencode/npm/@team/review@latest/100/node_modules/@team/review');
  await mkdir(scopedDir, { recursive: true });
  await writeFile(join(scopedDir, 'package.json'), JSON.stringify({ name: '@team/review', version: '2.0.0' }));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await row('@team/review').locator('.ap-row-toggle').click();
  assert.equal(await page.locator('.ap-plugin-errors').count(), 0);
  assert.match(await row('@team/review').locator('.ap-plugin-detail').innerText(), /2\.0\.0/);
  const localAgents = row('@vectorize-io/hindsight-coding-agents');
  await localAgents.locator('.ap-row-toggle').click();
  assert.match(await localAgents.locator('.ap-plugin-detail').innerText(), /0\.9\.1/);
  await page.locator('.ap').screenshot({ path: 'artifacts/packages-opencode-scoped.png' });
  await row('local-review').getByRole('button', { name: 'local-review', exact: true }).click();
  assert.match(await row('local-review').innerText(), /本地扩展/);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.screenshot({ path: 'artifacts/packages-opencode-plugins-mobile.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.getByRole('tab', { name: /Hooks/ }).click();
  assert.match(await page.locator('.ap').innerText(), /没有 hooks 机制/);
  await page.getByRole('tab', { name: /规则/ }).click();
  await page.getByRole('group', { name: '预览的端' }).getByRole('button', { name: 'OpenCode 工作端', exact: true }).click();
  assert.match(await page.locator('.ap-instr-path').innerText(), /opencode\/AGENTS.md/);
  await page.screenshot({ path: 'artifacts/packages-opencode-rules-mobile.png', fullPage: true });
  await page.getByRole('tab', { name: /Skills/ }).click();
  await pickOnly('Claude Code');
  harnessCatalog = [{ id: 'opencode', kind: 'opencode', label: 'OpenCode 工作端' }];
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await row('opencode-only').waitFor();
  assert.equal(await page.locator('.ap-paths-btn').innerText(), '全部端', '被移除的默认选择回退到目录里的唯一端');
  await page.getByRole('tab', { name: /规则/ }).click();
  assert.equal(await page.getByRole('group', { name: '预览的端' }).getByRole('button').count(), 1);
  await page.getByRole('tab', { name: /Skills/ }).click();
  harnessCatalog = [...harnessCatalog, { id: 'future', kind: 'future', label: '未来端' }];
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.getByRole('alert').getByText(/未来端.*尚未适配/).waitFor();

  assert.deepEqual(pageErrors, [], `页面报错：${pageErrors.join('; ')}`);
  assert.deepEqual(failedRequests, [], `请求失败：${failedRequests.join('; ')}`);
  console.log('UI 验收全部通过，截图已保存至 artifacts/');
} finally {
  await browser?.close();
  server?.close();
  await rm(base, { recursive: true, force: true });
}
