import { useSyncExternalStore } from 'react'
import { questionTitle } from '../../lib/ask/contract.js'
import { useText } from '../i18n.js'
import { completion } from './completion.js'
import './completion.css'

export function useChatText(ctx) {
  const form = ctx.configForms.get('async-tools-host')
  const language = useSyncExternalStore(
    listener => form.subscribe(listener), () => form.getSnapshot().value?.uiLang,
  )
  return useText(ctx, language)
}

export function installCompletionCard(ctx) {
  function CompletionCard({ node: { data } }) {
    const t = useChatText(ctx)
    if (data.reply) {
      const { answer } = data.reply
      return <div className="dsat-reply">
        <div>{t(answer ? 'chat.lateReply' : 'chat.skipped')} · {questionTitle(data.reply)}</div>
        {answer && <span>{answer}</span>}
      </div>
    }
    const { label, status, exitCode, durationMs, output } = data
    const statusText = status === 'failed' && Number.isInteger(exitCode) && exitCode !== 0
      ? t('chat.failedExit', { code: exitCode })
      : t('chat.' + status)
    return <details className="dsat-result" data-status={status}>
      <summary>
        <strong title={label}>{label || t('chat.job')}</strong>
        <span>{statusText}{Number.isFinite(durationMs) && <> · {Math.round(durationMs / 100) / 10}s</>}</span>
        <span>{t('chat.output')}</span>
      </summary>
      <pre>{output || t('chat.empty')}</pre>
    </details>
  }
  ctx.uiConversation.events.register(completion)
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: completion.kind }, CompletionCard,
  ))
}
