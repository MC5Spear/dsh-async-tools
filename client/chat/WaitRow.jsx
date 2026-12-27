import { useRef, useSyncExternalStore } from 'react'
import { DisclosureRow, IconClockOutlineRegular, InspectButton, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { waitTitle } from '../../lib/wait.js'
import { useChatText } from './CompletionCard.jsx'

export function installWaitRow(ctx) {
  const form = ctx.configForms.get('async-tools-host')
  function WaitRow({ phase, block, t, useDisclosure, inspect }) {
    const text = useChatText(ctx)
    const limit = useSyncExternalStore(
      listener => form.subscribe(listener), () => form.getSnapshot().value?.maxWaitSec,
    )
    const started = useRef()
    if (phase === 'start') started.current ??= limit
    const maxWaitSec = block.meta?.maxWaitSec ?? started.current ?? limit
    const { expanded, toggle } = useDisclosure()
    const open = expanded && phase !== 'preparing'
    const args = { wait_ms: block.args.value('wait_ms'), targets: block.args.value('targets') }
    const raw = phase === 'result' ? block.call?.argsRaw : block.argsRaw
    const stopped = block.error?.code === 'ABORTED' || block.error?.code === 'interrupted'
    return <DisclosureRow title={waitTitle(args, maxWaitSec, text)} icon={<IconClockOutlineRegular size={14} />}
      running={phase !== 'result'} expandable={phase !== 'preparing'} expandOnRowClick open={open} onToggle={toggle}
      collapsedContent={block.isError && <Tag tone={stopped ? 'neutral' : 'danger'}>
        {stopped ? text('chat.waitEnded') : t('row.failed')}
      </Tag>}>
      {open && <div data-inspect-scope className="dsat-result">
        {raw && <pre><strong>{t('row.input')}</strong>{'\n'}{raw}</pre>}
        {phase === 'result' && <pre><strong>{t('row.output')}</strong>{'\n'}
          {block.content.map(item => item.text).join('\n')}</pre>}
        {inspect && <InspectButton label={t('row.inspect')} onClick={inspect} />}
      </div>}
    </DisclosureRow>
  }
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'async_wait', locale: 'conversation' }, WaitRow,
  ))
}
