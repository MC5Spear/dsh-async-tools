import React, { useState, useSyncExternalStore } from 'react'
import { contribution } from '../../lib/ask/contract.js'
import { useText } from '../i18n.js'
import { createAskStore } from './askStore.js'
import { AskDock } from './AskDock.jsx'
import './ask.css'

function AskToggleChip({ state, store, t }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const toggle = async () => {
    setBusy(true)
    setFailed(!await store.toggle().catch(() => false))
    setBusy(false)
  }
  const hint = t(state.override == null ? 'ask.byPreset' : 'ask.bySession')
  return <>
    <button type="button" className="dsat-ask-chip" disabled={busy}
      aria-pressed={state.enabled} title={hint} onClick={toggle}>
      <span aria-hidden="true" />{t(state.enabled ? 'ask.on' : 'ask.off')}
    </button>
    {failed && <span className="dsat-ask-error" role="alert">{t('ask.failed')}</span>}
  </>
}

export async function installAskUI(ctx) {
  await ctx.remote.$mount(contribution)
  await ctx.inject(['remote:asyncToolsAsk', 'remote', 'slots', 'locale'], mountSlots)
}

function mountSlots(ctx) {
  const session = createAskStore(ctx.remote.asyncToolsAsk, refresh => ctx.on('connection/reset', refresh))
  function register(name, Component, order) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, id: 'async-tools-ask', order }, ({ sessionId }) => {
      const store = session(sessionId)
      const state = useSyncExternalStore(store.subscribe, store.snapshot)
      const t = useText(ctx, state?.uiLang ?? 'auto')
      if (state?.disconnected && Component === AskToggleChip && state.topLevel !== false) {
        return <button className="dsat-ask-chip" type="button" onClick={store.reconnect}>{t('ask.retry')}</button>
      }
      return state?.topLevel ? <Component key={sessionId} {...{ state, store, t }} /> : null
    }))
  }
  register('conversation.input.left', AskToggleChip, -10)
  register('conversation.input.dock', AskDock, 100)
}
