import React, { useEffect, useState } from 'react'
import { Button, Checkbox, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { t as agentText } from '../../lib/i18n.js'
import { guidanceItems } from '../../lib/options.js'
import { activePresets, removePreset, renamePreset, updatePreset } from './draft.js'

export function usePresets(ctx, needed) {
  const [rows, setRows] = useState([])
  const [status, setStatus] = useState('loading')
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (!needed) return
    let active = true
    setStatus('loading')
    ctx.remote.agentPresets.list().then(result => {
      if (!active) return
      if (!result.ok) return setStatus('rosterError')
      const available = result.value.presets.filter(row => !row.broken)
      setRows(available)
      setStatus(available.length ? null : 'empty')
    }).catch(() => { if (active) setStatus('rosterError') })
    return () => { active = false }
  }, [ctx, needed, version])
  return { rows, status, refresh: () => setVersion(v => v + 1) }
}

function presetName({ id, name }, t) {
  const builtIn = ['standard', 'cordis', 'chat', 'minimal', 'ptc'].includes(id)
  return name || (builtIn ? t('settings.' + id) : id)
}

const fullName = (id, name) => name === id ? id : `${name} (${id})`

export function Modes({ t, id, label, value, onChange, perPreset = false }) {
  const modes = perPreset ? ['all', 'custom'] : ['off', 'all', 'perPreset']
  const labels = perPreset ? ['allItems', 'custom'] : ['off', 'all', id === 'ask' ? 'askByPreset' : 'tokenByPreset']
  return <SegmentedControl className="aat-modes" id={'aat-' + id} label={label}
    options={modes.map((mode, i) => ({ value: mode, label: t('settings.' + labels[i]) }))}
    value={value} onChange={onChange} />
}

function SelectionBar({ t, ids, count, onChange, refresh }) {
  return <div className="aat-row">
    <span>{t(refresh ? 'settings.selectPresets' : 'settings.selected', { count, total: ids.length })}</span>
    <div className="aat-actions">
      <Button size="sm" disabled={count === ids.length} onClick={() => onChange(ids)}>{t('settings.selectAll')}</Button>
      <Button size="sm" disabled={!count} onClick={() => onChange([])}>{t('settings.clear')}</Button>
      {refresh && <Button size="sm" onClick={refresh}>{t('settings.refresh')}</Button>}
    </div>
  </div>
}

function Guidance({ t, agentLang, items, onChange }) {
  return <>
    <SelectionBar t={t} ids={guidanceItems} count={items.length} onChange={onChange} />
    <div className="aat-choices">
      {guidanceItems.map(id => {
        const label = t('guide.' + id)
        const original = agentText(agentLang, 'guide.' + id)
        const title = label === original ? label : `${label}\n${original}`
        return <Checkbox key={id} label={label} title={title} checked={items.includes(id)}
          onChange={checked => onChange(checked ? [...items, id] : items.filter(v => v !== id))} />
      })}
    </div>
  </>
}

export function PresetOptions({ t, roster, policy, agentLang, onChange, ask = false }) {
  const { status, rows, refresh } = roster
  const options = new Map(rows.map(row => [row.id, presetName(row, t)]))
  const message = status && <p role="status">{t('settings.' + status)}</p>
  if (ask) {
    const selected = new Set(policy.presets)
    for (const id of selected) if (!options.has(id)) options.set(id, id)
    const change = presets => onChange({ ...policy, presets })
    return <div className="aat-inset">
      <SelectionBar t={t} ids={[...options.keys()]} count={selected.size} refresh={refresh} onChange={change} />
      {message}
      <div className="aat-pills">
        {[...options].map(([id, name]) => {
          const enabled = selected.has(id)
          return <button key={id} type="button" className="aat-pill" aria-pressed={enabled} title={fullName(id, name)}
            onClick={() => change(enabled ? policy.presets.filter(v => v !== id) : [...selected, id])}>
            {enabled && <span aria-hidden="true">✓</span>}<span>{name}</span>
          </button>
        })}
      </div>
    </div>
  }

  const active = activePresets(policy.presets)
  const rules = Object.entries(active)
  const next = rows.find(row => !Object.hasOwn(active, row.id))
  return <>
    <div className="aat-row">
      <span>{t('settings.ruleCount', { count: rules.length })}</span>
      <div className="aat-actions">
        <Button size="sm" variant="outline" disabled={!next}
          onClick={() => onChange(updatePreset(policy, next.id, { mode: 'all', items: [] }))}>{t('settings.addPreset')}</Button>
        <Button size="sm" onClick={refresh}>{t('settings.refresh')}</Button>
      </div>
    </div>
    {message || (!rules.length && <p className="aat-note">{t('settings.noRules')}</p>)}
    {rules.map(([id, { mode, items = [] }], index) => {
      const set = patch => onChange(updatePreset(policy, id, patch))
      return <div className="aat-inset" key={index}>
        <div className="aat-rule">
          <select value={id} aria-label={t('settings.rulePreset')} title={fullName(id, options.get(id) ?? id)}
            onChange={event => onChange(renamePreset(policy, id, event.target.value))}>
            {!options.has(id) && <option value={id}>{id}</option>}
            {[...options].map(([value, name]) => <option key={value} value={value}
              disabled={id !== value && Object.hasOwn(active, value)}>{fullName(value, name)}</option>)}
          </select>
          <Modes t={t} id={'token-' + id} label={id} perPreset value={mode} onChange={mode => set({ mode })} />
          <Button className="aat-delete" size="sm" onClick={() => onChange(removePreset(policy, id))}>{t('settings.removePreset')}</Button>
        </div>
        <div role="tabpanel" id={`aat-token-${id}-${mode}-panel`} aria-labelledby={`aat-token-${id}-${mode}`}>
          {mode === 'custom' && <div className="aat-custom">
            <Guidance t={t} agentLang={agentLang} items={items} onChange={items => set({ items })} />
          </div>}
        </div>
      </div>
    })}
  </>
}
