import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TelegramRecentContext } from './telegram-recent-context'
import { TELEGRAM_SEEN_MESSAGE_TTL_MS, TelegramStateStore } from './telegram-state-store'

describe('TelegramStateStore & TelegramRecentContext', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStatePath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-state-'))
    dirs.push(dir)
    return join(dir, 'state.json')
  }

  it('persists offsets, threads, seen people, prunes expired seenMessages, migrates chats, and purges on remove', async () => {
    const filePath = makeStatePath()
    const store = new TelegramStateStore(filePath)
    await store.load()

    await store.setOffset('100001001', 42)
    await store.setOffset('100001001', 30) // monotonic — ignores smaller offset
    expect(store.getOffset('100001001')).toBe(42)

    const t0 = 1_700_000_000_000
    expect(await store.claimMessage('100001001', 'u:1', t0)).toBe(true)
    expect(await store.claimMessage('100001001', 'u:1', t0 + 1000)).toBe(false)
    // After 7-day TTL, old key is pruned and can be claimed again.
    expect(
      await store.claimMessage('100001001', 'u:1', t0 + TELEGRAM_SEEN_MESSAGE_TTL_MS + 1)
    ).toBe(true)

    await store.recordPerson('100001001', {
      userId: '500001',
      name: 'Maya Lin',
      username: 'mayalin'
    })
    await store.recordGroupChat('100001001', -1001)
    await store.bindThread('100001001', {
      conversationId: 'telegram:100001001:-1001:chain:77',
      botId: 'bot-scout',
      chatId: -1001,
      kind: 'chain',
      rootMessageId: 77,
      messageIds: [77, 78],
      updatedAt: t0
    })

    const migrated = await store.migrateChat('100001001', -1001, -100200300)
    expect(migrated).toEqual([
      {
        oldConversationId: 'telegram:100001001:-1001:chain:77',
        newConversationId: 'telegram:100001001:-100200300:chain:77'
      }
    ])

    const reloaded = new TelegramStateStore(filePath)
    await reloaded.load()
    expect(reloaded.getOffset('100001001')).toBe(42)
    expect(reloaded.findThreadByReply('100001001', -100200300, 78)?.conversationId).toBe(
      'telegram:100001001:-100200300:chain:77'
    )
    expect(reloaded.listPeople('100001001')[0]?.name).toBe('Maya Lin')
    expect(reloaded.listGroupChats('100001001')).toEqual([-100200300])

    await reloaded.purgeBot('100001001')
    expect(reloaded.getOffset('100001001')).toBe(0)
    expect(reloaded.listPeople('100001001')).toEqual([])
  })

  it('bounds TelegramRecentContext to 20 messages per ring and LRU-evicts past maxRings', () => {
    const ctx = new TelegramRecentContext({ maxMessages: 3, maxRings: 2 })
    for (let i = 1; i <= 5; i += 1) {
      ctx.push('100001001', -10, 0, {
        messageId: i,
        senderName: 'Maya Lin',
        senderUsername: 'mayalin',
        text: `msg ${i}`,
        timestampSec: 1700000000 + i
      })
    }
    expect(ctx.readExcluding('100001001', -10, 0, 5).map((m) => m.messageId)).toEqual([3, 4])
    expect(ctx.formatContextBlock('100001001', -10, 0, 5)).toContain('Maya Lin (@mayalin): msg 4')

    ctx.push('100001001', -20, 0, {
      messageId: 1,
      senderName: 'Daniel Cho',
      text: 'b',
      timestampSec: 2
    })
    ctx.push('100001001', -30, 0, {
      messageId: 1,
      senderName: 'Priya Nair',
      text: 'c',
      timestampSec: 3
    })
    expect(ctx.ringCount('100001001')).toBe(2)
    expect(ctx.readExcluding('100001001', -10, 0)).toEqual([])
    ctx.migrateChat('100001001', -20, -2000)
    expect(ctx.readExcluding('100001001', -2000, 0)).toHaveLength(1)
  })
})
