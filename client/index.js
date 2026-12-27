import { installSettings } from './settings/SettingsPage.jsx'
import { installAskUI } from './ask/index.jsx'
import { installCompletionCard } from './chat/CompletionCard.jsx'
import { installRunRow } from './chat/RunRow.jsx'
import { installWaitRow } from './chat/WaitRow.jsx'
import { registerText } from './i18n.js'

export const inject = ['slots', 'locale', 'configForms', 'uiConversation', 'remote', 'remote:agentPresets']

export async function apply(ctx) {
  registerText(ctx)
  installSettings(ctx)
  installCompletionCard(ctx)
  installRunRow(ctx)
  installWaitRow(ctx)
  await installAskUI(ctx)
}
