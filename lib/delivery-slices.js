/** Index a consumed read without concatenating a potentially very large result
 * with its stream. Ranges are half-open UTF-16 offsets, as in String.slice.
 * Unconfirmed ranges carry their own original recovery deadline in field 3. */
import { ringDelta, renderJobRead, outputWasLost, jobDetails, alignCut, splitBounds } from './jobs-render.js'
import {
  jobLine, jobOmittedLine, charLimitLine, spillPathLine, outputLostLine,
  recoveryBanner, recoveryRangeLine, jobContinueLine, namedText, sliceOmittedRangeLine, sliceRemainingLine,
  sliceEndLine, remainingBudgetLine, characterTooLargeLine,
} from './text.js'

export function indexRead(read, lang = 'en') {
  const ring = ringDelta(read.chunks ?? [], lang, { hostPreambleNoise: true })
  const result = typeof read.result === 'string' ? read.result : read.result === undefined ? '' : JSON.stringify(read.result)
  const parts = [ring]
  if (result) {
    if (ring && !ring.endsWith('\n')) parts.push('\n')
    parts.push(result)
  }
  const { payload } = jobDetails(read.job)
  if (payload) {
    if (parts.at(-1) && !parts.at(-1).endsWith('\n')) parts.push('\n')
    parts.push(payload)
  }
  const length = parts.reduce((n, part) => n + part.length, 0)
  return { read: { job: read.job, chunks: read.chunks }, parts, length, lossy: outputWasLost(read), pending: [[0, length]], unconfirmed: [], spill: 0, spillOffset: 0 }
}

export function sliceRead(slot, start, end) {
  if (slot.compact) {
    const [, , , bytes, origin] = slot.unconfirmed[0]
    return bytes.toString('utf16le', 2 * (start - origin), 2 * (end - origin))
  }
  let body = ''
  for (const part of slot.parts) {
    if (end <= 0) break
    if (start < part.length) body += part.slice(Math.max(0, start), end)
    start -= part.length
    end -= part.length
  }
  return body
}

export function renderSlice(slot, { lang, limit, spillLimit, spillMax, recover, canWait, current, maxResultChars, command, sameJob = false }) {
  const job = current ?? slot.read.job
  const lines = sameJob ? [] : [jobLine(lang, job.id, job.status)]
  const queue = recover ? slot.unconfirmed : slot.pending
  const range = queue[0]
  const [start, end, expires] = range ?? [slot.length, slot.length]
  const size = end - start
  const first = !recover && start === 0 && end === slot.length && !!range
  if (recover) lines.push(recoveryBanner(lang))
  if (size && !limit) return
  let chars = Math.min(limit, size)
  let next
  let firstShown
  const read = (a, b) => sliceRead(slot, start + a, start + Math.min(size, b))
  if (first && size > limit) {
    const [head, tail] = splitBounds(size, limit, read)
    const body = read(0, head) + (tail < size ? '\n…\n' + read(tail, size) : '')
    lines.push(body)
    chars = body.length
    next = [start + head, start + tail]
    firstShown = [head, size - tail]
  } else if (size) {
    const cut = size <= limit ? end : start + alignCut(read(0, chars + 1), 0, chars)
    if (!first && cut > start) lines.push(recoveryRangeLine(lang, start + 1, cut))
    lines.push(sliceRead(slot, start, cut))
    if (cut < end) next = [cut, end, expires]
    chars = cut - start
  }
  if (size && !chars && canWait && maxResultChars === 1) lines.push(characterTooLargeLine(lang))
  if (first && next) {
    const [shownHead, shownTail] = firstShown
    const omittedCount = size - shownHead - shownTail
    lines.push(jobOmittedLine(lang, omittedCount), sliceOmittedRangeLine(lang, start + shownHead + 1, end - shownTail))
    const full = typeof maxResultChars === 'number' ? maxResultChars : limit
    lines.push(limit < full ? remainingBudgetLine(lang, limit) : charLimitLine(lang, limit))
  } else if (next) {
    const remaining = end - next[0]
    lines.push(sliceRemainingLine(lang, remaining))
    const full = typeof maxResultChars === 'number' ? maxResultChars : limit
    lines.push(limit < full ? remainingBudgetLine(lang, limit) : charLimitLine(lang, limit))
  } else if (size && !first && !recover && slot.omitted && !slot.unconfirmed.length && queue.length === 1) {
    lines.push(sliceEndLine(lang))
  }
  if (!sameJob) {
    const status = renderJobRead(lang, job.id, { job, chunks: [] }, {}, { includeStatus: true, outcomeOnly: true, command })
    const facts = status.text.split('\n').slice(1)
    if (job.status === 'completed' || job.status === 'failed') {
      if (size || !range) facts.shift()
      else if (slot.unknownLocation) facts[0] = namedText(lang, 'job.locationUnknown', 0)
      else if (slot.priorOutput || slot.lossy || job.output?.total > 0) facts[0] = namedText(lang, 'job.latest', 1)
    }
    if (!recover && job.status === 'running' && size && chars) lines.splice(1, 0, namedText(lang, 'job.latest', 0))
    lines.push(...facts)
  }
  const paths = slot.read?.job.output?.spillPaths ?? []
  let spill = slot.spill
  let spillOffset = slot.spillOffset
  let spillChars = 0
  if (!recover && (paths.length > spill || (slot.lossy && first))) {
    lines.push(outputLostLine(lang, !!paths.length))
    while (spill < paths.length) {
      const path = spillPathLine(lang, paths[spill])
      if (path.length > spillMax || spillOffset) {
        // Do not silently present a pathname fragment as a usable path.
        const raw = paths[spill]
        const room = spillLimit - spillChars - spillPathLine(lang, '').length
        let end = Math.min(raw.length, spillOffset + room)
        if (end < raw.length && /[\uD800-\uDBFF]/.test(raw[end - 1])) end--
        if (end <= spillOffset) break
        const fragment = raw.slice(spillOffset, end)
        lines.push(spillPathLine(lang, recoveryRangeLine(lang, spillOffset + 1, end)), fragment)
        spillChars += spillPathLine(lang, '').length + fragment.length
        spillOffset = end
        if (end < raw.length) break
        spillOffset = 0
      } else {
        if (spillChars + path.length > spillLimit) break
        spillChars += path.length
        lines.push(path)
      }
      spill++
    }
    if (!range && spill === slot.spill && spillOffset === slot.spillOffset) return
  }
  if (next || queue.length > 1 || spill < paths.length || (!recover && slot.unconfirmed.length)) {
    if (canWait && (chars || maxResultChars !== 1)) lines.push(jobContinueLine(lang))
  }
  const ranges = !range || (size && !chars) ? [] : !next ? [[start, end, expires]] : [[start, next[0], expires], [next[1], end, expires]].filter(([a, b]) => b > a)
  const body = lines.filter(Boolean).join('\n')
  return {
    // The status line is the body's first line, or absent when this page
    // continues another page of the same job (13.4). The body is unchanged.
    statusLine: sameJob ? undefined : lines[0], body, chars, spillChars, ranges, spill, spillOffset, blocked: !!size && !chars,
    commit() {
      if (recover) return
      if (first && next && chars) slot.omitted = true
      if (range) queue.shift()
      if (next) queue.unshift(next)
    },
  }
}
