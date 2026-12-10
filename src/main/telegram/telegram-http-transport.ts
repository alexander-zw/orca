// Low-level HTTPS JSON, multipart upload, and file download transport for Telegram Bot API.
import {
  TelegramApiError,
  redactTelegramTokenFromText,
  type TelegramApiResponse
} from './telegram-api-types'

export const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org'
export const TELEGRAM_API_BASE_URL_ENV = 'ORCA_TELEGRAM_API_BASE_URL'
export const TELEGRAM_MAX_INBOUND_FILE_BYTES = 20 * 1024 * 1024

export function resolveTelegramApiBaseUrl(explicit?: string): string {
  const raw = (explicit ?? process.env[TELEGRAM_API_BASE_URL_ENV] ?? DEFAULT_TELEGRAM_API_BASE_URL)
    .trim()
    .replace(/\/+$/, '')
  return raw || DEFAULT_TELEGRAM_API_BASE_URL
}

export class TelegramHttpTransport {
  private readonly token: string
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch

  constructor(options: { token: string; apiBaseUrl?: string; fetchFn?: typeof fetch }) {
    this.token = options.token.trim()
    this.baseUrl = resolveTelegramApiBaseUrl(options.apiBaseUrl)
    this.fetchFn = options.fetchFn ?? fetch
  }

  callJson<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    return this.execute(method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal
    })
  }

  callMultipart<T>(
    method: 'sendPhoto' | 'sendDocument',
    fieldName: 'photo' | 'document',
    bytes: Uint8Array,
    params: {
      chatId: number | string
      filename: string
      mimeType?: string
      caption?: string
      parseMode?: 'HTML'
      messageThreadId?: number
      replyToMessageId?: number
      signal?: AbortSignal
    }
  ): Promise<T> {
    const form = new FormData()
    form.append('chat_id', String(params.chatId))
    if (params.caption !== undefined) {
      form.append('caption', params.caption)
    }
    if (params.parseMode) {
      form.append('parse_mode', params.parseMode)
    }
    if (params.messageThreadId !== undefined) {
      form.append('message_thread_id', String(params.messageThreadId))
    }
    if (params.replyToMessageId !== undefined) {
      form.append(
        'reply_parameters',
        JSON.stringify({ message_id: params.replyToMessageId, allow_sending_without_reply: true })
      )
    }
    const blob = new Blob([Buffer.from(bytes)], {
      type: params.mimeType ?? 'application/octet-stream'
    })
    form.append(fieldName, blob, params.filename)
    return this.execute(method, { method: 'POST', body: form, signal: params.signal })
  }

  async downloadFile(filePath: string, signal?: AbortSignal): Promise<Uint8Array> {
    const clean = filePath.replace(/^\/+/, '')
    if (!clean || clean.includes('..')) {
      throw new TelegramApiError({
        method: 'downloadFile',
        httpStatus: 400,
        description: 'Invalid Telegram file path.'
      })
    }
    const url = `${this.baseUrl}/file/bot${this.token}/${clean}`
    let response: Response
    try {
      response = await this.fetchFn(url, { method: 'GET', signal })
    } catch (error) {
      throw new TelegramApiError({
        method: 'downloadFile',
        httpStatus: 0,
        description: redactTelegramTokenFromText(
          error instanceof Error ? error.message : String(error)
        ),
        kind: 'network',
        cause: error
      })
    }
    if (!response.ok) {
      throw new TelegramApiError({
        method: 'downloadFile',
        httpStatus: response.status,
        description: `HTTP ${response.status}`
      })
    }
    const contentLength = Number(response.headers.get('content-length') ?? '0')
    if (contentLength > TELEGRAM_MAX_INBOUND_FILE_BYTES) {
      throw new TelegramApiError({
        method: 'downloadFile',
        httpStatus: 413,
        description: 'File exceeds Telegram 20 MB bot download limit.',
        kind: 'file_too_large'
      })
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > TELEGRAM_MAX_INBOUND_FILE_BYTES) {
      throw new TelegramApiError({
        method: 'downloadFile',
        httpStatus: 413,
        description: 'File exceeds Telegram 20 MB bot download limit.',
        kind: 'file_too_large'
      })
    }
    return bytes
  }

  private async execute<T>(method: string, init: RequestInit): Promise<T> {
    const url = `${this.baseUrl}/bot${this.token}/${method}`
    let response: Response
    try {
      response = await this.fetchFn(url, init)
    } catch (error) {
      if (init.signal?.aborted) {
        throw error
      }
      throw new TelegramApiError({
        method,
        httpStatus: 0,
        description: redactTelegramTokenFromText(
          error instanceof Error ? error.message : String(error)
        ),
        kind: 'network',
        cause: error
      })
    }
    let payload: TelegramApiResponse<T> | null = null
    try {
      const raw: unknown = await response.json()
      if (isTelegramApiResponse<T>(raw)) {
        payload = raw
      }
    } catch {
      payload = null
    }
    if (!response.ok || !payload || !payload.ok || payload.result === undefined) {
      throw new TelegramApiError({
        method,
        httpStatus: response.status,
        errorCode: payload?.error_code,
        description: payload?.description ?? `HTTP ${response.status}`,
        retryAfterSec: payload?.parameters?.retry_after,
        migrateToChatId: payload?.parameters?.migrate_to_chat_id
      })
    }
    return payload.result
  }
}

function isTelegramApiResponse<T>(value: unknown): value is TelegramApiResponse<T> {
  return (
    typeof value === 'object' && value !== null && 'ok' in value && typeof value.ok === 'boolean'
  )
}
