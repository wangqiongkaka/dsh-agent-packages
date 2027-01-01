import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
export { ENDPOINT, HEADER_KEY, PLUGIN_ID, HARNESS_IDS, HARNESS_META } from './shared.mjs';

function resolveConfigPath(raw, home) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '';
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return resolve(home, trimmed.slice(2));
  return resolve(trimmed);
}

// 与 Claude Code 原生规则一致：未设 CLAUDE_CONFIG_DIR 时用 ~/.claude/* 与 ~/.claude.json；
// 显式指定配置目录后，skills、plugins 与 .claude.json 均落在该目录内。
export function resolveClaudeCodePaths(home, explicitConfigDir = '') {
  const resolvedHome = resolve(home);
  const explicit = resolveConfigPath(explicitConfigDir, resolvedHome);
  const configDir = explicit || join(resolvedHome, '.claude');
  return {
    configDir,
    explicitConfigDir: explicit,
    skillsDir: join(configDir, 'skills'),
    mcpFile: explicit ? join(configDir, '.claude.json') : join(resolvedHome, '.claude.json'),
    mcpFormat: 'json-claude',
    pluginsDir: join(configDir, 'plugins'),
    instructionsFile: join(configDir, 'CLAUDE.md'),
  };
}

// 与 Codex 原生 CODEX_HOME 规则一致：未指定时用 ~/.codex；共享目录仍按该进程 HOME 解析
export function resolveCodexPaths(home, explicitConfigDir = '') {
  const resolvedHome = resolve(home);
  const explicit = resolveConfigPath(explicitConfigDir, resolvedHome);
  const configDir = explicit || join(resolvedHome, '.codex');
  return {
    configDir,
    explicitConfigDir: explicit,
    home: resolvedHome,
    skillsDir: join(configDir, 'skills'),
    adminSkillsDir: '/etc/codex/skills',
    mcpFile: join(configDir, 'config.toml'),
    mcpFormat: 'toml',
    instructionsFile: join(configDir, 'AGENTS.md'),
  };
}

// 与 Pi 原生 PI_CODING_AGENT_DIR 规则一致：未指定时用 ~/.pi/agent；MCP 为该目录下的 mcp.json（mcpServers 格式）
export function resolvePiPaths(home, explicitConfigDir = '') {
  const resolvedHome = resolve(home);
  const configDir = resolveConfigPath(explicitConfigDir, resolvedHome) || join(resolvedHome, '.pi', 'agent');
  return {
    configDir,
    skillsDir: join(configDir, 'skills'),
    mcpFile: join(configDir, 'mcp.json'),
    mcpFormat: 'json-pi',
    instructionsFile: join(configDir, 'AGENTS.md'),
  };
}

export function resolveOpenCodePaths(home, options = {}) {
  const configDir = resolveConfigPath(options.opencodeConfigDir || process.env.OPENCODE_CONFIG_DIR, home)
    || join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode');
  const mcpFile = join(configDir, 'opencode.jsonc');
  return {
    configDir,
    skillsDir: join(configDir, 'skills'),
    mcpFile,
    mcpReadFiles: [...new Set([join(configDir, 'opencode.json'), mcpFile, process.env.OPENCODE_CONFIG].filter(Boolean))],
    mcpFormat: 'jsonc-opencode',
    instructionsFile: join(configDir, 'AGENTS.md'),
    cacheDir: options.opencodeCacheDir || join(process.env.XDG_CACHE_HOME || join(home, '.cache'), 'opencode'),
    disableClaudeSkills: ['1', 'true'].includes(process.env.OPENCODE_DISABLE_CLAUDE_CODE) || ['1', 'true'].includes(process.env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS),
  };
}

// DSH 的配置按 profile 组合（profiles/<名字>/cordis.yml + 同目录 cordis.patch.yml），<DSH_HOME>/cordis.patch.yml 作为全局补丁也会加载
// （改动后 DSH 立即热重载）。DSH 后台进程的工作目录就是当前 profile 根目录；不在 DSH 里运行时按桌面端
export function dshProfileDir(dshHome, explicit = '') {
  if (explicit) return resolve(explicit);
  const cwd = process.cwd();
  return dirname(cwd) === join(dshHome, 'profiles') ? cwd : join(dshHome, 'profiles', 'desktop');
}

export function resolveHarnessPaths(options = {}) {
  const home = resolve(options.homeDir || process.env.HOME || homedir());
  const dshHome = resolve(options.dshHome || process.env.DSH_HOME || join(home, '.dsh'));
  const explicitClaudeConfigDir = resolveConfigPath(options.claudeConfigDir || process.env.CLAUDE_CONFIG_DIR, home);
  const profilePatch = join(dshProfileDir(dshHome, options.dshProfileDir), 'cordis.patch.yml');
  return {
    home,
    dshHome,
    agentsSkillsDir: join(home, '.agents', 'skills'),
    agentsSkillLockFile: join(home, '.agents', '.skill-lock.json'),
    codex: resolveCodexPaths(home, options.codexConfigDir || options.codexHome || process.env.CODEX_HOME),
    'claude-code': resolveClaudeCodePaths(home, explicitClaudeConfigDir),
    antigravity: {
      skillsDir: join(home, '.gemini', 'config', 'skills'),
      legacySkillsDir: join(home, '.gemini', 'skills'),
      mcpFile: join(home, '.gemini', 'config', 'mcp_config.json'),
      legacyMcpFile: join(home, '.gemini', 'settings.json'),
      mcpFormat: 'json-antigravity',
      pluginsDir: join(home, '.gemini', 'config', 'plugins'),
      instructionsFile: join(home, '.gemini', 'AGENTS.md'),
    },
    dsh: {
      skillsDir: join(dshHome, 'skills'),
      // DSH 原生的 MCP 统一由自带的 dsh-mcp-manager 管理，支持独立 server 行与 config.servers 字典。
      // 两层补丁都会加载：<DSH_HOME>/cordis.patch.yml（全局）与当前 profile 的 cordis.patch.yml；
      // 新增写入 profile 补丁（mcpFile），编辑、移除改条目所在的文件
      mcpFile: profilePatch,
      mcpReadFiles: [join(dshHome, 'cordis.patch.yml'), profilePatch],
      mcpFormat: 'yaml-dsh',
      instructionsFile: join(dshHome, 'AGENTS.md'),
    },
    pi: resolvePiPaths(home, options.piConfigDir || process.env.PI_CODING_AGENT_DIR),
    opencode: resolveOpenCodePaths(home, options),
  };
}
