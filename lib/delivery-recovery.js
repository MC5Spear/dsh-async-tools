/** Recovery-only storage. Costs describe the ledger quota, not V8 heap size. */
import { Buffer } from 'node:buffer'
import { sliceRead } from './delivery-slices.js'

export const RECOVERY_BYTES = 16 * 1024 * 1024
const RECORD_BYTES = 1024
const RANGE_BYTES = 128

export function recoveryCost(slot) {
  if (!slot.compact || !slot.unconfirmed.length) return 0
  return slot.unconfirmed.reduce((sum, range) => sum + RANGE_BYTES + range[3].buffer.byteLength, RECORD_BYTES)
}

// Ranges retain their original order and coordinates. A partially confirmed
// block is still charged in full, and its immutable origin stays in field 5.
export function compactRead(slot, remaining, now) {
  if (slot.compact || slot.carrier || slot.pending.length || !slot.unconfirmed.length ||
      slot.spill < (slot.read.job.output?.spillPaths?.length ?? 0)) return 0
  let cost = RECORD_BYTES
  let previous = 0
  for (const [start, end, expires] of [...slot.unconfirmed].sort((a, b) => a[0] - b[0])) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < previous || end < start || end > slot.length ||
        !Number.isFinite(expires) || expires <= now) return 0
    previous = end
    cost += RANGE_BYTES + 2 * (end - start)
    if (cost > remaining) return 0
  }
  let ranges
  try {
    ranges = slot.unconfirmed.map(([start, end, expires]) => {
      const text = sliceRead(slot, start, end)
      const bytes = Buffer.allocUnsafeSlow(2 * (end - start))
      if (bytes.buffer.byteLength !== bytes.length || text.length !== end - start ||
          bytes.write(text, 'utf16le') !== bytes.length || bytes.toString('utf16le') !== text) throw Error('incomplete range')
      return [start, end, expires, bytes, start]
    })
  } catch { return 0 }
  slot.unconfirmed = ranges
  slot.compact = true
  slot.parts = undefined
  slot.read = undefined
  return cost
}

// While a recovery is in flight the original range remains locked in place.
// Expiry or removal may have released it before the acknowledgement arrives.
export function confirmPrefix(slot, ranges, now) {
  const range = slot.unconfirmed[0]
  const sent = ranges[0]
  if (!range || !sent || range[2] <= now || range[0] !== sent[0] || range[2] !== sent[2] || sent[1] > range[1]) return false
  if (sent[1] === range[1]) slot.unconfirmed.shift()
  else range[0] = sent[1]
  return true
}
