import { isDeepStrictEqual as equal } from 'node:util'
import { Remote, TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { DEFAULTS, validateSettings } from './config.js'
import { plain, record, planEdit, allowedPath, fieldInfo } from './settings-layers.js'

function toClientIssues(issues, nested = []) {
  return issues.map(issue => {
    const raw = issue.original
    let rawReadable = false
    try { rawReadable = plain(raw) && equal(raw, JSON.parse(JSON.stringify(raw))) } catch {}
    const detail = issue.path[0] === 'guidanceAndTools' && nested.find(i => i.source === issue.source &&
      equal(i.path.slice(1), issue.path) && equal(i.original, raw))
    return {
      key: issue.path[0] ?? null, kind: issue.kind ?? 'type',
      ...(rawReadable ? { raw } : {}), rawReadable, message: issue.reason,
      ...(issue.peers ? { peers: issue.peers } : {}),
      ...(detail ? { path: detail.path, issueId: detail.issueId, source: detail.source,
        canUnset: detail.canUnset, unsetReason: detail.unsetReason, invalidIndices: detail.invalidIndices } : {}),
    }
  })
}

function fail(code, issues = [], revision) {
  throw new RemoteError(`async-tools/settings-${code}`, `Settings: ${code}`, { issues, revision })
}
function reject(code, key, source, failures) {
  fail(code, failures ?? (key ? [{ key, kind: code, message: code, rawReadable: false, source }] : []))
}

function checkRequest(request) {
  if (!record(request) || Object.keys(request).some(k => !['expectedRevision', 'expectedLayerVersion', 'ops'].includes(k)) ||
    !Array.isArray(request.ops) || !request.ops.length) reject('invalid')
  const issues = []
  let batch = false
  for (const op of request.ops) {
    if (!record(op) || !Object.hasOwn(op, 'op')) reject('invalid')
    if (op.op === 'clearInvalid') {
      if (typeof op.issueId !== 'string' || !op.issueId || Object.keys(op).length !== 2) reject('invalid')
      continue
    }
    if (op.op === 'clearPresets') {
      if (batch || Object.keys(op).length !== 1) reject('invalid')
      batch = true
      continue
    }
    if (!['set', 'unset'].includes(op.op) || !allowedPath(op.path) ||
      Object.keys(op).some(k => !['path', 'value', 'op'].includes(k)) || Object.hasOwn(op, 'value') !== (op.op === 'set')) reject('invalid')
    const key = op.path[1]
    if (op.op === 'set') {
      if (!key || !plain(op.value) || op.value === undefined) reject('invalid', key)
      if (key === 'guidanceAndTools') {
        if (op.path.at(-1) === 'schedule' ? !['none', 'queries', 'all'].includes(op.value) : typeof op.value !== 'boolean') reject('invalid', key)
      } else issues.push(...validateSettings({ ...DEFAULTS, [key]: op.value }).filter(issue => issue.kind !== 'conflict'))
    }
  }
  return issues
}

function newRestrictions(ops) {
  return ops.filter(({ op, path, value }) => op === 'set' && path[4] === 'tools' && value !== false && value !== 'none')
}

function checkSupply(view, restrictions, supply, currentEpoch = supply?.epoch) {
  const failures = []
  const changed = supply?.stable === false ||
    (supply?.epoch !== undefined && currentEpoch !== undefined && supply.epoch !== currentEpoch)
  for (const { path, value } of restrictions) {
    const id = path[3], tool = path[5]
    const saved = view.nested.leaves.get(JSON.stringify(path))
    if (saved && saved.source === view.facts.writeLayer && saved.raw === value) continue
    const status = changed ? 'unknown' : (Object.hasOwn(supply?.status ?? {}, id) ? supply.status[id]?.[tool] : undefined)
    if (status === 'provided' || (status === 'partial' && tool === 'schedule' && value === 'all')) continue
    failures.push({ key: path[1], path, kind: 'invalid', toolStatus: status ?? 'unknown', rawReadable: false, message: 'invalid' })
  }
  if (failures.length) fail('invalid', failures, view.revision)
}

function projection(view) {
  const { nestedIssues, ...info } = fieldInfo(view)
  return { info: { ...info, user: view.user, sources: view.facts.sources, writeLayer: view.facts.writeLayer }, nestedIssues }
}

export class SettingsStateService extends TypertRemoteService {
  constructor(ctx, host) {
    super(ctx, 'asyncToolsSettings', { namespace: 'async-tools-settings' })
    this.host = host
    for (const name of ['state', 'preview', 'save']) {
      Remote(function () {}, { name, private: false, static: false, addInitializer: fn => fn.call(this) })
    }
  }

  snapshot(view, toolStatus) {
    const { settingsState, runtime } = this.host
    const read = settingsState.peekState ? settingsState.peekState() : settingsState.read()
    const degraded = !read.issues.length ? 'none' : read.startupIssues?.length ? 'startup' : 'runtime'
    const { info, nestedIssues } = view ? projection(view) : {}
    const peer = this.ctx.invocation?.peer
    return {
      settings: read.settings, degraded, issues: toClientIssues(read.issues, nestedIssues), toolStatus,
      ...(view && peer?.principal?.kind === 'owner' ? { fixLocations: view.locations } : {}),
      confirmed: runtime?.confirmed() === true,
      ordinaryConfirmed: runtime?.ordinaryConfirmed() === true,
      goalConfirmed: Boolean(runtime && runtime.readGoalSetting() !== 'unknown'),
      revision: view?.revision ?? 0, layerVersion: view?.layerVersion ?? null,
      writable: Boolean(view?.writable && !view.facts.blocked),
      ...(view ? { ...info, base: view.base } : { user: {}, base: {}, sources: {}, writeLayer: null, fields: [], split: false, canClearPresets: false }),
    }
  }

  async state() {
    const toolStatus = await this.host.toolStatus?.() ?? {}
    let view
    try { view = this.host.runtime.view() } catch {}
    return this.snapshot(view, toolStatus)
  }

  async preview(submission) { return this.submit(submission, false) }
  async save(submission) { return this.submit(submission, true) }

  async submit(request, write) {
    const inputIssues = checkRequest(request)
    if (write && inputIssues.length) fail('invalid', toClientIssues(inputIssues))
    const sub = structuredClone(request)
    const { runtime } = this.host
    const restrictions = newRestrictions(sub.ops)
    let plannedFiles, toolStatus, supply
    const check = view => {
      if (!view) reject('conflict')
      const stale = view.revision !== sub.expectedRevision || view.layerVersion !== sub.expectedLayerVersion
      if (!view.writable) reject('save-failed')
      const plan = planEdit(view, sub.ops, (code, ...args) => {
        if (code === 'conflict') fail(code, [], view.revision)
        reject(code, ...args)
      }, stale, sub.expectedLayerVersion)
      checkSupply(view, restrictions, supply ?? { status: toolStatus, stable: true, epoch: undefined },
        write && restrictions.length ? this.host.toolSupplyVersion?.() : undefined)
      if (write && plan.issues.length) fail('invalid', toClientIssues(plan.issues, fieldInfo(plan.after).nestedIssues))
      if (plannedFiles && !equal(plannedFiles, plan.after.files[view.facts.writeLayer])) reject('conflict')
      return plan
    }
    try {
      // Preview and save each obtain a fresh inventory. The editor callback
      // is synchronous, so no asynchronous scope acquisition inside the lock.
      if (restrictions.length && this.host.toolSupply) supply = await this.host.toolSupply()
      else {
        if (write || restrictions.length) toolStatus = await this.host.toolStatus?.() ?? {}
        supply = { status: toolStatus ?? {}, stable: true, epoch: undefined }
      }
      toolStatus = supply.status
      const before = write ? runtime.read() : runtime.view()
      const plan = check(before)
      if (!write) {
        const issues = [...inputIssues, ...plan.issues.filter(issue => !inputIssues.some(old => old.field === issue.field))]
        const { info, nestedIssues } = projection(plan.after)
        const { guidanceLayers, sectionDamage, ...settings } = plan.after.facts.settings
        return { ...info, settings, issues: toClientIssues(issues, nestedIssues) }
      }
      const layer = before.facts.writeLayer
      plannedFiles = plan.after.files[layer]
      const result = await runtime.commit(before, plan, check, reject)
      if (!equal(result.files[layer], plannedFiles)) reject('unconfirmed')
      const saved = this.snapshot(result, toolStatus)
      // Only a verified removal of the active config can reveal another entry in the same file.
      if (plan.position?.remove) saved.removedOverrideFrom = before.layerVersion
      return saved
    } catch (error) {
      if (error instanceof RemoteError) throw error
      reject('save-failed')
    }
  }
}

export function createSettingsStateService(ctx, host) {
  return new SettingsStateService(ctx, host)
}
