import { HARNESS_IDS as BUILTIN_IDS, HARNESS_META as BUILTIN_META } from './shared.mjs';

// 页面所有视图共用同一份服务端快照，接口返回后、触发渲染前更新。
export let HARNESS_IDS = [...BUILTIN_IDS];
export let HARNESS_META = { ...BUILTIN_META };
export let HARNESS_SHORT = { codex: 'Codex', 'claude-code': 'Claude', antigravity: 'Agy', dsh: 'DSH', pi: 'Pi', opencode: 'OpenCode' };
export function updateHarnesses(harnesses) {
  if (!Array.isArray(harnesses)) return;
  HARNESS_IDS = harnesses.map(h => h.id);
  HARNESS_META = Object.fromEntries(harnesses.map(h => [h.id, h]));
  HARNESS_SHORT = Object.fromEntries(harnesses.map(h => [h.id, ({ codex: 'Codex', 'claude-code': 'Claude', antigravity: 'Agy', dsh: 'DSH' })[h.id] ?? h.label]));
}
export const harnessKind = id => HARNESS_META[id]?.kind ?? id;
