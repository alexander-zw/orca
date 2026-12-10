// Zero-dependency fetch client for the Telegram Bot API.
import {
  TelegramApiError,
  type TelegramBotFullInfo,
  type TelegramChatMember,
  type TelegramFile,
  type TelegramInlineKeyboardMarkup,
  type TelegramMessage,
  type TelegramUpdate,
  type TelegramWebhookInfo
} from './telegram-api-types'
import {
  DEFAULT_TELEGRAM_API_BASE_URL,
  TELEGRAM_API_BASE_URL_ENV,
  TELEGRAM_MAX_INBOUND_FILE_BYTES,
  TelegramHttpTransport,
  resolveTelegramApiBaseUrl
} from './telegram-http-transport'

export {
  DEFAULT_TELEGRAM_API_BASE_URL,
  TELEGRAM_API_BASE_URL_ENV,
  TELEGRAM_MAX_INBOUND_FILE_BYTES,
  resolveTelegramApiBaseUrl
}

export const TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES = 10 * 1024 * 1024
export const TELEGRAM_MAX_OUTBOUND_DOCUMENT_BYTES = 50 * 1024 * 1024

export type TelegramParseMode = 'HTML'

export type TelegramBotApiClientOptions = {
  token: string
  apiBaseUrl?: string
  fetchFn?: typeof fetch
}

export class TelegramBotApiClient {
  private readonly transport: TelegramHttpTransport

  constructor(options: TelegramBotApiClientOptions) {
    this.transport = new TelegramHttpTransport(options)
  }

  getMe(signal?: AbortSignal): Promise<TelegramBotFullInfo> {
    return this.transport.callJson('getMe', {}, signal)
  }

  getWebhookInfo(signal?: AbortSignal): Promise<TelegramWebhookInfo> {
    return this.transport.callJson('getWebhookInfo', {}, signal)
  }

  deleteWebhook(dropPendingUpdates = false, signal?: AbortSignal): Promise<boolean> {
    return this.transport.callJson(
      'deleteWebhook',
      { drop_pending_updates: dropPendingUpdates },
      signal
    )
  }

  getUpdates(params: {
    offset?: number
    limit?: number
    timeout?: number
    allowedUpdates?: readonly string[]
    signal?: AbortSignal
  }): Promise<TelegramUpdate[]> {
    return this.transport.callJson(
      'getUpdates',
      {
        ...(params.offset !== undefined ? { offset: params.offset } : {}),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
        ...(params.timeout !== undefined ? { timeout: params.timeout } : {}),
        ...(params.allowedUpdates ? { allowed_updates: [...params.allowedUpdates] } : {})
      },
      params.signal
    )
  }

  sendMessage(params: {
    chatId: number | string
    text: string
    parseMode?: TelegramParseMode
    messageThreadId?: number
    replyToMessageId?: number
    replyMarkup?: TelegramInlineKeyboardMarkup
    disableWebPagePreview?: boolean
    signal?: AbortSignal
  }): Promise<TelegramMessage> {
    return this.transport.callJson(
      'sendMessage',
      {
        chat_id: params.chatId,
        text: params.text,
        ...(params.parseMode ? { parse_mode: params.parseMode } : {}),
        ...(params.messageThreadId !== undefined
          ? { message_thread_id: params.messageThreadId }
          : {}),
        ...(params.replyToMessageId !== undefined
          ? {
              reply_parameters: {
                message_id: params.replyToMessageId,
                allow_sending_without_reply: true
              }
            }
          : {}),
        ...(params.replyMarkup ? { reply_markup: params.replyMarkup } : {}),
        ...(params.disableWebPagePreview ? { link_preview_options: { is_disabled: true } } : {})
      },
      params.signal
    )
  }

  async sendMessageWithHtmlFallback(
    params: Omit<Parameters<TelegramBotApiClient['sendMessage']>[0], 'parseMode'> & {
      html: string
      plainFallback: string
    }
  ): Promise<TelegramMessage> {
    try {
      return await this.sendMessage({ ...params, text: params.html, parseMode: 'HTML' })
    } catch (error) {
      if (error instanceof TelegramApiError && error.kind === 'entity_parse') {
        return this.sendMessage({ ...params, text: params.plainFallback })
      }
      throw error
    }
  }

  editMessageText(params: {
    chatId: number | string
    messageId: number
    text: string
    parseMode?: TelegramParseMode
    replyMarkup?: TelegramInlineKeyboardMarkup
    disableWebPagePreview?: boolean
    signal?: AbortSignal
  }): Promise<TelegramMessage | boolean> {
    return this.transport.callJson(
      'editMessageText',
      {
        chat_id: params.chatId,
        message_id: params.messageId,
        text: params.text,
        ...(params.parseMode ? { parse_mode: params.parseMode } : {}),
        ...(params.replyMarkup ? { reply_markup: params.replyMarkup } : {}),
        ...(params.disableWebPagePreview ? { link_preview_options: { is_disabled: true } } : {})
      },
      params.signal
    )
  }

  deleteMessage(params: {
    chatId: number | string
    messageId: number
    signal?: AbortSignal
  }): Promise<boolean> {
    return this.transport.callJson(
      'deleteMessage',
      { chat_id: params.chatId, message_id: params.messageId },
      params.signal
    )
  }

  answerCallbackQuery(params: {
    callbackQueryId: string
    text?: string
    showAlert?: boolean
    signal?: AbortSignal
  }): Promise<boolean> {
    return this.transport.callJson(
      'answerCallbackQuery',
      {
        callback_query_id: params.callbackQueryId,
        ...(params.text !== undefined ? { text: params.text.slice(0, 200) } : {}),
        ...(params.showAlert ? { show_alert: true } : {})
      },
      params.signal
    )
  }

  setMessageReaction(params: {
    chatId: number | string
    messageId: number
    emoji?: string
    signal?: AbortSignal
  }): Promise<boolean> {
    const reaction = params.emoji ? [{ type: 'emoji', emoji: params.emoji }] : []
    return this.transport.callJson(
      'setMessageReaction',
      { chat_id: params.chatId, message_id: params.messageId, reaction },
      params.signal
    )
  }

  sendChatAction(params: {
    chatId: number | string
    action: 'typing' | 'upload_document' | 'upload_photo'
    messageThreadId?: number
    signal?: AbortSignal
  }): Promise<boolean> {
    return this.transport.callJson(
      'sendChatAction',
      {
        chat_id: params.chatId,
        action: params.action,
        ...(params.messageThreadId !== undefined
          ? { message_thread_id: params.messageThreadId }
          : {})
      },
      params.signal
    )
  }

  sendPhoto(params: {
    chatId: number | string
    photo: Uint8Array
    filename: string
    mimeType?: string
    caption?: string
    parseMode?: TelegramParseMode
    messageThreadId?: number
    replyToMessageId?: number
    signal?: AbortSignal
  }): Promise<TelegramMessage> {
    if (params.photo.byteLength > TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES) {
      return Promise.reject(
        new TelegramApiError({
          method: 'sendPhoto',
          httpStatus: 413,
          description: 'Photo exceeds Telegram 10 MB limit.',
          kind: 'file_too_large'
        })
      )
    }
    return this.transport.callMultipart('sendPhoto', 'photo', params.photo, params)
  }

  sendDocument(params: {
    chatId: number | string
    document: Uint8Array
    filename: string
    mimeType?: string
    caption?: string
    parseMode?: TelegramParseMode
    messageThreadId?: number
    replyToMessageId?: number
    signal?: AbortSignal
  }): Promise<TelegramMessage> {
    if (params.document.byteLength > TELEGRAM_MAX_OUTBOUND_DOCUMENT_BYTES) {
      return Promise.reject(
        new TelegramApiError({
          method: 'sendDocument',
          httpStatus: 413,
          description: 'Document exceeds Telegram 50 MB limit.',
          kind: 'file_too_large'
        })
      )
    }
    return this.transport.callMultipart('sendDocument', 'document', params.document, params)
  }

  getFile(fileId: string, signal?: AbortSignal): Promise<TelegramFile> {
    return this.transport.callJson('getFile', { file_id: fileId }, signal)
  }

  downloadFile(filePath: string, signal?: AbortSignal): Promise<Uint8Array> {
    return this.transport.downloadFile(filePath, signal)
  }

  getChatAdministrators(
    chatId: number | string,
    signal?: AbortSignal
  ): Promise<TelegramChatMember[]> {
    return this.transport.callJson('getChatAdministrators', { chat_id: chatId }, signal)
  }
}
