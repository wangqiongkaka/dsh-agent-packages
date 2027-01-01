# dsh-agent-packages

面向 DeepSeek Harness（DSH）的多 Harness 统一管理插件：自动读取 dsh-harness-provider 的端目录，在 Codex、Claude Code、Antigravity、DSH 原生、Pi、OpenCode 和自定义端之间管理 Skills、MCP、插件与规则。

## 核心能力

- **本机配置即真相**：不维护清单与锁文件。页面每次按 provider 的目录读取各端的真实目录与配置文件，按名称合并列出 Skills、MCP 与插件；手工安装的条目刷新后即出现，可直接同步到其他端。只有规则片段由本插件存储（`<DSH_HOME>/dsh-agent-packages/instructions/snippets.json`）。
- **条目 × 端矩阵**：Skills / MCP / 插件 / 规则 4 个视图，每行一个条目、右侧 4 列对齐各端，格子是开关：点亮立即同步，熄灭先行内确认；只有该端操作成功、且重新读取记录确认生效后才翻转。
- **Skills**：扫描各端全局目录、共享与插件来源，以 `SKILL.md` 和元数据识别 Skill，支持嵌套目录（DSH 按原生规则只查一级）及 Pi/DSH 根目录平铺 Markdown；空目录不算已安装。Codex 还读 `~/.agents/skills`、`/etc/codex/skills` 和 `.system`，Claude/Codex 插件解析清单的自定义 Skills 路径，Antigravity 兼容旧目录；Pi 读取全局 `settings.json.skills` 与 Git/托管 npm/本地资源包的 `pi.skills` 或默认 `skills/`，尊重显式禁用与筛选。DSH 读取共享目录（支持 `DSH_AGENTS_HOME`）及可读取的宿主文件系统提供者配置中的自定义、内置目录。「设置 → Harness → 会话 → 共享技能目录」默认为 `~/.agents/skills/`，各端没有可用的普通来源时从这里建链。指定其他目录后，DSH 会读取其中的个人技能，「同步到其他端」优先从该目录为缺少技能的端建立软链接。切换目录后点「刷新」即可查看新来源，原有文件和链接保持不变。已自动读取的端不会重复建链，页面不能删除共享源。其他共享目录、插件与额外来源仍只读且不能作为同步源。同步只加不删，普通目录/文件可安全移除至回收目录，软链只删除链接本身。项目级、启动参数和动态注入来源不列；本地发现不保证运行时已加载。
- **MCP**：读取 Codex `config.toml`、Claude Code `.claude.json`、Antigravity `mcp_config.json`、DSH 原生的两层 `cordis.patch.yml`（统一归口 `@deepseek-ai/dsh-mcp-manager`，支持 `@deepseek-ai/dsh-mcp-manager/server` 独立行与 `config.servers` 字典；新增统一写入当前 profile 补丁的 `@deepseek-ai/dsh-mcp-manager/server` 行，编辑改条目所在文件，移除清掉两层的同名条目）；开启某端 = 把已有配置翻译成该端格式写入（环境变量引用 `${KEY}` 与 Codex `env_vars` 互转）；支持手工添加与编辑，写回时保留各端原有的未建模字段（如 `alwaysLoad`）。全部写入局部合并、原子替换。
- **插件**：只读查看各端的全局安装记录。展开后按端列出版本、启用状态、本地 Skill 名、Hook 事件和 MCP 服务名。停用插件的内容仍可查，只有启用的插件向全局 Skills、Hooks 提供条目。插件 MCP 只显示名称，不进入全局 MCP 列表。Pi 和 OpenCode 还显示资源类型、来源与路径。不执行插件代码或插件 CLI，不提供安装或卸载。
- **规则（AGENTS.md / CLAUDE.md）**：规则由多条片段组成，开关决定写入哪些端，各端文件严格等于开启片段按顺序拼接；只写拼接结果有变化的端，覆盖外部修改前确认；本机文件可原样纳管为片段；旧的「公共 + 私有」内容自动迁移（逐字节一致，旧文件保留）。软链目标原子拆分为独立文件。
- **不做的事**：不从 GitHub 安装 Skills / MCP、不解析仓库、不调用 AI 分析、不管理 CLI 工具（如 codegraph）的安装升级、不查 Skills / MCP 的远端版本。
- **DSH 设置管理页**：挂载在「设置 → Skills & MCP」，支持桌面端与窄屏视图。

## Harness 自动发现与自定义端

每次刷新和操作通过宿主 `harness.harnessCatalog({})` 获取注册端的顺序、名称和类型，包括隐藏或尚未安装 CLI 的端（这是本机配置管理，不是会话端选择器）。provider 的内置/自定义名称修改会自动跟随，不再维护另一份展示名单。旧 provider 或未安装 provider 时，回退到六种已适配内置端和已有自定义配置；接口调用失败则报错，不使用过期目录继续写入。未来未知类型明确提示尚未适配，不猜测其路径或写入格式。

同时读取 `harness-plugin.customHarnesses` 的启动和路径字段，支持 `kind: codex` 与 `kind: claude-code` 的自定义端。按各条目的 `id` 独立显示、`label` 命名，Skills、MCP、Hooks、插件和规则沿用对应类型的现有操作（插件仍只读）。设置变更后点击刷新即可重新读取，端选择会记住自定义 ID。

目录优先级为该条目的 `configDir` > 该端 `env` 或进程中的 `CODEX_HOME` / `CLAUDE_CONFIG_DIR` > CLI 默认目录；Claude 包装命令为 reclaude 时保留账号目录探测。不继承内置端的 `codexConfigDir` / `claudeConfigDir` 覆盖值。两个端指向相同目录时，共享同一份本机配置，规则页把它们并成一列、统一开关；需要隔离时为各端设置不同的 `configDir`。自定义端从配置移除后，规则片段仍保留其 ID，恢复同 ID 时可继续使用。

## 插件发现与详情

每次刷新按 Harness 类型选择读取方式，按端 ID 和配置目录独立取数。插件、Skills 和 Hooks 共用本次发现结果，下一次刷新和操作前校验都会重新读取。本机发现只能说明本地存在哪些文件和声明，不能保证运行时已加载。

| 端 | 安装与版本 | 详情中的 MCP 来源 |
| --- | --- | --- |
| Codex | 读取 `config.toml` 的插件段及 `plugins/cache/<市场>/<名称>/`。优先 `local`，同为语义版本时按版本号比较。缺少缓存只提示，不计入已安装。常规清单先读 `.codex-plugin/plugin.json`，再兼容 Claude 清单 | 清单的 `mcpServers`，未声明时读 `.mcp.json`。可移植插件读 `mcp.json` |
| Claude Code | 读取 `plugins/installed_plugins.json`，优先用户级记录，兼容受管理和旧版无作用域记录。忽略仅 `project` 或 `local` 的安装。按 `settings.json` 判断启用状态 | `.mcp.json` 和清单的 `mcpServers`，支持内联对象、本地 JSON 文件及混合数组 |
| Antigravity | 扫描全局插件目录，先读 `.antigravity-plugin/plugin.json` 再读根清单。按 `config.json` 判断启用状态 | `mcp_config.json`，可移植插件读 `mcp.json` |
| Pi | 按 `PI_CODING_AGENT_DIR` 或 `~/.pi/agent` 读取 `settings.json` 的资源包、本地扩展和 `extensions/`。包内 Skills 遵循 Pi 筛选规则 | 不执行扩展推断运行时注册的服务 |
| OpenCode | 读取用户配置、本地插件目录与安装缓存，详见下节 | 不执行插件推断运行时注册的服务 |

可移植插件由根清单的 `agent-plugins.org` 规范声明识别。只读取本地声明，不下载远端资源，不解包或执行 MCP 安装包。Pi 和 OpenCode 没有可确认的统一插件启用字段时，显示「未记录启用状态」。同名资源包可以并入非内置插件行，本地扩展独立列出。

## OpenCode

- 配置目录：`OPENCODE_CONFIG_DIR` > `$XDG_CONFIG_HOME/opencode` > `~/.config/opencode`；插件缓存遵循 `$XDG_CACHE_HOME/opencode`。按优先级读取 `opencode.json`、`opencode.jsonc` 和显式 `OPENCODE_CONFIG`。
- Skills：自有 `skills/` 支持嵌套（最多六层）和根目录 Markdown，兼容只读 `~/.claude/skills`、`~/.agents/skills`（尊重 Claude Skills 禁用环境变量）；配置的绝对路径和 `~/` 额外来源只读。相对来源依赖运行时工作目录，不猜测为配置目录；不联网获取远程 Skills。
- MCP：兼容 V2 `mcp.servers` 与已有旧版 `mcp.<key>`，空配置默认使用 V2。`local.command` 为数组、环境变量字段为 `environment`，HTTP 为 `remote`；`{env:KEY}` 与其他端引用格式互转。JSONC 局部编辑保留注释及其他配置，修改条目所在文件，删除所有用户配置层的同名条目；损坏配置拒写。
- 插件：只读扫描 `plugin/`、`plugins/` 的本地资源，以及 `plugins` / 旧 `plugin` 中已落地的本地、npm、Git 包；npm 缓存选当前未被 rejected 的安装代，缺失资源报错，不执行代码或联网。仅表示本地发现，不保证插件运行时加载。
- 规则写入该目录的 `AGENTS.md`，不自动分配旧规则；没有可编辑的 Hooks 配置。项目级、临时内联配置、系统/MDM 管理配置和运行时策略不纳入本页。

## 开发与热加载

需要 Node.js 22.5+（使用内置 glob 匹配；JSONC 局部编辑使用打包内置的 `jsonc-parser`）。

```bash
npm install
npm run build     # 单次构建服务端 lib/index.js 与客户端 lib/client.js
npm run dev       # 监听 src/ 增量构建到 lib/，配合 DSH @deepseek-ai/dsh-hmr 自动热重载
npm test          # 运行核心逻辑单元测试（全隔离临时目录，不改动本机配置）
npm run test:ui   # 启动无界面 Playwright 验收管理页交互并生成截图
npm run check     # 完整构建 + 单元测试 + UI 验收
```

配合 `~/.dsh/profiles/desktop/cordis.patch.yml` 中的 `@deepseek-ai/dsh-hmr`（监听 `dsh-agent-packages/lib`），在运行 `npm run dev` 或手动执行 `npm run build` 后，DSH 会自动热重载插件服务端与前端页面，无需重启 DSH；服务端重载产生的新会话令牌也会由前端自动静默续期。

## 打包与安装到 DSH

```bash
npm pack
```

生成 `dsh-agent-packages-0.1.0.tgz` 后，可在 DSH 插件管理中安装本地包，或在目标 DSH profile 中引入。
