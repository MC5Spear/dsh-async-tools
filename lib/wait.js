import { defaults } from './options.js'

export function isUserInput({ source }) {
  return source.kind === 'user' || (source.kind === 'dsh-async-tools' &&
    (source.messageType === 'ask-late' || source.messageType === 'ask-skipped'))
}

export function waitBudget(ms, maxWaitSec = defaults.maxWaitSec) {
  return ms === 0 ? 0 : Math.min(maxWaitSec * 1000, Math.max(1000, ms))
}

export function waitTitle(args, maxWaitSec, t) {
  const ids = Array.isArray(args?.targets) ? args.targets.map(item => item?.id).filter(Boolean) : []
  const targets = ids.length > 2 ? `${ids.slice(0, 2).join(', ')} +${ids.length - 2}` : ids.join(', ')
  const ms = args?.wait_ms
  const budget = ms === 0 ? t('wait.checkNow')
    : Number.isFinite(ms) && ms > 0 ? `${waitBudget(ms, maxWaitSec) / 1000}s` : ''
  return [t('wait.title'), targets, budget].filter(Boolean).join(' · ')
}
