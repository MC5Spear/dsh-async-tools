/** Shared per-application bag between the host row and tool rows. */
import { Context } from '@deepseek-ai/cordis'

const bags = new WeakMap()

export function getSharedBag(ctx) {
  let root
  try { root = ctx[Context.root] ?? ctx } catch { root = ctx }
  let bag = bags.get(root)
  if (bag === undefined) {
    bag = {}
    bags.set(root, bag)
  }
  return bag
}
