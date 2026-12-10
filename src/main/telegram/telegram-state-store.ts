// Atomic async JSON state store for local Telegram bots (~/.orca/telegram/state.json).
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  emptyTelegramBotState,
  parsePersistedTelegramState,
  pruneSeenMessages,
  TELEGRAM_SEEN_MESSAGE_TTL_MS,
  type PersistedTelegramState,
  type TelegramBotRuntimeState,
  type TelegramSeenPerson,
  type TelegramTrackedThread
} from './telegram-state-codec'

export { TELEGRAM_SEEN_MESSAGE_TTL_MS, type TelegramSeenPerson, type TelegramTrackedThread }

const MAX_THREADS_PER_BOT = 1_000
const MAX_MESSAGE_IDS_PER_THREAD = 200
const MAX_SEEN_PEOPLE_PER_BOT = 2_000
const MAX_GROUPS_PER_BOT = 256

export function defaultTelegramStatePath(): string {
  return join(homedir(), '.orca', 'telegram', 'state.json')
}

export class TelegramStateStore {
  private readonly filePath: string
  private state: PersistedTelegramState = { version: 1, bots: {} }
  private loaded = false
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(filePath: string = defaultTelegramStatePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  async load(): Promise<void> {
    if (this.loaded) {
      return
    }
    this.loaded = true
    try {
      const raw = await readFile(this.filePath, 'utf8')
      this.state = parsePersistedTelegramState(raw)
    } catch {
      this.state = { version: 1, bots: {} }
    }
  }

  private ensureBot(telegramBotId: string): TelegramBotRuntimeState {
    let entry = this.state.bots[telegramBotId]
    if (!entry) {
      entry = emptyTelegramBotState()
      this.state.bots[telegramBotId] = entry
    }
    return entry
  }

  getOffset(telegramBotId: string): number {
    return this.state.bots[telegramBotId]?.updateOffset ?? 0
  }

  async setOffset(telegramBotId: string, nextOffset: number): Promise<void> {
    const bot = this.ensureBot(telegramBotId)
    if (nextOffset <= bot.updateOffset) {
      return
    }
    bot.updateOffset = nextOffset
    await this.persist()
  }

  async claimMessage(telegramBotId: string, dedupKey: string, now = Date.now()): Promise<boolean> {
    const bot = this.ensureBot(telegramBotId)
    pruneSeenMessages(bot.seenMessages, now)
    if (dedupKey in bot.seenMessages) {
      return false
    }
    bot.seenMessages[dedupKey] = now
    await this.persist()
    return true
  }

  async recordPerson(
    telegramBotId: string,
    person: Omit<TelegramSeenPerson, 'lastSeenAt'>,
    now = Date.now()
  ): Promise<void> {
    const bot = this.ensureBot(telegramBotId)
    bot.seenPeople[person.userId] = { ...person, lastSeenAt: now }
    const entries = Object.entries(bot.seenPeople)
    if (entries.length > MAX_SEEN_PEOPLE_PER_BOT) {
      entries.sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt)
      bot.seenPeople = Object.fromEntries(entries.slice(0, MAX_SEEN_PEOPLE_PER_BOT))
    }
    await this.persist()
  }

  listPeople(telegramBotId: string): TelegramSeenPerson[] {
    const bot = this.state.bots[telegramBotId]
    return bot ? Object.values(bot.seenPeople).sort((a, b) => b.lastSeenAt - a.lastSeenAt) : []
  }

  async recordGroupChat(telegramBotId: string, chatId: number): Promise<void> {
    const bot = this.ensureBot(telegramBotId)
    if (bot.knownGroupChatIds.includes(chatId)) {
      return
    }
    bot.knownGroupChatIds = [chatId, ...bot.knownGroupChatIds].slice(0, MAX_GROUPS_PER_BOT)
    await this.persist()
  }

  listGroupChats(telegramBotId: string): number[] {
    return [...(this.state.bots[telegramBotId]?.knownGroupChatIds ?? [])]
  }

  async bindThread(telegramBotId: string, thread: TelegramTrackedThread): Promise<void> {
    const bot = this.ensureBot(telegramBotId)
    const existing = bot.threads[thread.conversationId]
    const mergedIds = existing
      ? [...new Set([...existing.messageIds, ...thread.messageIds])].slice(
          -MAX_MESSAGE_IDS_PER_THREAD
        )
      : thread.messageIds.slice(-MAX_MESSAGE_IDS_PER_THREAD)
    bot.threads[thread.conversationId] = { ...thread, messageIds: mergedIds }
    const entries = Object.entries(bot.threads)
    if (entries.length > MAX_THREADS_PER_BOT) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      bot.threads = Object.fromEntries(entries.slice(0, MAX_THREADS_PER_BOT))
    }
    await this.persist()
  }

  async addMessageToThread(
    telegramBotId: string,
    conversationId: string,
    messageId: number,
    now = Date.now()
  ): Promise<void> {
    const thread = this.state.bots[telegramBotId]?.threads[conversationId]
    if (!thread) {
      return
    }
    if (!thread.messageIds.includes(messageId)) {
      thread.messageIds = [...thread.messageIds, messageId].slice(-MAX_MESSAGE_IDS_PER_THREAD)
    }
    thread.updatedAt = now
    await this.persist()
  }

  findThreadByTopic(
    telegramBotId: string,
    chatId: number,
    threadId: number
  ): TelegramTrackedThread | null {
    const bot = this.state.bots[telegramBotId]
    if (!bot) {
      return null
    }
    return (
      Object.values(bot.threads).find(
        (t) => t.chatId === chatId && t.kind === 'topic' && t.threadId === threadId
      ) ?? null
    )
  }

  findThreadByReply(
    telegramBotId: string,
    chatId: number,
    replyMessageId: number
  ): TelegramTrackedThread | null {
    const bot = this.state.bots[telegramBotId]
    if (!bot) {
      return null
    }
    return (
      Object.values(bot.threads).find(
        (t) =>
          t.chatId === chatId &&
          t.kind === 'chain' &&
          (t.rootMessageId === replyMessageId || t.messageIds.includes(replyMessageId))
      ) ?? null
    )
  }

  async migrateChat(
    telegramBotId: string,
    oldChatId: number,
    newChatId: number
  ): Promise<{ oldConversationId: string; newConversationId: string }[]> {
    const bot = this.state.bots[telegramBotId]
    if (!bot) {
      return []
    }
    const migrated: { oldConversationId: string; newConversationId: string }[] = []
    const nextThreads: Record<string, TelegramTrackedThread> = {}
    const oldToken = `:${oldChatId}:`
    const newToken = `:${newChatId}:`
    for (const [key, thread] of Object.entries(bot.threads)) {
      if (thread.chatId === oldChatId) {
        const nextId = key.replace(oldToken, newToken)
        nextThreads[nextId] = { ...thread, conversationId: nextId, chatId: newChatId }
        migrated.push({ oldConversationId: key, newConversationId: nextId })
      } else {
        nextThreads[key] = thread
      }
    }
    bot.threads = nextThreads
    bot.knownGroupChatIds = bot.knownGroupChatIds.map((id) => (id === oldChatId ? newChatId : id))
    await this.persist()
    return migrated
  }

  async purgeBot(telegramBotId: string): Promise<void> {
    if (!(telegramBotId in this.state.bots)) {
      return
    }
    delete this.state.bots[telegramBotId]
    await this.persist()
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.state)
    const run = async () => {
      const dir = dirname(this.filePath)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      try {
        await chmod(dir, 0o700)
      } catch {}
      const temp = `${this.filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      try {
        const handle = await open(temp, 'wx', 0o600)
        try {
          await handle.writeFile(snapshot, 'utf8')
          await handle.chmod(0o600)
        } finally {
          await handle.close()
        }
        await rename(temp, this.filePath)
      } finally {
        await rm(temp, { force: true }).catch(() => undefined)
      }
    }
    this.writeQueue = this.writeQueue.then(run, run)
    return this.writeQueue
  }
}
