import { installHost } from './host.js'
import { registerRun } from './run-tool.js'
import { registerWait } from './wait-tool.js'

export { Config } from './config.js'
export const name = 'dsh-async-tools'
export const inject = ['tools', 'jobs', 'agents', 'shell', 'shellEnv', 'workingDirectory']

export function apply(ctx, config) {
  if (!config.toolName) return installHost(ctx, config)
  const register = config.toolName === 'async_run' ? registerRun : registerWait
  // 自建预设只需配置 toolName，宿主服务就绪后再注册工具。
  ctx.inject(['asyncTools'], scope => {
    const { getConfig } = scope.asyncTools
    let remove = register(scope, getConfig)
    // 工具说明在注册时生成。只在模型语言变化时重建，进行中的调用仍由原工具完成。
    scope.on('async-tools/agent-language', () => {
      remove()
      remove = register(scope, getConfig)
    }, { global: true })
  })
}
