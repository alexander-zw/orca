import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { TelegramPollState } from '../../shared/connector-bot-telegram-contract'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramPollerManager } from './telegram-poller'
import { TelegramStateStore } from './telegram-state-store'

const FAKE_TOKEN = '100001001:AAFakeTokenScoutValueForTesting012345'

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}

describe('TelegramPollerManager', () => {
  const dirs: string[] = []
  const servers: FakeTelegramServer[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStatePath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-poller-'))
    dirs.push(dir)
    return join(dir, 'state.json')
  }

  it('refuses to start polling when telegram-switch is OFF by default', async () => {
    const stateStore = new TelegramStateStore(makeStatePath())
    const poller = new TelegramPollerManager({
      stateStore,
      onUpdate: async () => undefined
    })
    const prev = process.env.ORCA_TELEGRAM_CONNECTOR
    delete process.env.ORCA_TELEGRAM_CONNECTOR
    try {
      expect(
        poller.startBot({
          telegramBotId: '100001001',
          botId: 'bot-scout',
          botToken: FAKE_TOKEN,
          botUsername: 'scout_a8f29c_bot'
        })
      ).toBe(false)
    } finally {
      if (prev !== undefined) {
        process.env.ORCA_TELEGRAM_CONNECTOR = prev
      }
    }
  })

  it('delivers live blocking getUpdates, persists confirmed offset across restart, and handles 429 backoff', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests: retry later',
      retryAfterSec: 0
    })

    const statePath = makeStatePath()
    const stateStore = new TelegramStateStore(statePath)
    await stateStore.load()
    const received: number[] = []
    const poller = new TelegramPollerManager({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs: 20,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => {
        received.push(update.update_id)
      }
    })

    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })

    const id1 = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 10,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: Math.floor(Date.now() / 1000),
        text: 'hello'
      }
    })
    await waitFor(() => received.includes(id1))
    await waitFor(() => stateStore.getOffset('100001001') === id1 + 1)
    expect(poller.getState('100001001')).toBe('connected')
    await poller.stopAll()

    // Restart with persisted state: id1 must NOT be redelivered, only id2.
    const reloaded = new TelegramStateStore(statePath)
    await reloaded.load()
    const receivedAfterRestart: number[] = []
    const poller2 = new TelegramPollerManager({
      stateStore: reloaded,
      pollTimeoutSec: 1,
      baseBackoffMs: 20,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => {
        receivedAfterRestart.push(update.update_id)
      }
    })
    poller2.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })
    const id2 = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 11,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: Math.floor(Date.now() / 1000),
        text: 'second'
      }
    })
    await waitFor(() => receivedAfterRestart.includes(id2))
    expect(receivedAfterRestart).toEqual([id2])
    await poller2.stopAll()
  })

  it('halts polling and flags conflict on 409 and auth_error on 401', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    const stateStore = new TelegramStateStore(makeStatePath())
    const seenStates: TelegramPollState[] = []
    const poller = new TelegramPollerManager({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs: 10,
      allowWhenSwitchOff: true,
      onUpdate: async () => undefined,
      onStateChange: (_id, state) => seenStates.push(state)
    })

    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 409,
      errorCode: 409,
      description: 'Conflict: terminated by other getUpdates request'
    })
    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })
    await waitFor(() => poller.getState('100001001') === 'conflict')
    expect(poller.getDiagnostics('100001001').apiErrors[0]?.kind).toBe('conflict')
    await poller.stopAll()

    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 401,
      errorCode: 401,
      description: 'Unauthorized'
    })
    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })
    await waitFor(() => poller.getState('100001001') === 'auth_error')
    expect(seenStates).toContain('conflict')
    expect(seenStates).toContain('auth_error')
    await poller.stopAll()
  })
})
