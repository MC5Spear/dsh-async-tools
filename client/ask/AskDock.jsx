import React, { useEffect, useRef, useState } from 'react'
import { countdown, firstMissing, hasAnswer, optionDisplay, selectOption, toAnswer } from './askStore.js'

function Timer({ deadline, t }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="dsat-ask-time">{t('ask.remaining', { time: countdown(deadline, now) })}</span>
}

function duration(seconds, t) {
  return seconds % 60 === 0 ? t('ask.minutes', { count: seconds / 60 }) : t('ask.seconds', { count: seconds })
}

function Question({ q, draft, t, edit, next, busy }) {
  return <div className="dsat-ask-question">
    {q.header && <div className="dsat-ask-muted">{q.header}</div>}
    <div className="dsat-ask-prompt">{q.question}</div>
    {q.detail && <div className="dsat-ask-muted">{q.detail}</div>}
    {q.options?.map((option, i) => {
      const { text, recommended } = optionDisplay(option)
      return <button type="button" key={i} className="dsat-ask-option" disabled={busy}
        aria-pressed={draft.selected.includes(i)} onClick={event => edit(selectOption(q, draft, i), event.detail > 0)}>
        <span className="dsat-ask-number">{i + 1}</span>
        <span>{text}</span>
        {recommended && <span className="dsat-ask-recommended">{t('ask.recommended')}</span>}
        {option.description && <span className="dsat-ask-description" title={option.description}>{option.description}</span>}
      </button>
    })}
    <textarea rows={Math.min(4, (draft.custom ?? '').split('\n').length)}
      value={draft.custom ?? ''} disabled={busy} aria-label={t('ask.custom')} placeholder={t('ask.custom')}
      onChange={event => edit({ selected: q.multiSelect ? draft.selected : [], custom: event.target.value })}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        event.preventDefault()
        if (hasAnswer(draft)) next()
      }} />
  </div>
}

function Batch({ batch, receivedAt, store, t }) {
  const { questions, expired, paused, id } = batch
  const [page, setPage] = useState(0)
  const [collapsed, setCollapsed] = useState(false)
  const [drafts, setDrafts] = useState(() => store.drafts(batch))
  const [busyIds, setBusyIds] = useState(() => new Set())
  const [error, setError] = useState(null)
  const started = useRef(false)
  const confirmed = useRef(new Set(batch.answers.map(answer => answer.id)))
  const last = page === questions.length - 1
  const current = questions[page]
  const draftOf = q => drafts.get(q.id) ?? { selected: [] }
  const busy = busyIds.size > 0
  const busyFor = q => expired ? busyIds.has(q.id) : busy

  function browse(index) {
    setPage(index)
    if (error === 'ask.missing') setError(null)
  }

  function save(q, draft) {
    const next = new Map(drafts).set(q.id, draft)
    store.saveDrafts(id, next)
    setDrafts(next)
  }

  async function send(op, lock = id) {
    setError(null)
    if (lock) setBusyIds(ids => new Set(ids).add(lock))
    const ok = await store.operate(id, op).catch(() => false)
    if (!ok) setError('ask.failed')
    if (lock) setBusyIds(ids => {
      const next = new Set(ids)
      next.delete(lock)
      return next
    })
    return ok
  }

  async function advance(q, draft, skip = false) {
    const answer = toAnswer(q.id, draft)
    if (expired) {
      await send(skip ? { type: 'lateSkip', questionId: q.id } : { type: 'lateAnswer', answer }, q.id)
    } else if (last) {
      const missing = firstMissing(questions.slice(0, page), drafts)
      if (missing !== -1) {
        setPage(missing)
        setError('ask.missing')
        return
      }
      const answers = questions.map(item => item === q ? answer : toAnswer(item.id, draftOf(item)))
      await send({ type: 'submit', answers })
    } else if (await send(skip ? { type: 'skip', questionId: q.id } : { type: 'answer', answer })) {
      confirmed.current.add(q.id)
      setPage(page + 1)
    }
  }

  function edit(q, draft, picked) {
    save(q, draft)
    setError(null)
    if (expired) return
    const advanceNow = picked && !q.multiSelect && !last
    if (advanceNow) {
      void advance(q, draft)
      return
    }
    // A revised answer becomes a draft again until the user confirms it.
    if (confirmed.current.delete(q.id)) void send({ type: 'clear', questionId: q.id }, false)
    if (!started.current && batch.canAutoExtend) {
      started.current = true
      void send({ type: 'autoExtend' }, false)
    }
  }

  function footer(q) {
    const draft = draftOf(q)
    const filled = hasAnswer(draft)
    const busy = busyFor(q)
    const previous = t('ask.previousPage')
    const next = t('ask.nextPage')
    return <div className="dsat-ask-footer">
      {!expired && <div className="dsat-ask-pager">
        <button type="button" disabled={busy || page === 0} title={previous} aria-label={previous} onClick={() => browse(page - 1)}>‹</button>
        <span>{page + 1} / {questions.length}</span>
        <button type="button" disabled={busy || last} title={next} aria-label={next} onClick={() => browse(page + 1)}>›</button>
      </div>}
      <button type="button" className="dsat-ask-skip" disabled={busy} onClick={() => {
        const blank = { selected: [], skipped: true }
        if (!expired && !last) save(q, blank)
        void advance(q, blank, true)
      }}>{t(!expired && last ? 'ask.skipSubmit' : 'ask.skip')}</button>
      <button type="button" className="dsat-ask-primary" disabled={!filled || busy} onClick={() => advance(q, draft)}>
        {t(expired ? 'ask.lateAnswer' : last ? 'ask.submit' : 'ask.next')}
      </button>
    </div>
  }

  return <section className="dsat-ask-card">
    <header>
      {expired ? <strong>{t('ask.expired')}</strong> : <>
        <strong>{t('ask.pending')}</strong>
        {paused ? <span className="dsat-ask-time">{t('ask.paused')}</span>
          : <Timer deadline={receivedAt + batch.remainingMs} t={t} />}
        {batch.autoExtended && !collapsed && !paused &&
          <span className="dsat-ask-extra">{t('ask.autoExtended', { duration: duration(batch.autoExtendSec, t) })}</span>}
      </>}
      <div className="dsat-ask-actions">
        {!expired && !collapsed && <>
          <button type="button" disabled={busy || paused} onClick={() => send({ type: 'extend' })}>+{duration(batch.extendSec, t)}</button>
          <button type="button" disabled={busy} onClick={() => send({ type: paused ? 'resume' : 'pause' })}>{t(paused ? 'ask.resume' : 'ask.pause')}</button>
        </>}
        <button type="button" aria-expanded={!collapsed} title={t(collapsed ? 'ask.expand' : 'ask.collapse')}
          onClick={() => setCollapsed(!collapsed)}>{collapsed ? t('ask.expand') + ' ▴' : '▾'}{!collapsed && <span className="dsat-ask-more"> {t('ask.collapse')}</span>}</button>
      </div>
    </header>
    {error && (!expired || error !== 'ask.missing') && <div className="dsat-ask-error" role="alert">{t(error)}</div>}
    {!collapsed && <div className="dsat-ask-body" key={expired ? 'late' : current.id}>
      {(expired ? questions : [current]).map(q => <div key={q.id}>
        <Question q={q} draft={draftOf(q)} busy={busyFor(q)} t={t}
          edit={(draft, picked) => edit(q, draft, picked)} next={() => advance(q, draftOf(q))} />
        {expired && footer(q)}
      </div>)}
    </div>}
    {!collapsed && !expired && footer(current)}
  </section>
}

export function AskDock({ state, store, t }) {
  if (!state.batches.length) return null
  return <div className="dsat-ask-dock">
    {state.batches.map(batch => <Batch key={batch.id} batch={batch} receivedAt={state.receivedAt} store={store} t={t} />)}
  </div>
}
