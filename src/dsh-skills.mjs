import { join, resolve } from 'node:path';

// 与自定义 Harness 一样读取宿主已合成的配置，不执行 YAML 表达式或 Skill 提供者。
export function readDshSkillConfigs(getConfigEditor) {
  try {
    return [...getConfigEditor()?.entries?.() ?? []]
      .filter(entry => entry.options?.name === '@deepseek-ai/dsh-skill-filesystem' && entry.fiber?.effectiveConfig)
      .map(entry => entry.fiber.effectiveConfig);
  } catch { return []; }
}

export function dshSkillSources(paths) {
  const sources = [];
  const configs = paths.dsh.skillConfigs?.length ? paths.dsh.skillConfigs : [{}];
  const local = path => resolve(path === '~' ? paths.home : path.replace(/^~[/\\]/, () => `${paths.home}/`));
  const readonly = dir => ({ dir, plugin: dir, shared: true });
  // Harness 仅给 DSH 挂载自定义目录，各客户端仍按自身规则读取 ~/.agents/skills。
  if (paths.sharedSkillsDir && paths.sharedSkillsDir !== paths.agentsSkillsDir) sources.push(readonly(paths.sharedSkillsDir));
  for (const config of configs) {
    if (config.includeDefaultRoots !== false) {
      const dir = join(config.dshHome !== undefined ? local(config.dshHome) : paths.dshHome, 'skills');
      sources.push(dir === paths.dsh.skillsDir ? { dir, skipSystem: true } : { ...readonly(dir), skipSystem: true });
      sources.push(readonly(join(local(config.agentsHome ?? (process.env.DSH_AGENTS_HOME?.trim() || join(paths.home, '.agents'))), 'skills')));
    }
    for (const dir of config.customSkillDirs ?? []) sources.push(readonly(resolve(dir)));
    const bundled = config.bundledSkillDir ?? (config.includeDefaultRoots !== false ? process.env.DSH_BUNDLED_SKILL_DIR : undefined);
    if (bundled !== undefined) sources.push(readonly(resolve(bundled)));
  }
  return sources;
}
