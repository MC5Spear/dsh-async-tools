import en from '../locale/en.json' with { type: 'json' }
import zh from '../locale/zh.json' with { type: 'json' }

export function t(lang, key, values = {}) {
  const template = (lang === 'zh' ? zh : en)[key] ?? en[key] ?? key
  return template.replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match)
}
