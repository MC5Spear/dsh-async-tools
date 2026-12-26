import { useSyncExternalStore } from 'react'
import { t } from '../lib/i18n.js'
import en from '../locale/en.json' with { type: 'json' }
import zh from '../locale/zh.json' with { type: 'json' }

const namespace = 'dsh-async-tools'

export function registerText(ctx) {
  ctx.effect(() => ctx.locale.register(namespace, { en, zh }), 'async-tools: locale')
}

export function useText(ctx, uiLang = 'auto') {
  const { locale } = ctx
  useSyncExternalStore(listener => locale.subscribe(listener), () => locale.getSnapshot().active)
  if (uiLang === 'auto') return locale.bind(namespace)
  return (key, values) => t(uiLang, key, values)
}
