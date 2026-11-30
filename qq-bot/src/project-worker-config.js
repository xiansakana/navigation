export function projectQqWorkerConfig(integrations, codex) {
  if (!codex || (codex.enabled && !codex.externalExecutor)) throw new Error('QQ Bot requires an independent Codex executor');
  return {
    integrations: { notifyToken: integrations.notifyToken },
    codex: {
      enabled: codex.enabled,
      externalExecutor: true,
      defaultProject: codex.defaultProject,
      model: codex.model,
      reasoningEffort: codex.reasoningEffort,
      mediaDirectory: codex.mediaDirectory,
      logDirectory: codex.logDirectory,
      allowedUsers: (codex.allowedUsers || []).map(({ userId, qqId, projects }) => ({ userId, qqId, projects })),
      projects: Object.fromEntries(Object.entries(codex.projects || {}).map(([name, { directory, remote, branch }]) =>
        [name, { directory, remote: remote ? 'configured' : '', branch }]))
    }
  };
}
