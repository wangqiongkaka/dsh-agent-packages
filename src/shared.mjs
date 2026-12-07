export const ENDPOINT = '/api/dsh-agent-packages';
export const HEADER_KEY = 'x-agent-pkg-key';
export const PLUGIN_ID = 'dsh-agent-packages';

export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const HARNESS_IDS = ['codex', 'claude-code', 'antigravity', 'dsh', 'pi', 'opencode'];
export const HARNESS_META = {
  codex: {
    id: 'codex',
    label: 'Codex',
    supportsSkills: true,
    supportsMcp: true,
    mcpFormat: 'toml',
    instructionsFileName: 'AGENTS.md',
  },
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    supportsSkills: true,
    supportsMcp: true,
    mcpFormat: 'json-claude',
    instructionsFileName: 'CLAUDE.md',
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    supportsSkills: true,
    supportsMcp: true,
    mcpFormat: 'json-antigravity',
    instructionsFileName: 'AGENTS.md',
  },
  dsh: {
    id: 'dsh',
    label: 'DSH 原生',
    supportsSkills: true,
    supportsMcp: true,
    mcpFormat: 'yaml-dsh',
    instructionsFileName: 'AGENTS.md',
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    supportsSkills: true,
    supportsMcp: true,
    mcpFormat: 'jsonc-opencode',
    instructionsFileName: 'AGENTS.md',
  },
  pi: {
    id: 'pi',
    label: 'Pi',
    supportsSkills: true,
    supportsMcp: true,
    mcpFormat: 'json-pi',
    instructionsFileName: 'AGENTS.md',
  },
};

// Pi 的 MCP server 名只允许字母、数字、_ 和 -，不合法的条目会被 Pi 跳过
export const PI_MCP_KEY_RE = /^[A-Za-z0-9_-]+$/;

// Skill 的只读来源：插件自带，或该端会自动加载的共享目录（如 Pi 读取的 ~/.agents/skills）
export const skillOriginLabel = entry => `${entry.shared ? '共享目录' : '插件'} ${entry.plugin}`;

// DSH 的 dsh-mcp-client 对 serverName 的限制，比其他端的 MCP key 更严
export const DSH_MCP_KEY_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function normalizeLineEndings(raw) {
  return String(raw ?? '').replace(/\r\n?/g, '\n');
}

function trimBlankEdgeLines(text) {
  const normalized = normalizeLineEndings(text);
  const trimmed = normalized.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
  return trimmed.trim() ? trimmed : '';
}

// 规则片段按顺序拼接出某端的最终文件内容：与 composeInstructionContent 同样去首尾空行、以空行分隔，
// 所以「公共 + 私有」迁移成两个片段后拼接结果逐字节不变。
export function composeSnippets(snippets = [], harnessId) {
  const sections = snippets
    .filter(snippet => Array.isArray(snippet?.harnesses) && snippet.harnesses.includes(harnessId))
    .map(snippet => trimBlankEdgeLines(snippet.content))
    .filter(Boolean);
  return sections.length ? `${sections.join('\n\n')}\n` : '';
}

// 由公共内容与单端私有内容合成最终完整文件内容。
export function composeInstructionContent({ shared = '', privateContent = '' } = {}) {
  const sections = [trimBlankEdgeLines(shared), trimBlankEdgeLines(privateContent)].filter(Boolean);
  return sections.length ? `${sections.join('\n\n')}\n` : '';
}

// 路径快照同时携带端的元数据；旧调用方仍可只传内置路径。
export const harnessIds = paths => paths.harnessIds ?? [...HARNESS_IDS.filter(id => paths[id]?.skillsDir), ...Object.keys(paths.customHarnessPaths ?? {})];
export const harnessPath = (paths, id) => Object.hasOwn(paths.customHarnessPaths ?? {}, id) ? paths.customHarnessPaths[id] : paths[id];
export const harnessMeta = (paths, id) => harnessPath(paths, id)?.meta ?? HARNESS_META[id];
export const harnessKind = (paths, id) => harnessMeta(paths, id)?.kind ?? id;
