/** Full command/script echo appended to delivered job results. */
import { originalEchoTitle, originalOmittedLine, originalNoRoomLine } from './text.js'

import { splitsPair } from './jobs-render.js'

export function appendEcho(text, kind, original, settings, lang, limitOverride) {
  if (settings?.fullCommandEcho !== true || typeof original !== 'string' || original.length === 0) return text
  const title = originalEchoTitle(lang, kind)
  const limit = typeof limitOverride === 'number'
    ? limitOverride
    : (typeof settings.maxResultChars === 'number' && settings.maxResultChars > 0
      ? settings.maxResultChars
      : 12000)
  const prefix = text.length === 0 ? '' : `${text}\n`
  const titleBlock = `${title}\n`
  const room = limit - prefix.length - titleBlock.length
  if (room <= 0) return `${prefix}${titleBlock}${originalNoRoomLine(lang)}`
  if (original.length <= room) return `${prefix}${titleBlock}${original}`
  const keep = Math.max(0, room - 1)
  const head = original.slice(0, splitsPair(original, keep) ? keep - 1 : keep)
  const omitted = original.length - head.length
  return `${prefix}${titleBlock}${head}${originalOmittedLine(lang, omitted)}`
}
