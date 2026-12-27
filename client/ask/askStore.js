// Keep unfinished edits when both slots unmount during a session switch.
const sessionDrafts = new Map()

// The toolbar and dock share a single stream while either slot is visible.
export function createAskStore(remote, onReset) {
  const sessions = new Map()
  onReset(() => sessions.forEach(store => store.reconnect()))
  return function session(id) {
    if (sessions.has(id)) return sessions.get(id)
    const listeners = new Set()
    let snapshot, controller
    function update(value) {
      snapshot = value
      listeners.forEach(notify => notify())
    }
    async function watch(signal) {
      try {
        for await (const state of remote.watch(id, signal)) {
          if (signal.aborted) return
          const drafts = sessionDrafts.get(id)
          if (drafts) {
            for (const batchId of drafts.keys()) {
              if (!state.batches.some(batch => batch.id === batchId)) drafts.delete(batchId)
            }
            if (!drafts.size) sessionDrafts.delete(id)
          }
          update({ ...state, receivedAt: Date.now() })
        }
      } catch { /* An interrupted stream and an early end both need a new snapshot. */ }
      if (!signal.aborted) update({ ...snapshot, disconnected: true })
    }
    function reconnect() {
      controller?.abort()
      controller = new AbortController()
      void watch(controller.signal)
    }
    const store = {
      snapshot: () => snapshot,
      drafts(batch) {
        const saved = sessionDrafts.get(id)?.get(batch.id)
        return saved ?? new Map(batch.answers.map(a => [a.id, hasAnswer(a) ? a : { ...a, skipped: true }]))
      },
      saveDrafts(batchId, drafts) {
        if (!sessionDrafts.has(id)) sessionDrafts.set(id, new Map())
        sessionDrafts.get(id).set(batchId, drafts)
      },
      subscribe(notify) {
        if (!listeners.size) {
          sessions.set(id, store)
          reconnect()
        }
        listeners.add(notify)
        return () => {
          listeners.delete(notify)
          if (!listeners.size) {
            controller.abort()
            sessions.delete(id)
          }
        }
      },
      reconnect,
      async toggle() {
        return (await remote.setSessionOverride(id, !snapshot.enabled)).ok
      },
      async operate(batchId, op) {
        return (await remote.operate(id, { batchId, ...op })).ok
      },
    }
    sessions.set(id, store)
    return store
  }
}

export function selectOption(question, draft, index) {
  if (!question.multiSelect) return { selected: [index] }
  const selected = draft.selected.includes(index)
    ? draft.selected.filter(item => item !== index)
    : [...draft.selected, index]
  return { selected, custom: draft.custom }
}

export function optionDisplay({ label, recommended }) {
  const text = label.replace(/\s*[(（](?:recommended|推荐)[)）]\s*$/i, '')
  return { text, recommended: recommended === true || text !== label }
}

export function hasAnswer(draft) {
  return Boolean(draft?.selected.length || draft?.custom?.trim())
}

export function firstMissing(questions, drafts) {
  return questions.findIndex(({ id }) => !hasAnswer(drafts.get(id)) && !drafts.get(id)?.skipped)
}

export function toAnswer(id, draft) {
  const custom = draft.custom?.trim()
  return { id, selected: draft.selected, ...(custom && { custom }) }
}

export function countdown(deadline, now) {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
