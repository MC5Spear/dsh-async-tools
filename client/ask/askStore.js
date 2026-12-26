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

export function selectOption(question, draft, label) {
  if (!question.multiSelect) return { selected: [label] }
  const selected = draft.selected.includes(label)
    ? draft.selected.filter(item => item !== label)
    : [...draft.selected, label]
  return { selected, custom: draft.custom }
}

export function hasAnswer(draft) {
  return Boolean(draft?.selected.length || draft?.custom?.trim())
}

export function toAnswer(id, draft) {
  const custom = draft.custom?.trim()
  return { id, selected: draft.selected, ...(custom && { custom }) }
}

export function countdown(deadline, now) {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
