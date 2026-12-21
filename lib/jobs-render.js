/** Shared job/process helpers and job-result rendering. */
import {
  exitCodeLine, jobNoOutputLine, jobOmittedLine, jobLine, jobDeferredLine,
  outputLostLine, signalLine, spillPathLine, spillOverflowLine, charLimitLine,
  jobReadingLine, jobFetchFailedLine, workflowTitle, text,
  jobNotStartedLine, jobOutcomeUnknownLine,
  remainingBudgetLine, sliceOmittedRangeLine, hostPreambleNoiseLine,
} from './text.js'
const MAX_SPILL_TOTAL = 2000
export const WORKFLOW_JOB_KIND = 'workflow'

/** Outcome lines for a job, emitted once after its status line (5.7.9 row 1–2, 5.7.11 row 4 and 9). */
export function jobOutcomeLines(lang, job, command = job?.kind !== WORKFLOW_JOB_KIND) {
  if (!job || typeof job !== 'object') return []
  const detail = typeof job.detail === 'string' ? job.detail : ''
  const lines = []
  if (Number.isInteger(job.exitCode) && job.exitCode !== 0) lines.push(exitCodeLine(lang, job.exitCode))
  const { signal } = jobDetails(job)
  if (signal) lines.push(signalLine(lang, signal))
  if (/^not started(?:;|$)/.test(detail)) lines.push(jobNotStartedLine(lang))
  else if (command && (/^outcome unknown(?:;|$)/.test(detail) ||
    (['completed', 'failed'].includes(job.status) && job.exitCode == null && !detail))) lines.push(jobOutcomeUnknownLine(lang))
  return lines
}

export function ringDelta(chunks, lang = 'en', opts = {}) {
  const visible = chunks.filter(c => c.channel !== 'log')
  const out = visible.filter(c => c.channel !== 'stderr').map(c => c.text).join('')
  const err = visible.filter(c => c.channel === 'stderr').map(c => c.text).join('')
  const separator = out.length > 0 && !out.endsWith('\n') ? '\n' : ''
  if (!(opts.hostPreambleNoise && err.length > 0)) return out + (err.length > 0 ? `${separator}[stderr]\n${err}` : '')
  const filtered = filterHostPreamble(err)
  if (filtered === null) return out + `${separator}[stderr]\n${err}`
  const noise = hostPreambleNoiseLine(lang)
  const own = filtered.trim().length > 0
  if (own) {
    const section = `[stderr]\n${filtered}`
    return `${out}${out.length > 0 && !out.endsWith('\n') ? '\n' : ''}${section}${filtered.endsWith('\n') ? '' : '\n'}${noise}`
  }
  return out
}

// The host prepends this exact preamble to every command argv (dsh-pwsh-local
// src/index.ts:48,198–199; dsh-pwsh-sandbox confine keeps it). In Constrained
// Language Mode the two statements each raise a "Cannot create type" error on
// stderr before the command's own output. The model-facing text may replace
// that exact pair with one explanatory line; the raw stderr and the silent
// failure guard keep the original text.
const FIRST_PREAMBLE_STATEMENT = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); '
const SECOND_PREAMBLE_STATEMENT = '$OutputEncoding = [System.Text.UTF8Encoding]::new($false); '
const HOST_PREAMBLE = FIRST_PREAMBLE_STATEMENT + SECOND_PREAMBLE_STATEMENT
// Character ranges are 1-based offsets in line 1. Each statement's range covers
// exactly its own text, so the second range starts at the first character after
// the first statement. `token` identifies the statement inside an error record;
// PowerShell may fold the echoed source line, so the full text is not required.
const PREAMBLE_STATEMENTS = [
  { token: '[Console]::OutputEncoding = ', from: 1, to: FIRST_PREAMBLE_STATEMENT.length },
  { token: '$OutputEncoding = ', from: FIRST_PREAMBLE_STATEMENT.length + 1, to: HOST_PREAMBLE.length },
]
const CLM_SENTENCE = 'Cannot create type. Only core types are supported in this language mode.'
// PowerShell 5.1 default error view (the form a read-only session actually
// writes; Windows line endings are CRLF):
//   <message>
//   At line:1 char:N
//   + <statement text, folded with " ..." when too long for the console>
//   + ~~~~
//       + CategoryInfo : ...
//       + FullyQualifiedErrorId : ...
//   <blank line>
// Some builds echo "<statement text> : <message>" on the first line instead;
// both start with either the message or the first statement.
// PowerShell 7 concise view:
//   Line |
//       N | <statement text>
//         |  ~~~~
//         | <message>
//   <blank line>

/** Find the end (exclusive, including its trailing newline) of an error record
 * starting at `start`: the first blank line after the record's own lines,
 * which is how PowerShell separates consecutive error records in both the 5.1
 * default and the 7 concise views. Blank lines end with CRLF on Windows, so
 * both line endings must match. Without a blank line the rest is one record. */
function errorRecordEnd(stderr, start) {
  const rest = stderr.slice(start)
  const nl = rest.indexOf('\n')
  if (nl < 0) return stderr.length
  const blank = /\r?\n[ \t]*\r?\n/.exec(rest.slice(nl))
  return blank ? start + nl + blank.index + blank[0].length : stderr.length
}

/** Split a record into lines with the CR of CRLF removed; callers compare
 * line content and columns, not the original byte offsets. */
function recordLines(record) {
  return record.split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line)
}
function lastNonBlank(lines) {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].trim() !== '') return lines[i]
  return ''
}

/**
 * The error position (1-based character in line 1) marked by a PowerShell 7
 * concise-view error record: "Line |" header, numbered source line `N | text`,
 * marker line under it, then the message line `| <message>`. The column is the
 * offset of the first `~` minus the offset of the source text start (`N | `),
 * plus 1.
 */
function rawPosition(lines, header) {
  const sourceLine = lines[header + 1] ?? ''
  const markerLine = lines[header + 2] ?? ''
  const sourceBar = sourceLine.indexOf('|')
  const markerAt = markerLine.indexOf('~')
  if (sourceBar < 0 || markerAt < 0) return -1
  // The source text starts two columns after the numbered line's bar ("N | "),
  // so the marker's first "~" column relative to that start is the 1-based
  // character position in the source line.
  const textStart = sourceBar + 2
  return markerAt - textStart + 1
}

/**
 * Whether stderr begins with exactly the two Constrained Language Mode errors
 * about the host encoding preamble; returns the command's own stderr that
 * follows them (or ''). Returns null when the signature does not match, in
 * which case callers keep the text unchanged.
 * Signature: the first two error records at the start of stderr, in the 5.1
 * default view (message first, or an older echo-first form) or the 7 concise
 * view, each carrying exactly one CLM_SENTENCE, that record's statement marker
 * (the folded `+ <source line>` echo or the numbered PS7 source line), the
 * view's usual trailing line, and a position inside that statement's range.
 */
export function filterHostPreamble(stderr) {
  if (typeof stderr !== 'string' || stderr.length === 0) return null
  const firstSentence = stderr.indexOf(CLM_SENTENCE)
  if (firstSentence < 0) return null
  const secondSentence = stderr.indexOf(CLM_SENTENCE, firstSentence + CLM_SENTENCE.length)
  if (secondSentence < 0) return null
  if (stderr.indexOf(CLM_SENTENCE, secondSentence + CLM_SENTENCE.length) >= 0) return null
  // The sentence at the start of a record's message line; in the PS7 concise
  // view the record starts a few lines earlier at its "Line |" header.
  const sentenceLineStart = stderr.lastIndexOf('\n', secondSentence - 1) + 1
  const messagePrefix = stderr.slice(sentenceLineStart, secondSentence)
  let secondStart = sentenceLineStart
  {
    if (/^[ \t]*\|[ \t]*$/.test(messagePrefix)) {
      // PS7 concise view: the message line "     | <sentence>" belongs to the
      // record whose "Line |" header sits above, with no blank line between.
      let pos = sentenceLineStart
      while (pos > 0) {
        const prevNl = stderr.lastIndexOf('\n', pos - 2)
        const start = prevNl + 1
        const line = stderr.slice(start, pos - 1)
        if (/^Line \|\s*$/.test(line)) { secondStart = start; break }
        if (line.trim() === '') break
        pos = start
        if (prevNl < 0) break
      }
    } else if (sentenceLineStart > 0) {
      // Some 5.1 builds echo the statement on the line just before the message
      // sentence line; that echo is the record start. The sampled form starts
      // the record with the message sentence itself, so this branch does not
      // move the start there.
      const prevStart = sentenceLineStart > 1 ? stderr.lastIndexOf('\n', sentenceLineStart - 2) + 1 : 0
      if (stderr.slice(prevStart, sentenceLineStart).includes('OutputEncoding')) secondStart = prevStart
    }
  }
  const firstEnd = errorRecordEnd(stderr, 0)
  const firstRecord = stderr.slice(0, firstEnd)
  const secondEnd = secondStart < stderr.length ? errorRecordEnd(stderr, secondStart) : stderr.length
  const secondRecord = stderr.slice(secondStart, secondEnd)
  // The pair must be the first two records: each carries one CLM sentence, in
  // order, and stderr begins with the first record.
  if (!firstRecord.includes(CLM_SENTENCE) || !secondRecord.includes(CLM_SENTENCE)) return null
  if (firstRecord.indexOf(CLM_SENTENCE) !== firstSentence) return null
  if (secondRecord.indexOf(CLM_SENTENCE) !== secondSentence - secondStart) return null
  // The first line in each record must begin that record (not text from another
  // command's stderr), and a line of the record must carry that statement's
  // own encoding text: 5.1 echoes the statement on a "+ <source line>" line
  // (folded with " ..." when it does not fit the console), 7 concise shows it
  // on the numbered source line under "Line |". The record's last content line
  // must be the view's usual tail; that prevents a record boundary that runs
  // past the noise from swallowing the command's own stderr.
  const recordView = (record, statement) => {
    const lines = recordLines(record)
    const first = lines[0] ?? ''
    if (/^Line \|\s*$/.test(first)) {
      const source = lines.some(line => /^\s*\d+\s*\|\s*/.test(line) && line.includes(statement.token))
      return source && lastNonBlank(lines).includes(CLM_SENTENCE) ? 'concise' : null
    }
    const startsRecord = first.trim() === CLM_SENTENCE || first.startsWith('[Console]::OutputEncoding = ')
    const echo = lines.some(line => /^\s*\+\s/.test(line) && line.includes(statement.token))
    return startsRecord && echo && /^\s*\+ FullyQualifiedErrorId\s*:/.test(lastNonBlank(lines)) ? 'default' : null
  }
  const firstView = recordView(firstRecord, PREAMBLE_STATEMENTS[0])
  const secondView = recordView(secondRecord, PREAMBLE_STATEMENTS[1])
  if (!firstView || !secondView) return null
  // Position references: one per record, landing in that statement's range.
  // 5.1 default view: "At line:1 char:N" (N is 1-based within the statement's
  // preamble text). 7 concise view: no At line line, the "~" marker sits under
  // the statement's text.
  for (const [record, statement] of [[firstRecord, PREAMBLE_STATEMENTS[0]], [secondRecord, PREAMBLE_STATEMENTS[1]]]) {
    const positions = [...record.matchAll(/At line:(\d+) char:(\d+)/g)].map(m => ({ line: Number(m[1]), char: Number(m[2]) }))
    if (positions.length > 0) {
      if (positions.length !== 1) return null
      const pos = positions[0]
      if (pos.line !== 1 || pos.char < statement.from || pos.char > statement.to) return null
    } else {
      // PS7 concise: the "Line |" header followed by the source line, the "~"
      // marker line and the message line; the marker's first column (1-based
      // within the source text) is the error position.
      const lines = recordLines(record)
      const header = lines.findIndex(l => /^Line \|\s*$/.test(l))
      if (header < 0) return null
      const statementLine = lines[header + 1] ?? ''
      if (!statementLine.includes(statement.token)) return null
      const col = rawPosition(lines, header)
      if (col < 0) return null
      if (col < statement.from || col > statement.to) return null
    }
  }
  const end = secondEnd
  const remainder = stderr.slice(end)
  // A pair followed by another CLM sentence is not just the preamble noise.
  if (remainder.includes(CLM_SENTENCE)) return null
  return remainder
}

export function splitsPair(text, at) {
  return /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at])
}

// Only request the windows around the two cuts, not a copy of the whole result.
export function splitBounds(length, limit, read) {
  const keep = limit < 6 ? limit : limit - 3
  const headRoom = limit < 6 ? keep : Math.ceil(keep / 2)
  const tailRoom = keep - headRoom
  const head = alignCut(read(0, headRoom + 1), 0, headRoom)
  const tail = tailRoom ? length - tailRoom - 1 + alignTailStart(read(length - tailRoom - 1, length), 1, tailRoom) : length
  return [head, tail]
}

export function middleTruncate(text, limit) {
  if (text.length <= limit) return { text, omitted: 0 }
  if (limit <= 0) return { text: '', omitted: text.length }
  const [head, tail] = splitBounds(text.length, limit, (a, b) => text.slice(a, b))
  return { text: text.slice(0, head) + (tail < text.length ? '\n…\n' + text.slice(tail) : ''), omitted: tail - head }
}

/**
 * Line-aligned cut: move `cut` back to after the last newline in [from, cut)
 * when that still delivers at least half of [from, cut); otherwise keep the
 * character cut. Returns `cut` unchanged when no newline qualifies.
 */
export function alignCut(text, from, cut) {
  if (cut <= from) return cut
  if (splitsPair(text, cut)) cut--
  const last = text.lastIndexOf('\n', cut - 1)
  if (last < from) return cut
  const aligned = last + 1
  return aligned - from >= Math.ceil((cut - from) / 2) ? aligned : cut
}

/** Move a tail start forward to after the first newline in [tail, tail + span)
 * when the tail still keeps at least half of its budget. */
export function alignTailStart(text, tail, span) {
  if (span <= 0) return tail
  if (splitsPair(text, tail)) { tail++; span-- }
  const first = text.indexOf('\n', tail)
  if (first < 0 || first >= tail + span) return tail
  const moved = first + 1
  return tail + span - moved >= Math.ceil(span / 2) ? moved : tail
}
/** Render spilled output paths within a bounded note budget. */
export function spillLines(lang, spillPaths) {
  if (!Array.isArray(spillPaths) || spillPaths.length === 0) return []
  const lines = []
  let used = 0
  for (let i = 0; i < spillPaths.length; i++) {
    const path = String(spillPaths[i])
    const line = spillPathLine(lang, path)
    if (used + line.length > MAX_SPILL_TOTAL && lines.length > 0) {
      lines.push(spillOverflowLine(lang, spillPaths.length, lines.length))
      return lines
    }
    lines.push(line)
    used += line.length
  }
  return lines
}

/**
 * Render one consumed job read into model-facing lines plus structured facts.
 * @param {string} lang
 * @param {string} jobId
 * @param {object} read - jobs.read result
 * @param {object} settings - effective settings (maxResultChars, etc.)
 * @param {object} [opts] - {includeStatus, limit, headerLines, includeSpill, firstWait}
 */
function resultTextOf(result) {
  if (result === undefined) return ''
  if (typeof result === 'string') return result
  if (result === null) return 'null'
  try { return JSON.stringify(result, null, 2) } catch { return String(result) }
}

export function outputWasLost(read) {
  return read?.lossy === true || read?.chunks?.some(chunk => chunk.channel !== 'log' && chunk.gapBefore === true) === true
}

// Provider detail is not necessarily a short status line. Keep the bounded
// outcome and host sandbox markers separate from pageable diagnostic text.
export function jobDetails(job, noteLimit = 200) {
  const detail = typeof job.detail === 'string' ? job.detail : ''
  let rest = detail.replace(/^(?:not started|outcome unknown)(?:; |$)/, '')
  const signal = job.status === 'killed' ? /^signal:\s*([^;\s]+)/.exec(rest)?.[1] : undefined
  if (job.status === 'killed') {
    if (signal) rest = rest.replace(/^signal:\s*[^;\s]+(?:; )?/, '')
    else rest = rest.replace(/^killed before exit(?:; |$)/, '')
  } else if (job.status === 'completed' || job.status === 'failed') {
    if (Number.isInteger(job.exitCode)) {
      const prefix = `exit code: ${job.exitCode}`
      rest = rest === prefix ? '' : rest.startsWith(`${prefix}; `) ? rest.slice(prefix.length + 2) : rest
    }
  }
  const markers = []
  if (['completed', 'failed', 'killed'].includes(job.status)) {
    while (rest.startsWith('[sandbox: ')) {
      const close = rest.indexOf(']')
      if (close < 0 || close >= noteLimit || markers.length >= 2) break
      markers.push(rest.slice(0, close + 1))
      rest = rest.slice(close + 1).replace(/^(?:; | )/, '')
    }
  }
  let extra = ''
  if (['completed', 'failed', 'killed'].includes(job.status)) extra = rest
  const long = (signal?.length ?? 0) > noteLimit / 2 || extra.length > noteLimit
  const longSignalled = (signal?.length ?? 0) > noteLimit / 2
  return {
    signal: (signal?.length ?? 0) <= noteLimit / 2 ? signal : undefined,
    markers,
    short: long ? '' : extra,
    payload: long ? (longSignalled ? detail : extra) : '',
  }
}

export function renderJobRead(lang, jobId, read, settings, opts = {}) {
  const job = read?.job ?? {}
  const maxChars = typeof opts.limit === 'number'
    ? opts.limit
    : (typeof settings?.maxResultChars === 'number' ? settings.maxResultChars : 12000)
  const ring = ringDelta(read?.chunks ?? [], lang, { hostPreambleNoise: true })
  const resultText = resultTextOf(read?.result)
  const separator = ring && resultText && !ring.endsWith('\n') ? '\n' : ''
  const details = jobDetails(job)
  let body = `${ring}${separator}${resultText}`
  if (details.payload && !opts.outcomeOnly) body += `${body && !body.endsWith('\n') ? '\n' : ''}${details.payload}`
  const lines = []
  let bodyChars = 0
  let remainder = ''
  if (opts.headerLines) lines.push(...opts.headerLines)
  if (opts.includeStatus) lines.push(jobLine(lang, jobId, job.status))
  if (body.length > 0) {
    if (body.length > maxChars) {
      const [head, tailStart] = splitBounds(body.length, maxChars, (a, b) => body.slice(a, b))
      const omitted = tailStart - head
      const rangeLine = sliceOmittedRangeLine(lang, head + 1, tailStart)
      remainder = body.slice(head, tailStart)
      body = body.slice(0, head) + (tailStart < body.length ? '\n…\n' + body.slice(tailStart) : '')
      bodyChars = body.length
      lines.push(body)
      lines.push(jobOmittedLine(lang, omitted))
      if (rangeLine) lines.push(rangeLine)
      const full = typeof settings?.maxResultChars === 'number' ? settings.maxResultChars : 12000
      if (opts.showLimitLine) lines.push(maxChars < full ? remainingBudgetLine(lang, maxChars) : charLimitLine(lang, maxChars))
      if (opts.recoverable && opts.canWait) lines.push(lang === 'zh'
        ? `可用 async_wait（wait_ms=0）继续读取作业 ${jobId} 省略的内容。`
        : `Use async_wait (wait_ms=0) to read the omitted part of job ${jobId}.`)
    } else {
      bodyChars = body.length
      lines.push(body)
    }
  } else if (opts.includeStatus) {
    if (job.status === 'completed' || job.status === 'failed') lines.push(jobNoOutputLine(lang))
  }
  // Outcome lines (exit code, signal, "not started", unknown outcome) belong
  // to every read, including the no-ledger first returns that omit the status
  // line. They are emitted once, after any status and no-output line.
  lines.push(...jobOutcomeLines(lang, job, opts.command))
  lines.push(...details.markers)
  if (details.short) lines.push(details.short)
  if (opts.includeSpill) {
    const paths = job.output?.spillPaths ?? []
    if (paths.length > 0) {
      lines.push(outputLostLine(lang, true) ?? '')
      lines.push(...spillLines(lang, paths))
    } else if (outputWasLost(read)) {
      lines.push(outputLostLine(lang, false))
    }
  }
  return {
    text: lines.filter(line => line !== '').join('\n'),
    job: {
      id: job.id ?? jobId,
      kind: job.kind,
      label: job.label,
      owner: job.owner,
      status: job.status ?? 'unknown',
      detail: job.detail,
      exitCode: job.exitCode,
      output: job.output,
      progress: job.progress,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    },
    lossy: outputWasLost(read),
    spillPaths: job.output?.spillPaths ?? [],
    bodyChars, remainder,
  }
}

export function renderFetchFailure(lang, jobId, textValue, opts = {}) {
  const lines = [jobLine(lang, jobId, 'unknown'), jobFetchFailedLine(lang)]
  if (opts.reading) lines.push(jobReadingLine(lang))
  if (textValue) lines.push(textValue)
  return lines.join('\n')
}

export function renderWorkflowResult(lang, metaName, result) {
  const lines = []
  lines.push(workflowTitle(lang, metaName ?? ''))
  if (result?.stopReason === 'completed') {
    const value = result.value
    if (value === undefined) lines.push('')
    else lines.push(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  }
  return lines.join('\n')
}

export { jobDeferredLine, jobOmittedLine, spillPathLine, spillOverflowLine }
