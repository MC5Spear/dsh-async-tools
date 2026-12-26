export function presetId(agent) {
  const presets = agent.ctx.get('agentPresets')
  return presets?.composedPreset(agent.ctx) ?? presets?.presetForSession(agent.session)
}

// PTC 只在工具列表中显示 run_code，实际可用的工具要从注册表查询。
export function hasTool(agent, name) {
  return agent.ctx.tools.getRegistration(name, agent) !== undefined
}
