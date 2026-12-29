import { join } from 'node:path';
import { HARNESS_IDS, HARNESS_META, resolveClaudeCodePaths, resolveCodexPaths, resolveHarnessPaths } from './constants.mjs';
import { DSH_MCP_KEY_RE, harnessPath, harnessIds, harnessMeta, composeSnippets } from './shared.mjs';
import { MODELED_KEYS } from './mcp-render.mjs';
import { defaultExecFile } from './cli.mjs';
import { listSkills, removeSkill, syncSkill } from './skills.mjs';
import { listMcp, mcpHarnesses, removeMcp, saveMcp } from './mcp.mjs';
import { discoverPlugins, mergePlugins, snapshotReader, supportsPlugins } from './plugins.mjs';
import { hooksFiles, listHooks, removeHook, saveHook } from './hooks.mjs';
import {
  InstructionsStore,
  buildInstructionsState,
  importInstructionFromHarness,
  instructionMembers,
  normalizeSnippets,
  shareSnippets,
  syncInstructions,
} from './instructions.mjs';
import { HttpError } from './http.mjs';
import { HARNESS_PROVIDER_SETTINGS, isReclaudeCommand, readHarnessMcpSharing, reclaudeConfigDir } from './claude-command.mjs';

function serializeSkills({ rows, errors }) {
  return {
    errors,
    rows: rows.map(row => ({
      name: row.name,
      source: row.source,
      consistent: row.consistent,
      complete: row.complete,
      harnesses: Object.fromEntries(Object.entries(row.harnesses).map(([h, item]) => [h, {
        path: item.path,
        isSymlink: item.isSymlink,
        isFile: Boolean(item.isFile),
        real: item.real,
        broken: item.broken,
        plugin: item.plugin ?? '',
        shared: Boolean(item.shared),
      }])),
    })),
  };
}

export class PackageManagerService {
  constructor(options = {}) {
    if (!options.root) throw new Error('必须提供配置保存目录 root');
    this.root = options.root;
    this.getSettings = options.getSettings;
    this.instructionsStore = new InstructionsStore(this.root);
    const staticClaudeConfigDir = typeof options.claudeConfigDir === 'string' ? options.claudeConfigDir.trim() : '';
    const staticCodexConfigDir = typeof options.codexConfigDir === 'string' ? options.codexConfigDir.trim() : '';
    this.customHarnesses = options.customHarnesses ?? [];
    this.harnessCatalog = options.harnessCatalog ?? null;
    this.sharedSkillsDir = options.sharedSkillsDir;
    this.dshSkillConfigs = options.dshSkillConfigs ?? [];
    this.codexHome = typeof options.codexHome === 'string' ? options.codexHome.trim() : '';
    this.harnessPaths = resolveHarnessPaths({
      homeDir: options.homeDir,
      dshHome: options.dshHome,
      codexHome: staticCodexConfigDir || this.codexHome,
      claudeConfigDir: staticClaudeConfigDir,
      piConfigDir: options.piConfigDir,
      opencodeConfigDir: options.opencodeConfigDir,
      opencodeCacheDir: options.opencodeCacheDir,
    });
    this.execImpl = options.execImpl ?? defaultExecFile;
    // Claude Code / Codex 启动命令与配置目录，均可为取值函数以读到 dsh-harness-provider 最新设置
    this.claudeCommand = options.claudeCommand ?? '';
    this.claudeConfigDir = options.claudeConfigDir ?? '';
    this.codexCommand = options.codexCommand ?? '';
    this.codexConfigDir = options.codexConfigDir ?? '';
  }

  // 每次操作读取最新的 Claude Code / Codex 命令与配置目录：
  // Claude Code：显式 claudeConfigDir（dsh-harness-provider 设置或入参）> 环境变量 CLAUDE_CONFIG_DIR > reclaude 账号探测兜底 > 默认目录；
  // Codex：显式 codexConfigDir（dsh-harness-provider 设置或入参）> options.codexHome > 环境变量 CODEX_HOME > 默认目录。
  async currentHarnessPaths() {
    const configured = typeof this.claudeCommand === 'function' ? this.claudeCommand() : this.claudeCommand;
    const command = (typeof configured === 'string' && configured.trim()) || 'claude';
    const configuredCodex = typeof this.codexCommand === 'function' ? this.codexCommand() : this.codexCommand;
    const codexCommand = (typeof configuredCodex === 'string' && configuredCodex.trim()) || 'codex';
    const rawConfigDir = typeof this.claudeConfigDir === 'function' ? this.claudeConfigDir() : this.claudeConfigDir;
    let configDir = (typeof rawConfigDir === 'string' && rawConfigDir.trim()) || process.env.CLAUDE_CONFIG_DIR?.trim() || '';
    if (!configDir && await isReclaudeCommand(command)) {
      configDir = (await reclaudeConfigDir(command, this.execImpl)) || '';
    }
    const rawCodexConfigDir = typeof this.codexConfigDir === 'function' ? this.codexConfigDir() : this.codexConfigDir;
    const codexConfigDir = (typeof rawCodexConfigDir === 'string' && rawCodexConfigDir.trim())
      || this.codexHome
      || process.env.CODEX_HOME?.trim()
      || '';
    const claude = { ...resolveClaudeCodePaths(this.harnessPaths.home, configDir), command };
    const codex = { ...resolveCodexPaths(this.harnessPaths.home, codexConfigDir), command: codexCommand };
    const skillConfigs = typeof this.dshSkillConfigs === 'function' ? this.dshSkillConfigs() : this.dshSkillConfigs;
    const sharedSkillsDir = this.sharedSkillsDir?.() || this.harnessPaths.agentsSkillsDir;
    const paths = { ...this.harnessPaths, sharedSkillsDir, codex, 'claude-code': claude, dsh: { ...this.harnessPaths.dsh, skillConfigs }, customHarnessPaths: Object.create(null) };
    const entries = typeof this.customHarnesses === 'function' ? this.customHarnesses() : this.customHarnesses;
    const seen = new Set(HARNESS_IDS);
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!entry || typeof entry.id !== 'string' || !/^(?!last$|harness$)[a-z0-9][a-z0-9_-]{0,63}$/.test(entry.id)
        || seen.has(entry.id) || !['codex', 'claude-code'].includes(entry.kind) || typeof entry.command !== 'string' || !entry.command.trim()) continue;
      seen.add(entry.id);
      const env = { ...process.env, ...entry.env };
      const home = entry.env?.HOME || this.harnessPaths.home;
      let dir = typeof entry.configDir === 'string' ? entry.configDir.trim() : '';
      dir ||= (entry.kind === 'codex' ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR) || '';
      if (!dir && entry.kind === 'claude-code' && await isReclaudeCommand(entry.command.trim())) {
        dir = (await reclaudeConfigDir(entry.command.trim(), (command, args, options) => this.execImpl(command, args, { ...options, env }))) || '';
      }
      paths.customHarnessPaths[entry.id] = {
        ...(entry.kind === 'codex' ? resolveCodexPaths(home, dir) : resolveClaudeCodePaths(home, dir)),
        command: entry.command.trim(),
        meta: { ...HARNESS_META[entry.kind], id: entry.id, kind: entry.kind, label: (typeof entry.label === 'string' && entry.label.trim()) || entry.id },
      };
    }
    const catalog = typeof this.harnessCatalog === 'function' ? await this.harnessCatalog() : this.harnessCatalog;
    if (catalog !== null && catalog !== undefined) {
      if (!Array.isArray(catalog) || !catalog.length) throw new Error('Harness 目录不可用，请稍后刷新');
      paths.harnessIds = [];
      paths.harnessErrors = [];
      const seen = new Set();
      for (const entry of catalog) {
        if (!entry || typeof entry.id !== 'string' || !/^(?!last$|harness$)[a-z0-9][a-z0-9_-]{0,63}$/.test(entry.id) || seen.has(entry.id)) throw new Error('Harness 目录格式错误');
        seen.add(entry.id);
        const target = harnessPath(paths, entry.id);
        const kind = target?.meta?.kind ?? (HARNESS_IDS.includes(entry.id) ? entry.id : null);
        if (!target?.skillsDir || kind !== entry.kind) {
          paths.harnessErrors.push(`${typeof entry.label === 'string' ? entry.label : entry.id} 尚未适配，未读取或写入该端配置`);
          continue;
        }
        const next = { ...target, meta: { ...HARNESS_META[kind], ...target.meta, id: entry.id, kind, label: (typeof entry.label === 'string' && entry.label.trim()) || entry.id } };
        if (Object.hasOwn(paths.customHarnessPaths, entry.id)) paths.customHarnessPaths[entry.id] = next;
        else paths[entry.id] = next;
        paths.harnessIds.push(entry.id);
      }
      if (!paths.harnessIds.length) throw new Error('Harness 目录没有可管理的端');
    }
    return paths;
  }

  async init() {
    await this.instructionsStore.init();
    await this.instructionsStore.readConfig();
  }

  async state() {
    const paths = await this.currentHarnessPaths();
    const hookFiles = hooksFiles(paths);
    const sharing = readHarnessMcpSharing(this.getSettings);
    const read = snapshotReader();
    const plugins = discoverPlugins(paths, { read });
    const [skills, mcp, pluginRows, hooks, instructions] = await Promise.all([
      plugins.then(state => listSkills(paths, state, read)),
      listMcp(paths, read),
      plugins.then(mergePlugins),
      plugins.then(state => listHooks(paths, state, read)),
      buildInstructionsState({ store: this.instructionsStore, harnessPaths: paths }),
    ]);
    return {
      harnesses: harnessIds(paths).map(id => ({
        id,
        label: harnessMeta(paths, id).label,
        kind: harnessMeta(paths, id).kind ?? id,
        skillsDir: harnessPath(paths, id).skillsDir,
        // DSH 原生读两层 cordis.patch.yml，新增只写 profile 那一层（mcpWriteFile）
        mcpFile: harnessPath(paths, id).mcpReadFiles?.join(' + ') ?? harnessPath(paths, id).mcpFile ?? null,
        mcpWriteFile: harnessPath(paths, id).mcpFile ?? null,
        instructionsFile: harnessPath(paths, id).instructionsFile,
        supportsMcp: mcpHarnesses(paths).includes(id),
        // Pi 的资源包与本地扩展只读展示，安装仍由 Pi 管理。
        supportsPlugins: supportsPlugins(harnessMeta(paths, id).kind ?? id),
        pluginsFile: id === 'pi' ? join(paths.pi.configDir, 'settings.json') : id === 'opencode' ? paths.opencode.mcpReadFiles.join(' + ') : undefined,
        hooksFile: hookFiles[id],
        // 各端插件 CLI 的命令名，提示用户手工安装时用哪个命令；Antigravity 固定为 agy
        command: harnessPath(paths, id).command ?? (id === 'antigravity' ? 'agy' : id === 'opencode' ? 'opencode' : ''),
      })),
      harnessErrors: paths.harnessErrors ?? [],
      trashDir: join(this.root, 'trash'),
      skills: serializeSkills(skills),
      mcp: {
        errors: mcp.errors,
        sharingEnabled: sharing?.enabled,
        rows: mcp.rows.map(row => ({
          key: row.key,
          allowSharing: sharing && row.harnesses.dsh ? !sharing.excluded.includes(row.key) : undefined,
          consistent: row.consistent,
          // extras：各端自己的未建模字段（如 alwaysLoad），供编辑预览与对比显示；写回时服务端原样保留
          harnesses: Object.fromEntries(Object.entries(row.harnesses).map(([h, item]) => [h, {
            spec: item.spec,
            extras: Object.fromEntries(Object.entries(item.raw ?? {}).filter(([field]) => !MODELED_KEYS.includes(field) && field !== 'type')),
          }])),
        })),
      },
      plugins: pluginRows,
      hooks,
      instructions,
    };
  }

  async action(input) {
    if (!input || typeof input.type !== 'string') throw new HttpError(400, '缺少操作类型 type');
    const paths = await this.currentHarnessPaths();
    const ids = harnessIds(paths);
    const label = id => harnessMeta(paths, id)?.label ?? id;
    const currentPaths = async () => paths;
    const harnessOf = value => {
      if (!ids.includes(value)) throw new HttpError(400, `不支持的 Harness：${value}`);
      return value;
    };
    const done = async (message, steps = [], ok = true) => ({ ok, message, steps, state: await this.state() });

    switch (input.type) {
      case 'skill.sync': {
        let steps;
        try {
          const harnessPaths = await currentPaths();
          ({ steps } = await syncSkill({ harnessPaths, name: input.name, harnesses: input.harnesses }));
        } catch (error) {
          throw new HttpError(400, error.message);
        }
        const failed = steps.filter(step => step.status === 'error').length;
        const okLabels = steps.filter(step => step.status === 'ok').map(step => label(step.harness)).join('、');
        return done(failed
          ? `「${input.name}」有 ${failed} 端同步失败${okLabels ? `，已同步到 ${okLabels}` : ''}，请查看执行记录`
          : `已把「${input.name}」同步到 ${okLabels}`, steps, !failed);
      }

      case 'skill.remove': {
        const harness = harnessOf(input.harness);
        try {
          const harnessPaths = await currentPaths();
          const { detail } = await removeSkill({ harnessPaths, name: input.name, harness, trashDir: join(this.root, 'trash') });
          return done(detail, [{ harness, status: 'ok', detail }]);
        } catch (error) {
          return done(`「${input.name}」在 ${label(harness)} 未变更：${error.message}`, [{ harness, status: 'error', detail: error.message }], false);
        }
      }

      case 'mcp.share': {
        const { key, allowed } = input;
        if (typeof key !== 'string' || !DSH_MCP_KEY_RE.test(key) || typeof allowed !== 'boolean') {
          throw new HttpError(400, '共享设置无效');
        }
        const { rows } = await listMcp(paths);
        if (!rows.some(row => row.key === key && row.harnesses.dsh)) throw new HttpError(400, 'DSH 中没有该 MCP 服务');
        const sharing = readHarnessMcpSharing(this.getSettings);
        if (!sharing) throw new HttpError(409, '共享设置不可用，请检查 Harness Provider 版本或刷新重试');
        const { settings, revision, excluded } = sharing;
        const currentlyAllowed = !excluded.includes(key);
        if (allowed !== currentlyAllowed) {
          try {
            await settings.update(HARNESS_PROVIDER_SETTINGS, {
              excludedSharedMcpServers: allowed ? excluded.filter(name => name !== key) : [...excluded, key],
            }, revision);
          } catch (error) {
            if (error?.code === 'SETTINGS_CONFLICT' || error?.name === 'SettingsConflictError') {
              throw new HttpError(409, '共享设置已被其他操作修改，请刷新后重试');
            }
            throw error;
          }
        }
        return done(`已${allowed ? '允许' : '禁止'}共享「${key}」`);
      }

      case 'mcp.remove': {
        const harness = harnessOf(input.harness);
        try {
          const { detail } = await removeMcp({ harnessPaths: await currentPaths(), key: input.key, harness });
          return done(detail, [{ harness, status: 'ok', detail }]);
        } catch (error) {
          return done(`「${input.key}」在 ${label(harness)} 未变更：${error.message}`, [{ harness, status: 'error', detail: error.message }], false);
        }
      }

      case 'mcp.save': {
        try {
          const { steps } = await saveMcp({
            harnessPaths: await currentPaths(),
            key: input.key,
            spec: input.spec,
            specs: input.specs,
            configs: input.configs,
            harnesses: input.harnesses,
            mode: input.mode === 'edit' ? 'edit' : 'add',
          });
          return done(`已把「${input.key}」写入 ${steps.map(step => label(step.harness)).join('、')}`, steps);
        } catch (error) {
          throw new HttpError(400, error.message);
        }
      }

      case 'hook.save':
      case 'hook.remove': {
        const harness = harnessOf(input.harness);
        try {
          const { detail } = input.type === 'hook.save'
            ? await saveHook({ harnessPaths: await currentPaths(), harness, group: input.group, ref: input.ref, expect: input.expect, hook: input.hook })
            : await removeHook({ harnessPaths: await currentPaths(), harness, ref: input.ref, expect: input.expect });
          return done(detail, [{ harness, status: 'ok', detail }]);
        } catch (error) {
          throw new HttpError(400, error.message);
        }
      }

      case 'rules.save': {
        if (!Array.isArray(input.snippets)) throw new HttpError(400, '缺少 snippets 数组');
        const before = shareSnippets((await this.instructionsStore.readSnippets()).snippets, paths);
        const saved = await this.instructionsStore.writeSnippets(shareSnippets(normalizeSnippets(input.snippets), paths));
        // 只写拼接结果因本次保存而变化的文件；没有开启片段的端保持文件原状
        const changed = ids.filter(h => {
          if (instructionMembers(paths, h)[0] !== h) return false;
          const next = composeSnippets(saved, h);
          return next && next !== composeSnippets(before, h);
        });
        const steps = changed.length
          ? (await syncInstructions({ store: this.instructionsStore, harnessPaths: await currentPaths(), harnesses: changed })).steps
          : [];
        const errorCount = steps.filter(step => step.status === 'error').length;
        const labels = changed.flatMap(h => instructionMembers(paths, h)).map(label).join('、');
        // saved：片段已存储（草稿可清除）；ok：所有需要写入的端都成功
        return {
          ok: !errorCount,
          saved: true,
          message: !changed.length
            ? '已保存规则，各端文件无需改动'
            : errorCount
              ? `已保存规则，${errorCount} 端写入失败，请查看执行记录`
              : `已保存规则并写入 ${labels}`,
          steps,
          state: await this.state(),
        };
      }

      case 'rules.sync': {
        const dryRun = Boolean(input.dryRun);
        const result = await syncInstructions({
          store: this.instructionsStore,
          harnessPaths: await currentPaths(),
          harnesses: Array.isArray(input.harnesses) ? input.harnesses : undefined,
          dryRun,
        });
        const errorCount = result.steps.filter(s => s.status === 'error').length;
        const okCount = result.steps.filter(s => s.status === 'ok').length;
        return {
          ok: !errorCount,
          message: dryRun
            ? `规则同步预览完成（涉及 ${result.steps.length} 端）`
            : errorCount
              ? `规则同步结束，其中 ${errorCount} 端失败，请查看执行记录`
              : `规则同步完成（${okCount}/${result.steps.length} 端）`,
          dryRun,
          steps: result.steps,
          state: await this.state(),
        };
      }

      case 'rules.import': {
        const harnessId = typeof input.harness === 'string' ? input.harness.trim() : '';
        if (!ids.includes(harnessId)) {
          throw new HttpError(400, `不支持的 Harness：${harnessId || '空'}`);
        }
        let imported;
        try {
          imported = await importInstructionFromHarness({ harnessId, harnessPaths: await currentPaths() });
        } catch (error) {
          throw new HttpError(error.message.includes('不存在') ? 404 : 400, error.message);
        }
        return {
          message: `已读取 ${label(harnessId)} 的 ${harnessMeta(paths, harnessId).instructionsFileName}`,
          ...imported,
        };
      }

      default:
        throw new HttpError(400, `不支持的操作类型：${input.type}`);
    }
  }
}
