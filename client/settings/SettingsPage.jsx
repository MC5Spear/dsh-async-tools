import React, { useState, useSyncExternalStore } from 'react'
import { Button, Input, SettingsForm, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { defaults } from '../../lib/options.js'
import { useText } from '../i18n.js'
import { askFields, bounds, prepareDraft, runFields } from './draft.js'
import { Modes, PresetOptions, usePresets } from './PresetOptions.jsx'
import './settings.css'

function Info({ label }) {
  return <Tooltip label={label} portal openOnClick side="bottom" maxWidth={280}>
    <button type="button" className="aat-info" aria-label={label}>i</button>
  </Tooltip>
}

function Numbers({ fields, model }) {
  const { t, values, edit, invalid } = model
  return <div className="aat-numbers">
    {fields.map(key => {
      const [min, max] = bounds(key, values)
      const id = 'aat-' + key
      const tooltip = key === 'askTimeoutSec' || key === 'askAutoExtendSec'
      return <div className="aat-field" key={key}>
        <div className="aat-label">
          <label htmlFor={id}>{t('settings.' + key)}</label>
          {tooltip && <Info label={t('settings.' + key + 'Hint')} />}
        </div>
        <Input type="number" id={id} value={values[key]} min={min} max={max}
          step={key === 'maxResultChars' ? 1 : 'any'} aria-invalid={!!invalid[key]}
          aria-describedby={invalid[key] ? id + '-error' : undefined}
          onChange={e => edit(key, e.target.value)} />
        {invalid[key] ? <span className="aat-error" id={id + '-error'}>
          {t(key === 'maxResultChars' ? 'settings.integer' : 'settings.range', { min, max })}
        </span> : runFields.includes(key) && <p>{t('settings.' + key + 'Hint')}</p>}
      </div>
    })}
  </div>
}

function Policy({ model, ask = false }) {
  const { t, values, edit, roster } = model
  const key = ask ? 'askTakeover' : 'tokenOptimization'
  const id = ask ? 'ask' : 'token'
  const policy = values[key]
  const title = t('settings.' + key)
  return <section>
    <div className="aat-row aat-heading">
      <div>
        <h3>{title}</h3>
        <p>{t('settings.' + key + 'Hint')}{!ask && <>
          <a href="https://github.com/LarryE135/dsh-flash-presets" target="_blank" rel="noreferrer">dsh-flash-presets</a>
          {t('settings.tokenOptimizationMore')}
        </>}</p>
      </div>
      <Modes t={t} id={id} label={title} value={policy.mode} onChange={mode => edit(key, { ...policy, mode })} />
    </div>
    <div className="aat-policy" role="tabpanel" id={'aat-' + id + '-' + policy.mode + '-panel'}>
      {ask && policy.mode === 'off' && <p className="aat-note">{t('settings.offHint', { seconds: values.askTimeoutSec })}</p>}
      {policy.mode === 'perPreset' && <PresetOptions t={t} roster={roster} ask={ask}
        policy={policy} agentLang={values.agentLang} onChange={next => edit(key, next)} />}
      {ask && policy.mode !== 'off' && <Numbers fields={askFields} model={model} />}
    </div>
  </section>
}

function Cards({ model }) {
  const { t, values, edit } = model
  return <>
    <h2>{t('settings.common')}</h2>
    <div className="aat-card">
      <Policy model={model} ask />
      <Policy model={model} />
      <section className="aat-goal">
        <div>
          <h3>{t('settings.agentManageGoal')}</h3>
          <p>{t('settings.goalHint')}</p>
        </div>
        <Switch label={t('settings.agentManageGoal')} checked={values.agentManageGoal}
          onChange={checked => edit('agentManageGoal', checked)} />
      </section>
    </div>
    <h2>{t('settings.commandsAndLanguages')}</h2>
    <div className="aat-card">
      <section>
        <h3>{t('settings.commands')} <Info label={t('settings.commandsHint')} /></h3>
        <Numbers fields={runFields} model={model} />
      </section>
      <section>
        <h3>{t('settings.languages')}</h3>
        <div className="aat-languages">
          {['uiLang', 'agentLang'].map(key => <label key={key} className="aat-field">
            {t('settings.' + key)}
            <select value={values[key]} onChange={e => edit(key, e.target.value)}>
              {key === 'uiLang' && <option value="auto">{t('settings.auto')}</option>}
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </label>)}
        </div>
      </section>
    </div>
  </>
}

function SettingsPage({ ctx, form }) {
  const snapshot = useSyncExternalStore(fn => form.subscribe(fn), () => form.getSnapshot())
  const [edits, setEdits] = useState({})
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const saved = { ...defaults, ...snapshot.value }
  const { values, invalid, changes } = prepareDraft(saved, edits)
  const t = useText(ctx, values.uiLang)
  const roster = usePresets(ctx, [values.askTakeover, values.tokenOptimization].some(p => p.mode === 'perPreset'))
  const dirty = changes.length > 0 || Object.keys(invalid).length > 0
  const state = { available: snapshot.status === 'ready', writable: snapshot.writable,
    dirty, invalid: !snapshot.writable || Object.keys(invalid).length > 0, saving, failed }
  const labels = Object.fromEntries(['unavailable', 'readOnly', 'saveFailed', 'save', 'saving']
    .map(k => [k, t('settings.' + k)]))
  if (snapshot.status === 'loading') labels.unavailable = t('settings.loading')

  function edit(key, value) {
    setFailed(false)
    const next = { ...edits, [key]: value }
    if (key === 'askTakeover' && value.mode === 'off') {
      for (const field of askFields) if (invalid[field]) delete next[field]
    }
    setEdits(next)
  }
  function discard() {
    setEdits({})
    setFailed(false)
  }
  async function save() {
    setSaving(true)
    try {
      if (await form.mutate(changes, snapshot.revision)) discard()
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }
  return <div className="aat-settings" data-dirty={dirty}>
    <SettingsForm state={state} onSave={save} onDiscard={discard} labels={labels}>
      <fieldset disabled={!state.writable || saving}>
        <Cards model={{ t, values, edit, roster, invalid }} />
      </fieldset>
      {dirty && <div className="aat-draft">
        <span>{t('settings.unsaved')}</span>
        <Button variant="outline" size="sm" disabled={saving} onClick={discard}>{t('settings.discard')}</Button>
      </div>}
    </SettingsForm>
  </div>
}

export function installSettings(ctx) {
  const form = ctx.configForms.get('async-tools-host')
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: 'dsh-async-tools',
  }, () => <SettingsPage ctx={ctx} form={form} />))
}
