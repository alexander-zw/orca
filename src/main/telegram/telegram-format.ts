// Markdown -> Telegram HTML converter, phone-friendly table cards, and balanced 4,096-char chunker.

export const TELEGRAM_MAX_MESSAGE_CHARS = 4096
export const TELEGRAM_MAX_CAPTION_CHARS = 1024
export const TELEGRAM_REPLY_DOCUMENT_THRESHOLD_BYTES = 12 * 1024
export const TELEGRAM_REPLY_DOCUMENT_MAX_CHUNKS = 3

const SAFE_LINK_PROTOCOL = /^(?:https?:|tg:)/i

export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(url: string): string {
  return escapeTelegramHtml(url).replace(/"/g, '&quot;')
}

function formatInlineMarkdown(raw: string): string {
  const codePlaceholders: string[] = []
  let text = raw.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codePlaceholders.length
    codePlaceholders.push(`<code>${escapeTelegramHtml(code)}</code>`)
    return `\uE000CODE${idx}\uE001`
  })
  const linkPlaceholders: string[] = []
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    if (!SAFE_LINK_PROTOCOL.test(url)) {
      return `${label} (${url})`
    }
    const idx = linkPlaceholders.length
    linkPlaceholders.push(`<a href="${escapeAttr(url)}">${formatInlineEmphasis(label)}</a>`)
    return `\uE000LINK${idx}\uE001`
  })
  text = formatInlineEmphasis(text)
  text = text.replace(
    /\uE000LINK(\d+)\uE001/g,
    (_m, i: string) => linkPlaceholders[Number(i)] ?? ''
  )
  text = text.replace(
    /\uE000CODE(\d+)\uE001/g,
    (_m, i: string) => codePlaceholders[Number(i)] ?? ''
  )
  return text
}

function formatInlineEmphasis(raw: string): string {
  let out = escapeTelegramHtml(raw)
  out = out.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  out = out.replace(/~~(.+?)~~/g, '<s>$1</s>')
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g, '$1<i>$2</i>')
  out = out.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/g, '$1<i>$2</i>')
  return out
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

function isTableSeparatorLine(line: string): boolean {
  const cells = parseTableRow(line)
  return cells.length >= 2 && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
}

// Render Markdown tables as phone-friendly stacked cards (inspired by DeaglePC/orca-telegram).
function formatTableAsCards(headerLine: string, bodyLines: readonly string[]): string {
  const headers = parseTableRow(headerLine)
  const cards: string[] = []
  for (const rowLine of bodyLines) {
    const cells = parseTableRow(rowLine)
    const lines: string[] = []
    for (let i = 0; i < headers.length; i += 1) {
      const value = cells[i] ?? ''
      if (!value) {
        continue
      }
      const key = headers[i] ?? ''
      if (i === 0) {
        lines.push(`• <b>${formatInlineMarkdown(value)}</b>`)
      } else if (key) {
        lines.push(`  ${escapeTelegramHtml(key)}: ${formatInlineMarkdown(value)}`)
      } else {
        lines.push(`  ${formatInlineMarkdown(value)}`)
      }
    }
    if (lines.length > 0) {
      cards.push(lines.join('\n'))
    }
  }
  return cards.join('\n\n')
}

export function markdownToTelegramHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    const fence = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trim())
    if (fence) {
      const lang = fence[1] ?? ''
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '')
        i += 1
      }
      if (i < lines.length) {
        i += 1
      }
      const body = escapeTelegramHtml(codeLines.join('\n'))
      blocks.push(
        lang
          ? `<pre><code class="language-${escapeAttr(lang)}">${body}</code></pre>`
          : `<pre><code>${body}</code></pre>`
      )
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1] ?? '')) {
      const bodyLines: string[] = []
      let j = i + 2
      while (j < lines.length && (lines[j] ?? '').includes('|') && (lines[j] ?? '').trim() !== '') {
        bodyLines.push(lines[j] ?? '')
        j += 1
      }
      blocks.push(formatTableAsCards(line, bodyLines))
      i = j
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? '')) {
        quoteLines.push(formatInlineMarkdown((lines[i] ?? '').replace(/^\s*>\s?/, '')))
        i += 1
      }
      blocks.push(`<blockquote>${quoteLines.join('\n')}</blockquote>`)
      continue
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    if (heading) {
      blocks.push(`<b>${formatInlineMarkdown(heading[1] ?? '')}</b>`)
      i += 1
      continue
    }
    const bullet = /^(\s*)[-*]\s+(.+)$/.exec(line)
    if (bullet) {
      const indent = ' '.repeat(Math.min((bullet[1] ?? '').length, 4))
      blocks.push(`${indent}• ${formatInlineMarkdown(bullet[2] ?? '')}`)
      i += 1
      continue
    }
    blocks.push(formatInlineMarkdown(line))
    i += 1
  }
  return blocks.join('\n').trim()
}

type OpenTag = { name: string; openTag: string }

function scanOpenTags(html: string): OpenTag[] {
  const stack: OpenTag[] = []
  const tagRe = /<(\/?)([a-z]+)(?:\s[^>]*)?>/gi
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(html)) !== null) {
    const closing = match[1] === '/'
    const name = (match[2] ?? '').toLowerCase()
    if (!closing) {
      stack.push({ name, openTag: match[0] })
    } else {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]?.name === name) {
          stack.splice(i, 1)
          break
        }
      }
    }
  }
  return stack
}

function closingTagsFor(stack: readonly OpenTag[]): string {
  let out = ''
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    out += `</${stack[i]!.name}>`
  }
  return out
}

function openingTagsFor(stack: readonly OpenTag[]): string {
  return stack.map((entry) => entry.openTag).join('')
}

function findSafeSplitIndex(text: string, maxLen: number): number {
  if (text.length <= maxLen) {
    return text.length
  }
  const minSplit = Math.floor(maxLen * 0.4)
  let cut = text.lastIndexOf('\n\n', maxLen)
  if (cut < minSplit) {
    cut = text.lastIndexOf('\n', maxLen)
  }
  if (cut < minSplit) {
    cut = text.lastIndexOf(' ', maxLen)
  }
  if (cut < minSplit) {
    cut = maxLen
  }
  // Never split inside an HTML tag or entity.
  const lastOpenLt = text.lastIndexOf('<', cut - 1)
  const lastCloseGt = text.lastIndexOf('>', cut - 1)
  if (lastOpenLt > lastCloseGt && lastOpenLt > 0) {
    cut = lastOpenLt
  }
  const lastAmp = text.lastIndexOf('&', cut - 1)
  const lastSemi = text.lastIndexOf(';', cut - 1)
  if (lastAmp > lastSemi && cut - lastAmp <= 10 && lastAmp > 0) {
    cut = lastAmp
  }
  return cut > 0 ? cut : maxLen
}

/** Splits Telegram HTML into chunks <= maxChars while balancing open tags across chunks. */
export function chunkTelegramHtml(html: string, maxChars = TELEGRAM_MAX_MESSAGE_CHARS): string[] {
  const trimmed = html.trim()
  if (!trimmed) {
    return []
  }
  if (trimmed.length <= maxChars) {
    return [trimmed]
  }
  const chunks: string[] = []
  let remaining = trimmed
  const tagBudgetReserve = 96
  const effectiveMax = Math.max(200, maxChars - tagBudgetReserve)
  while (remaining.length > 0) {
    if (remaining.length <= maxChars) {
      chunks.push(remaining)
      break
    }
    const splitAt = findSafeSplitIndex(remaining, effectiveMax)
    const slice = remaining.slice(0, splitAt).trimEnd()
    const openStack = scanOpenTags(slice)
    chunks.push(`${slice}${closingTagsFor(openStack)}`)
    const tail = remaining.slice(splitAt).replace(/^\n+/, '')
    remaining = tail ? `${openingTagsFor(openStack)}${tail}` : ''
  }
  return chunks.filter((chunk) => chunk.length > 0)
}

export function stripTelegramHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

export function shouldAttachReplyDocument(markdown: string, chunks: readonly string[]): boolean {
  return (
    Buffer.byteLength(markdown, 'utf8') > TELEGRAM_REPLY_DOCUMENT_THRESHOLD_BYTES ||
    chunks.length > TELEGRAM_REPLY_DOCUMENT_MAX_CHUNKS
  )
}

export function buildReplyDocumentSummary(markdown: string, maxChars = 600): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, '[code block]')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= maxChars) {
    return plain
  }
  return `${plain.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
}
