/**
 * Optional silent-failure guard (requirement 6.3, design chapter 12).
 *
 * Pure predicate module: callers (the job settlement paths) ask for 0 or 1
 * diagnostic line and append it to the model-visible result. The guard only
 * produces a hint; it never changes the host's sandbox verdict, retries a
 * command, or requests permissions itself.
 *
 * Two signatures:
 *
 * 1. Execution unconfirmed: restricted execution, not escalated, a confined
 *    executor exists, the command uses a capture form, and the settled output
 *    is empty (whitespace-only counts as empty). Only says execution is not
 *    confirmed; never claims the command failed.
 * 2. Explicit restricted refusal: the settled output carries both anchors of a
 *    known denial signature. The original error stays in the result; when an
 *    escalation mode is available for this call, the caller may append the
 *    one-time permission request line.
 */
import {
  namedText,
  silentFailureLine,
  permissionRestrictionLine,
} from './text.js';

/**
 * Anchor pairs for an explicit restricted refusal in settled output.
 * Compared case-insensitively; both anchors of one pair must be present.
 * The first pair is the historic wrapper text; the second is the Windows ACL
 * / .NET file-denial phrasing exposed by the local sandbox provider.
 */
export const DENIAL_ANCHOR_PAIRS = [
  ['failed to run', 'access is denied'],
  ['access to the path', 'is denied'],
  ['无法运行', '拒绝访问'],
];

/**
 * Whether settled output carries an explicit restricted-refusal signature.
 * @param {string} output - settled output text
 * @returns {boolean}
 */
export function hasDenialAnchors(output) {
  const haystack = typeof output === 'string' ? output.toLowerCase() : '';
  return DENIAL_ANCHOR_PAIRS.some(([a, b]) =>
    haystack.includes(a.toLowerCase()) && haystack.includes(b.toLowerCase()));
}

/**
 * Whether a command uses a capture form that can swallow its visible output.
 *
 * Recognised forms: PowerShell `$(...)`, `2>&1`, output redirection `>`/`>>`,
 * variable-assignment capture, and `| Out-Null` (or a standalone `Out-Null`).
 * Ordinary pipelines are excluded: any remaining `|` vetoes the heuristic.
 * `||` is a shell operator rather than a pipeline and is ignored for that veto.
 *
 * @param {string} command - command text
 * @returns {boolean}
 */
export function hasCaptureForm(command) {
  const source = typeof command === 'string' ? command : '';
  if (source.trim() === '') return false;

  let pipeScan = source.replace(/\|\|\s*/g, '  ');
  // `| Out-Null` discards output like a capture; it is the one pipeline form
  // that counts, so remove it before checking for ordinary pipelines.
  const outNull = /\|\s*Out-Null\b/gi;
  const hadOutNull = outNull.test(pipeScan);
  pipeScan = pipeScan.replace(outNull, '  ');
  if (pipeScan.includes('|')) return false;

  if (hadOutNull) return true;
  if (/\bOut-Null\b/i.test(source)) return true;
  if (source.includes('2>&1')) return true;
  if (/\$\(/.test(source)) return true;
  if (/(^|[\r\n;])\s*\$[A-Za-z_][A-Za-z0-9_]*\s*=/.test(source)) return true;
  if (/>/.test(source)) return true;
  return false;
}

/**
 * Produce 0 or 1 silent-failure diagnostic lines.
 *
 * @param {object} p
 * @param {object} [p.proc] - settled process; `proc.sandbox` is set only by a
 *   confined executor and carries `denied`
 * @param {number|null} [p.exitCode] - kept for caller compatibility; the
 *   unconfirmed signature deliberately has no exit-code exception
 * @param {{text: function(): string}} [p.collector] - output collector
 * @param {string} [p.command] - original command text
 * @param {boolean} [p.escalated] - whether this call ran with approved escalation
 * @param {string[]} [p.escalationModes] - escalation modes available in this
 *   composition (empty means no confined executor / no escalation entry)
 * @param {boolean} [p.guard] - current `silentFailureGuard` value
 * @param {string} [p.lang] - current `agentLang`
 * @returns {string[]}
 */
export function silentFailureNotes(p) {
  if (p.guard !== true) return [];

  const proc = p.proc ?? {};
  // Explicit host verdicts already have their own outcome and retry policy.
  if (proc.sandbox?.runnerFailed) return [];
  const restrictedNotDenied = proc.sandbox !== undefined && !proc.sandbox.denied;
  const output = typeof p.collector?.text === 'function' ? p.collector.text() : '';
  const modes = Array.isArray(p.escalationModes) ? p.escalationModes : [];
  const lang = p.lang === 'zh' ? 'zh' : 'en';

  if (
    hasCaptureForm(p.command)
    && output.trim() === ''
    && restrictedNotDenied
    && p.escalated !== true
    && modes.length > 0
  ) {
    return [silentFailureLine(lang)];
  }

  if ((proc.sandbox?.denied || (p.exitCode ?? proc.exitCode) !== 0) && hasDenialAnchors(output)) {
    const line = permissionRestrictionLine(lang);
    if (!proc.sandbox?.denied && modes.length > 0 && p.escalated !== true && p.retryAvailable === true) {
      // The permission request guidance is only attached when this call can
      // actually offer a one-time escalation; the original error is retained.
      const requestGuidance = namedText(lang, 'job.retryRequest');
      return [line, requestGuidance];
    }
    return [line];
  }

  return [];
}
