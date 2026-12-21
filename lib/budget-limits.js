/** Field bounds shared by validation, RPC handlers and parity checks. */
import { LIMITS } from './config.js'

export const MS_FIELD_LIMIT = LIMITS.duration.max
export const RESULT_CHARS_LIMIT = LIMITS.maxResultChars.max
export const ASK_TIMEOUT_LIMIT = LIMITS.askTimeoutMs.max

export const FIELD_MAX = Object.freeze({
  defaultYieldMs: MS_FIELD_LIMIT,
  minYieldMs: MS_FIELD_LIMIT,
  maxYieldMs: MS_FIELD_LIMIT,
  defaultWaitMs: MS_FIELD_LIMIT,
  minWaitMs: MS_FIELD_LIMIT,
  maxWaitMs: MS_FIELD_LIMIT,
  pollIntervalMs: MS_FIELD_LIMIT,
  maxResultChars: RESULT_CHARS_LIMIT,
  askTimeoutMs: ASK_TIMEOUT_LIMIT,
  askExtendMs: MS_FIELD_LIMIT,
  askAutoExtendMs: MS_FIELD_LIMIT,
})

export const FIELD_MIN = Object.freeze({
  defaultYieldMs: 1,
  minYieldMs: 1,
  maxYieldMs: 1,
  defaultWaitMs: 1,
  minWaitMs: 1,
  maxWaitMs: 1,
  pollIntervalMs: 1,
  maxResultChars: 1,
  askTimeoutMs: 10000,
  askExtendMs: 1,
  askAutoExtendMs: 1,
})

export const CHAIN_INEQUALITIES = Object.freeze([
  ['minYieldMs', 'defaultYieldMs', 'maxYieldMs'],
  ['minWaitMs', 'defaultWaitMs', 'maxWaitMs'],
  ['pollIntervalMs', 'maxWaitMs'],
])
