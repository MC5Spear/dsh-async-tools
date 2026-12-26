export const defaults = {
  askTakeover: { mode: 'off', presets: [] },
  askTimeoutSec: 180,
  askExtendSec: 180,
  askAutoExtendSec: 180,
  defaultYieldSec: 20,
  maxWaitSec: 600,
  maxResultChars: 12000,
  tokenOptimization: { mode: 'off', presets: {} },
  agentManageGoal: false,
  uiLang: 'auto',
  agentLang: 'en',
}

export const ranges = {
  askTimeoutSec: [10, 600],
  askExtendSec: [10, 3600],
  askAutoExtendSec: [0, 3600],
  defaultYieldSec: [1, 3600],
  maxWaitSec: [5, 3600],
  maxResultChars: [500, 200000],
}

export const guidanceItems = [
  'reassessEffort', 'checkKeyFact', 'deliverableFirst', 'verifyBeforeDelivery',
  'reuseVerification', 'inspectFiles', 'groupIndependent', 'focusLongResults',
  'targetedEdits', 'stayInScope', 'delegateClearly', 'tryDifferentApproach',
]
