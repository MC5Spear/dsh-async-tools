import { installAsk } from './ask/service.js'
import { readConfig } from './config.js'
import { installDelivery } from './delivery.js'
import { installGoal } from './goal-tool.js'
import { installGuidance } from './guidance.js'

export function installHost(ctx, config) {
  const getConfig = () => readConfig(config)
  ctx.effect(() => ctx.settings.configure({ auto: false }))
  installGuidance(ctx, getConfig)
  installGoal(ctx, getConfig)
  installDelivery(ctx, getConfig)
  const ask = installAsk(ctx, getConfig)
  ctx.on('loader/volatile-update', paths => {
    if (paths.some(([field]) => field === 'agentLang')) ctx.emit('async-tools/agent-language')
    ask.refresh()
  })
  ctx.provide('asyncTools', { getConfig })
}
