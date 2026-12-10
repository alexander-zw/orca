import { describe, expect, it } from 'vitest'
import {
  buildReplyDocumentSummary,
  chunkTelegramHtml,
  escapeTelegramHtml,
  markdownToTelegramHtml,
  shouldAttachReplyDocument,
  stripTelegramHtml,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'

describe('telegram-format', () => {
  it('escapes HTML, formats inline markdown, rejects unsafe URL schemes, and converts tables into phone cards', () => {
    expect(escapeTelegramHtml('<script>&"test"</script>')).toBe(
      '&lt;script&gt;&amp;"test"&lt;/script&gt;'
    )

    const md = [
      '## Deploy Status',
      '',
      'Check **staging** with `pnpm test` and [docs](https://example.com/a?x=1&y=2).',
      'Skip [bad](javascript:alert(1)).',
      '',
      '| Service | State | Latency |',
      '| --- | --- | --- |',
      '| API | Healthy | 42ms |',
      '| Worker | Degraded | 310ms |',
      '',
      '> Queued jobs are draining.',
      '',
      '```ts',
      'const ok = a < b && c > d',
      '```'
    ].join('\n')

    const html = markdownToTelegramHtml(md)
    expect(html).toContain('<b>Deploy Status</b>')
    expect(html).toContain('<b>staging</b>')
    expect(html).toContain('<code>pnpm test</code>')
    expect(html).toContain('<a href="https://example.com/a?x=1&amp;y=2">docs</a>')
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain('Skip bad (javascript:alert(1)).')
    expect(html).toContain('• <b>API</b>\n  State: Healthy\n  Latency: 42ms')
    expect(html).toContain('• <b>Worker</b>\n  State: Degraded\n  Latency: 310ms')
    expect(html).toContain('<blockquote>Queued jobs are draining.</blockquote>')
    expect(html).toContain(
      '<pre><code class="language-ts">const ok = a &lt; b &amp;&amp; c &gt; d</code></pre>'
    )
    expect(stripTelegramHtml(html)).toContain('const ok = a < b && c > d')
  })

  it('splits long HTML under 4,096 chars and balances open <pre><code> tags across chunks', () => {
    const codeLines = Array.from({ length: 120 }, (_, i) => `line_${i} = "value_${i}_abcdef"`).join(
      '\n'
    )
    const html = markdownToTelegramHtml(`Intro\n\n\`\`\`ts\n${codeLines}\n\`\`\`\n\nDone.`)

    const chunks = chunkTelegramHtml(html, 900)
    expect(chunks.length).toBeGreaterThan(2)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(900)
      const preOpen = (chunk.match(/<pre>/g) ?? []).length
      const preClose = (chunk.match(/<\/pre>/g) ?? []).length
      const codeOpen = (chunk.match(/<code\b[^>]*>/g) ?? []).length
      const codeClose = (chunk.match(/<\/code>/g) ?? []).length
      expect(preOpen).toBe(preClose)
      expect(codeOpen).toBe(codeClose)
    }
    expect(
      chunkTelegramHtml(html, TELEGRAM_MAX_MESSAGE_CHARS).every(
        (c) => c.length <= TELEGRAM_MAX_MESSAGE_CHARS
      )
    ).toBe(true)
  })

  it('triggers reply.md upload for replies over 12 KB or more than 3 chunks', () => {
    const shortMd = 'All checks passed.'
    expect(shouldAttachReplyDocument(shortMd, [shortMd])).toBe(false)

    const longMd = 'x'.repeat(13 * 1024)
    expect(shouldAttachReplyDocument(longMd, ['a'])).toBe(true)
    expect(shouldAttachReplyDocument(shortMd, ['1', '2', '3', '4'])).toBe(true)
    expect(buildReplyDocumentSummary('a '.repeat(500), 100).length).toBeLessThanOrEqual(100)
  })
})
