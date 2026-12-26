import z from '@deepseek-ai/schemastery'
import { defaults, guidanceItems, ranges } from './options.js'

const policy = presets => z.object({
  mode: z.union(['off', 'all', 'perPreset']).default('off'),
  presets,
})

const fields = {
  askTakeover: policy(z.array(z.string()).default([])),
  tokenOptimization: policy(z.dict(z.object({
    mode: z.union(['off', 'all', 'custom']).default('off'),
    items: z.array(z.union(guidanceItems)).default([]),
  })).default({})),
  agentManageGoal: z.boolean(),
  uiLang: z.union(['auto', 'zh', 'en']),
  agentLang: z.union(['en', 'zh']),
}
for (const [key, [min, max]] of Object.entries(ranges)) {
  const number = z.number().min(min).max(max)
  fields[key] = key === 'maxResultChars' ? number.step(1) : number
}

// toolName 只用于预设中的工具声明，设置页仅显示可热更新的字段。
export const Config = z.object({
  toolName: z.union(['async_run', 'async_wait']),
  ...Object.fromEntries(Object.entries(defaults).map(([key, value]) =>
    [key, fields[key].default(value).volatile()])),
})

export function readConfig(config) {
  const values = Object.fromEntries(Object.keys(defaults).map(key => [key, config[key].get()]))
  values.defaultYieldSec = Math.min(values.defaultYieldSec, values.maxWaitSec)
  return values
}
