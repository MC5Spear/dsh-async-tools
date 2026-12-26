import React, { useEffect, useState } from 'react'
import { Button, Checkbox, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { guidanceItems } from '../../lib/options.js'
import { updatePreset } from './draft.js'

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

function rowLabel(row, t) {
  const builtIn = ['standard', 'cordis', 'chat', 'minimal', 'ptc'].includes(row.id)
  const name = row.name ?? (builtIn ? t('settings.' + row.id) : row.id)
  return name === row.id ? name : <>{name} <code>{row.id}</code></>
}

export function Modes({ t, id, label, value, onChange, perPreset = false }) {
  const modes = perPreset ? ['off', 'all', 'custom'] : ['off', 'all', 'perPreset']
  const labels = perPreset ? ['off', 'allItems', 'custom'] : ['off', 'all', id === 'ask' ? 'askByPreset' : 'tokenByPreset']
  return <SegmentedControl className="aat-modes" id={'aat-' + id} label={label}
    options={modes.map((mode, i) => ({ value: mode, label: t('settings.' + labels[i]) }))}
    value={value} onChange={onChange} />
}

function Selection({ t, options, selected, onChange, children, refresh }) {
  const changes = (id, checked) => checked ? [...selected, id] : selected.filter(v => v !== id)
  return <>
    <div className="aat-row">
      <span>{children}</span>
      <div className="aat-actions">
        <Button size="sm" disabled={!options.length} onClick={() => onChange(options.map(o => o.id))}>{t('settings.selectAll')}</Button>
        <Button size="sm" disabled={!selected.length} onClick={() => onChange([])}>{t('settings.clear')}</Button>
        {refresh && <Button size="sm" onClick={refresh}>{t('settings.refresh')}</Button>}
      </div>
    </div>
    <div className="aat-choices">
      {options.map(({ id, label }) => <Checkbox key={id} label={label}
        checked={selected.includes(id)} onChange={checked => onChange(changes(id, checked))} />)}
    </div>
  </>
}

export function PresetOptions({ t, roster, policy, onChange, ask = false }) {
  const { status, rows, refresh } = roster
  const options = rows.map(row => ({ id: row.id, label: rowLabel(row, t) }))
  const message = status && <span role="status">{t('settings.' + status)}</span>
  if (ask) return <div className="aat-inset">
    <Selection t={t} options={options} selected={policy.presets} refresh={refresh}
      onChange={presets => onChange({ ...policy, presets })}>
      {message || t('settings.selectPresets')}
    </Selection>
  </div>
  return <>
    <div className="aat-row">
      {message || t('settings.chooseGuidance')}
      <Button size="sm" onClick={refresh}>{t('settings.refresh')}</Button>
    </div>
    {options.map(({ id, label }) => {
      const { mode = 'off', items = [] } = policy.presets[id] ?? {}
      const set = patch => onChange(updatePreset(policy, id, patch))
      return <div className="aat-inset" key={id}>
        <div className="aat-row">
          <span>{label}</span>
          <Modes t={t} id={'token-' + id} label={id} perPreset value={mode} onChange={mode => set({ mode })} />
        </div>
        {mode === 'custom' && <div className="aat-custom" role="tabpanel" id={'aat-token-' + id + '-custom-panel'}>
          <Selection t={t} options={guidanceItems.map(id => ({ id, label: t('guide.' + id) }))}
            selected={items} onChange={items => set({ items })}>
            {t('settings.selected', { count: items.length, total: guidanceItems.length })}
          </Selection>
        </div>}
      </div>
    })}
  </>
}
