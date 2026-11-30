import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readCodexMcpServers,
  readJsonMcpServers,
  removeCodexMcpServer,
  removeJsonMcpServer,
  renderMcpConfigForHarness,
  serializeCodexMcpSection,
  upsertCodexMcpServer,
  upsertJsonMcpServer,
} from '../src/config-editors.mjs';

test('JSON MCP 局部合并保留宿主其他字段并支持 dryRun 和安全移除', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-json-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const claudeFile = join(dir, '.claude.json');
  await writeFile(claudeFile, JSON.stringify({
    skillUsage: { tdd: 5 },
    mcpServers: {
      existing: { type: 'stdio', command: 'node', args: ['keep.js'] },
    },
  }, null, 2));

  const preview = await upsertJsonMcpServer(claudeFile, 'playwright', {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@0.0.28'],
  }, { dryRun: true });
  assert.equal(preview.action, 'add');
  assert.equal(preview.changed, true);
  assert.equal((await readJsonMcpServers(claudeFile)).playwright, undefined);

  const added = await upsertJsonMcpServer(claudeFile, 'playwright', {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@0.0.28'],
  });
  assert.equal(added.action, 'add');

  const rawAfterAdd = JSON.parse(await readFile(claudeFile, 'utf8'));
  assert.deepEqual(rawAfterAdd.skillUsage, { tdd: 5 });
  assert.deepEqual(rawAfterAdd.mcpServers.existing, { type: 'stdio', command: 'node', args: ['keep.js'] });
  assert.deepEqual(rawAfterAdd.mcpServers.playwright.args, ['-y', '@playwright/mcp@0.0.28']);

  const removed = await removeJsonMcpServer(claudeFile, 'playwright');
  assert.equal(removed.action, 'remove');
  const rawAfterRemove = JSON.parse(await readFile(claudeFile, 'utf8'));
  assert.equal(rawAfterRemove.mcpServers.playwright, undefined);
  assert.ok(rawAfterRemove.mcpServers.existing);
  assert.deepEqual(rawAfterRemove.skillUsage, { tdd: 5 });
});

test('损坏的 JSON 文件拒绝写入且不破坏原内容', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-json-bad-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const badFile = join(dir, 'mcp_config.json');
  await writeFile(badFile, '{ invalid json');
  await assert.rejects(
    () => upsertJsonMcpServer(badFile, 'foo', { command: 'node', args: [] }),
    /解析 JSON 配置失败/
  );
  assert.equal(await readFile(badFile, 'utf8'), '{ invalid json');
});

test('Codex TOML 局部编辑保留注释、其他 MCP 和 projects 区块', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-toml-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tomlFile = join(dir, 'config.toml');
  const original = [
    '# 顶层注释必须保留',
    'model = "gpt-5"',
    '',
    '[mcp_servers.codegraph]',
    'command = "codegraph"',
    'args = ["serve"]',
    '',
    '[projects."/Users/demo/repo"]',
    'trust_level = "trusted"',
    '',
  ].join('\n');
  await writeFile(tomlFile, original);

  const dry = await upsertCodexMcpServer(tomlFile, 'playwright', {
    command: 'npx',
    args: ['-y', '@playwright/mcp@0.0.28'],
    env_vars: ['HTTPS_PROXY'],
  }, { dryRun: true });
  assert.equal(dry.action, 'add');
  assert.equal(await readFile(tomlFile, 'utf8'), original);

  await upsertCodexMcpServer(tomlFile, 'playwright', {
    command: 'npx',
    args: ['-y', '@playwright/mcp@0.0.28'],
    env_vars: ['HTTPS_PROXY'],
    env: { NODE_ENV: 'production' },
  });

  const afterAdd = await readFile(tomlFile, 'utf8');
  assert.match(afterAdd, /# 顶层注释必须保留/);
  assert.match(afterAdd, /\[mcp_servers\.codegraph\]/);
  assert.match(afterAdd, /\[projects\."\/Users\/demo\/repo"\]/);
  assert.match(afterAdd, /\[mcp_servers\.playwright\.env\]/);

  const parsed = await readCodexMcpServers(tomlFile);
  assert.equal(parsed.codegraph.command, 'codegraph');
  assert.deepEqual(parsed.playwright.args, ['-y', '@playwright/mcp@0.0.28']);
  assert.equal(parsed.playwright.env.NODE_ENV, 'production');

  // 更新原位替换且不残留子表
  const updated = await upsertCodexMcpServer(tomlFile, 'playwright', {
    command: 'npx',
    args: ['-y', '@playwright/mcp@0.0.29'],
  });
  assert.equal(updated.action, 'update');
  const afterUpdate = await readFile(tomlFile, 'utf8');
  assert.doesNotMatch(afterUpdate, /\[mcp_servers\.playwright\.env\]/);
  assert.match(afterUpdate, /@playwright\/mcp@0\.0\.29/);
  assert.match(afterUpdate, /\[projects\."\/Users\/demo\/repo"\]/);

  // 移除仅删目标区块
  const removed = await removeCodexMcpServer(tomlFile, 'playwright');
  assert.equal(removed.action, 'remove');
  const afterRemove = await readFile(tomlFile, 'utf8');
  assert.doesNotMatch(afterRemove, /mcp_servers\.playwright/);
  assert.match(afterRemove, /# 顶层注释必须保留/);
  assert.match(afterRemove, /\[mcp_servers\.codegraph\]/);
  assert.match(afterRemove, /\[projects\."\/Users\/demo\/repo"\]/);
});

test('renderMcpConfigForHarness 按不同 Harness 渲染并提示 Antigravity SSE 限制', () => {
  const stdioSpec = {
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@{{version}}'],
    envRefs: ['API_TOKEN', 'FIRECRAWL_API_KEY'],
    env: { FIRECRAWL_API_KEY: 'fc-secret', APP_VER: '{{version}}' },
  };
  const codex = renderMcpConfigForHarness('codex', stdioSpec, { version: '1.2.3' });
  assert.deepEqual(codex.config, {
    command: 'npx',
    args: ['-y', '@playwright/mcp@1.2.3'],
    env_vars: ['API_TOKEN'],
    env: { FIRECRAWL_API_KEY: 'fc-secret', APP_VER: '1.2.3' },
  });

  const claude = renderMcpConfigForHarness('claude-code', stdioSpec, { version: '1.2.3' });
  assert.deepEqual(claude.config, {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@1.2.3'],
    env: { API_TOKEN: '${API_TOKEN}', FIRECRAWL_API_KEY: 'fc-secret', APP_VER: '1.2.3' },
  });

  const agy = renderMcpConfigForHarness('antigravity', stdioSpec, { version: '1.2.3' });
  assert.deepEqual(agy.config, {
    command: 'npx',
    args: ['-y', '@playwright/mcp@1.2.3'],
    env: { API_TOKEN: '${API_TOKEN}', FIRECRAWL_API_KEY: 'fc-secret', APP_VER: '1.2.3' },
  });

  const agySse = renderMcpConfigForHarness('antigravity', {
    transport: 'http',
    url: 'https://example.com/sse',
  });
  assert.equal(agySse.warnings.length, 1);
  assert.match(agySse.warnings[0], /Streamable HTTP/);
});

test('Codex TOML 支持内联表、点分键、多行单引号数组、引号内 # 与注释表头并支持无损往返', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-toml-inline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tomlFile = join(dir, 'config.toml');
  await writeFile(tomlFile, [
    '[mcp_servers.api-to-mcp] # [note]',
    'url = "http://127.0.0.1:8088/mcp"',
    'http_headers = { Authorization = "Bearer a # b", "X-Api.Key" = \'sk-lit\\1\', } # 行尾注释',
    'env_http_headers = { Authorization = "MY_TOKEN" }',
    'empty_tbl = {}',
    'http_headers.X-Extra = "yes"',
    '',
    '[mcp_servers.multiline]',
    'command = "node"',
    'args = [',
    "  'serve', # 首项注释",
    "  '--port=3000',",
    ']',
    'env = { MODE = "fast", RETRIES = 1_000 }',
    '',
  ].join('\n'));

  const parsed = await readCodexMcpServers(tomlFile);
  assert.equal(parsed['api-to-mcp'].url, 'http://127.0.0.1:8088/mcp');
  assert.deepEqual(parsed['api-to-mcp'].http_headers, {
    Authorization: 'Bearer a # b',
    'X-Api.Key': 'sk-lit\\1',
    'X-Extra': 'yes',
  });
  assert.deepEqual(parsed['api-to-mcp'].env_http_headers, { Authorization: 'MY_TOKEN' });
  assert.deepEqual(parsed['api-to-mcp'].empty_tbl, {});
  assert.deepEqual(parsed.multiline.args, ['serve', '--port=3000']);
  assert.deepEqual(parsed.multiline.env, { MODE: 'fast', RETRIES: 1000 });

  const serialized = serializeCodexMcpSection('nested-demo', {
    url: 'http://127.0.0.1:8088/mcp',
    http_headers: { Authorization: 'Bearer token', 'X-Api.Key': 'val' },
    empty_obj: {},
    extra_group: { nested: { flag: true } },
  });
  assert.match(serialized, /\[mcp_servers\.nested-demo\.http_headers\]/);
  assert.match(serialized, /"X-Api\.Key" = "val"/);
  assert.doesNotMatch(serialized, /empty_obj/);
  assert.match(serialized, /nested = \{ flag = true \}/);

  await upsertCodexMcpServer(tomlFile, 'api-to-mcp', {
    url: 'http://127.0.0.1:9090/mcp',
    http_headers: parsed['api-to-mcp'].http_headers,
    env_http_headers: parsed['api-to-mcp'].env_http_headers,
  });
  const afterRoundTrip = await readCodexMcpServers(tomlFile);
  assert.equal(afterRoundTrip['api-to-mcp'].url, 'http://127.0.0.1:9090/mcp');
  assert.deepEqual(afterRoundTrip['api-to-mcp'].http_headers, {
    Authorization: 'Bearer a # b',
    'X-Api.Key': 'sk-lit\\1',
    'X-Extra': 'yes',
  });
  assert.deepEqual(afterRoundTrip['api-to-mcp'].env_http_headers, { Authorization: 'MY_TOKEN' });
});
