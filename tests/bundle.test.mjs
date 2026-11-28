import { test } from 'node:test';
import assert from 'node:assert/strict';

// DSH 以纯 ESM 方式加载 lib/index.js；打包进来的 CJS 依赖不能因缺少 require 而在导入时抛错
test('服务端产物可在纯 ESM 环境导入', async () => {
  const mod = await import('../lib/index.js');
  assert.equal(typeof mod.apply, 'function');
});
