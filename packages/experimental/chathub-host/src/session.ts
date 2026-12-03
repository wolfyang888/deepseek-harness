/** One turn over a signed-in page: submission, completion polling, and deltas. */

import { setTimeout as sleep } from 'node:timers/promises'
import type { WebChatPayload, WebChatRawResponse, WebChatTransportSession } from '@deepseek-ai/dsh-experimental-chathub'
import { BrowserTransportError } from './errors.ts'
import type { SiteDriverConfig, TransportConfig, TurnGate, TurnPage } from './types.ts'

/** Final stable text carried out of a drained answer stream. */
interface TurnContent {
  content: string
}

/** Entities that carry visible text in provider markup, keyed by lower-cased name. */
const ANSWER_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  apos: "'",
}

/**
 * Visible text of one answer markup.
 *
 * Answers are carried as markup so the panel can render their emphasis, lists,
 * tables, code, and images; the turn itself still needs the plain text to tell a
 * prompt echo or a site status line from a real answer. Text-only consumers of
 * a raw response — the LLM adapter route — need the same conversion, so this is
 * exported.
 * @param html - answer container markup.
 * @returns Whitespace-collapsed text without tags.
 */
export function answerTextOf(html: string): string {
  return html
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/giu, ' ')
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&([#0-9a-z]+);/giu, (_match: string, name: string) => ANSWER_ENTITIES[name.toLowerCase()] ?? ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** Block-level tags whose boundary is a real line break in the answer. */
const BLOCK_TAGS = /<\/?(?:p|div|pre|li|ul|ol|tr|table|blockquote|h[1-6]|section|article)\b[^>]*>/giu

/**
 * Visible text of one answer markup, with its line structure kept.
 *
 * A tool call's arguments are JSON, and JSON carries meaning in its whitespace:
 * an `old_string` copied out of an answer must keep its indentation, or an edit
 * that replaces one line misses the file. {@link answerTextOf} is the panel's
 * and the completeness check's conversion — it collapses all whitespace — so
 * the protocol path uses this one instead.
 * @param html - answer container markup.
 * @returns Text with block boundaries as newlines and inner spacing intact.
 */
export function answerMarkupText(html: string): string {
  const withBreaks = html
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/giu, '')
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(BLOCK_TAGS, '\n')
  return withBreaks
    .replace(/<[^>]*>/gu, '')
    .replace(/&([#0-9a-z]+);/giu, (_match: string, name: string) => ANSWER_ENTITIES[name.toLowerCase()] ?? ' ')
    // Trailing spaces are the site's layout, never the model's intent.
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+$/gmu, '')
    // A block boundary is one line break, not one per open and close tag.
    .replace(/\n{2,}/gu, '\n')
    .replace(/^\n+|\n+$/gu, '')
}

/**
 * Convert one answer markup into the Markdown message the loop delivers.
 *
 * The site already rendered the reply's Markdown, so its structure survives
 * only in the DOM: paragraphs are `<p>`, headings `<h2>`, bullets `<li>`, and
 * code `<pre>`. Flattening those into one line of text — which is what the
 * JSON-preserving conversions do — leaves a wall of prose in the transcript,
 * where {@link answerMarkupText} collapses the blank lines Markdown needs
 * between blocks. This conversion restores the blocks the model wrote, and
 * keeps code verbatim so a call block or an `old_string` read from an answer
 * still matches the file byte for byte.
 * @param html - answer container markup.
 * @returns The reply as Markdown, with its paragraphs, headings, lists, and
 * fenced code restored.
 */
export function answerMessageText(html: string): string {
  const clean = html.replace(/<(?:script|style|noscript)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript)>/giu, '')
  const pieces: string[] = []
  const pre = /<pre\b([^>]*)>([\s\S]*?)<\/pre>/giu
  let at = 0
  for (let match = pre.exec(clean); match !== null; match = pre.exec(clean)) {
    pieces.push(proseOf(clean.slice(at, match.index)))
    pieces.push(fenceOf(match[1] ?? '', match[2] ?? ''))
    at = match.index + match[0].length
  }
  pieces.push(proseOf(clean.slice(at)))
  return pieces.join('')
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+$/gmu, '')
    // Markdown needs one blank line between blocks; more is the site's padding.
    .replace(/\n{3,}/gu, '\n\n')
    .replace(/^\n+|\n+$/gu, '')
}

/**
 * Decode the entities a site's serializer writes into markup.
 * @param text - text carrying `&name;` or `&#num;` entities.
 * @returns Text with the entities the answer can carry decoded.
 */
function decodeEntities(text: string): string {
  return text.replace(/&([#0-9a-z]+);/giu, (match: string, name: string) => {
    const key = name.toLowerCase()
    const named = ANSWER_ENTITIES[key]
    if (named !== undefined) return named
    const numeric = key.startsWith('#x') ? Number.parseInt(key.slice(2), 16) : key.startsWith('#') ? Number.parseInt(key.slice(1), 10) : Number.NaN
    if (!Number.isFinite(numeric)) return match
    try {
      return String.fromCodePoint(numeric)
    } catch {
      return match
    }
  })
}

/**
 * Render one block-level run of markup as Markdown prose.
 * @param html - markup outside a code block.
 * @returns Paragraphs, headings, and bullets as Markdown lines.
 */
function proseOf(html: string): string {
  const withBlocks = html
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/giu, (_match: string, level: string, inner: string) => {
      return `\n\n${'#'.repeat(Number(level))} ${inlineText(inner)}\n\n`
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/giu, (_match: string, inner: string) => `\n- ${inlineText(inner)}`)
    .replace(/<(?:br|hr)\s*\/?>/giu, '\n')
    .replace(/<\/(?:p|div|section|article|blockquote|ul|ol|table|thead|tbody|tr|h[1-6])\s*>/giu, '\n\n')
    .replace(/<[^>]*>/gu, '')
  return decodeEntities(withBlocks)
}

/**
 * Render one `<pre>` as a fenced code block.
 * @param attributes - the `<pre>` tag's attributes, for its language hint.
 * @param inner - the code's markup.
 * @returns The block, fenced, with the code's own spacing untouched.
 */
function fenceOf(attributes: string, inner: string): string {
  // The hint sits on the tag or on the `<code>` inside it, depending on site.
  const language = /language-([\w+#.-]+)/iu.exec(attributes)?.[1] ?? /language-([\w+#.-]+)/iu.exec(inner)?.[1] ?? ''
  const code = decodeEntities(inner.replace(/<br\s*\/?>/giu, '\n').replace(/<[^>]*>/gu, '')).replace(/\n+$/u, '')
  return `\n\n\`\`\`${language}\n${code}\n\`\`\`\n\n`
}

/**
 * Visible text of one inline run of markup, on a single line.
 * @param html - markup that carries no block structure.
 * @returns Its text with whitespace collapsed.
 */
function inlineText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/gu, ' ')).replace(/\s+/gu, ' ').trim()
}

/**
 * Consume an answer stream without exposing its deltas.
 * @param stream - deltas produced while an answer stabilizes.
 * @returns Resolves when the stream completes.
 */
async function drain(stream: AsyncIterable<string>): Promise<void> {
  for await (const delta of stream) void delta
}

/**
 * Browser session implementing the ChatHub transport session contract.
 *
 * Turns for one key are serialized through the runtime's gate; completion is
 * decided by the last answer container's text stabilizing over consecutive
 * polls, and streaming only emits text deltas read from that container.
 */
export class PlaywrightChatSession implements WebChatTransportSession {
  /**
   * @param key - provider or conversation key.
   * @param page - signed-in page bound to this key.
   * @param driver - site facts for input, answer, and submission.
   * @param config - turn, poll, and queue policy.
   * @param gate - per-key turn serialization and page release.
   */
  constructor(
    private readonly key: string,
    private page: TurnPage,
    private readonly driver: SiteDriverConfig,
    private readonly config: TransportConfig,
    private readonly gate: TurnGate,
  ) {}

  /** Visible chain of thought collected during the most recent turn. */
  private reasoning = ''

  /**
   * @returns The site's reasoning text for the turn that just finished.
   *
   * Consumers that want a `reasoning_content` channel (the OpenAI-wire
   * gateway) call this after `send`/`watch` returns; it is intentionally not
   * part of the answer markup, where the text would corrupt the reply.
   */
  lastReasoning(): string {
    return this.reasoning
  }

  /**
   * Send one prompt and wait for the site's complete answer.
   * @param payload - provider-normalized page payload.
   * @returns The raw answer before normalization.
   */
  async send(payload: WebChatPayload): Promise<WebChatRawResponse> {
    const release = await this.gate.acquireTurn(this.key, this.config.maxQueuedTurns)
    try {
      await this.ensurePage()
      await this.attachFor(payload)
      const baseline = await this.answerNow(payload.prompt)
      await this.page.submit(payload.prompt, this.driver, this.config.typeDelayMs)
      const collected: TurnContent = { content: '' }
      await drain(this.streamUntilComplete(payload.prompt, collected, baseline, 'deltas'))
      return {
        content: collected.content,
        finishReason: 'stop',
        ...this.reasoning.length > 0 ? { metadata: { reasoning: this.reasoning } } : {},
      }
    } finally {
      release()
    }
  }

  /**
   * Send one prompt and yield text deltas as the answer container grows.
   * @param payload - provider-normalized page payload.
   * @returns Text deltas in page order.
   */
  async *stream(payload: WebChatPayload): AsyncIterable<string> {
    const release = await this.gate.acquireTurn(this.key, this.config.maxQueuedTurns)
    try {
      await this.ensurePage()
      await this.attachFor(payload)
      const baseline = await this.answerNow(payload.prompt)
      await this.page.submit(payload.prompt, this.driver, this.config.typeDelayMs)
      yield* this.streamUntilComplete(payload.prompt, { content: '' }, baseline, 'deltas')
    } finally {
      release()
    }
  }

  /**
   * Send one prompt and yield the answer container's complete markup on every
   * poll. Each item replaces the previous one; the last item is the stable
   * answer.
   * @param payload - provider-normalized page payload.
   * @returns Full answer markup as it stands, once per poll.
   */
  async *watch(payload: WebChatPayload): AsyncIterable<string> {
    const release = await this.gate.acquireTurn(this.key, this.config.maxQueuedTurns)
    try {
      await this.ensurePage()
      await this.attachFor(payload)
      const baseline = await this.answerNow(payload.prompt)
      await this.page.submit(payload.prompt, this.driver, this.config.typeDelayMs)
      // The last yielded snapshot is the stabilized answer: stabilization only
      // counts polls that read unchanged text, so the changing poll before
      // them always yielded the final markup.
      yield* this.streamUntilComplete(payload.prompt, { content: '' }, baseline, 'snapshots')
    } finally {
      release()
    }
  }

  /**
   * Replace a page the shared browser closed before this turn starts.
   *
   * A `managed` service that is signed in through a login window replaces its
   * whole context: the headful context must stay, so every other key's page is
   * closed with it. The provider keeps this session object, so without this
   * check the next turn reads the dead page and fails as
   * `chathub-browser-unavailable` — reported to the user as one provider being
   * temporarily unavailable although the site is fine and still signed in.
   * @returns Resolves when a page bound to this key is open and signed in.
   * @throws BrowserTransportError with `chathub-signed-out` when the reopened
   *   page has no session, or `chathub-browser-unavailable` when it cannot open.
   */
  private async ensurePage(): Promise<void> {
    if (!this.page.isClosed()) return
    const page = await this.gate.acquire(this.key, this.driver)
    const signedIn = await page.waitForInput(this.driver, this.config.loginTimeoutMs, this.config.pollMs)
    if (!signedIn) {
      await page.close()
      throw new BrowserTransportError('chathub-signed-out', `${this.key}: the reopened page is not signed in`)
    }
    this.page = page
  }

  /**
   * Put this turn's attachments on the page before its prompt is typed.
   *
   * The payload carries base64; the transport decodes it once, here, so
   * nothing above this layer handles file bytes and nothing below it handles
   * text.
   * @param payload - the turn being sent.
   * @returns Resolves when the page has taken every file.
   */
  private async attachFor(payload: WebChatPayload): Promise<void> {
    const files = payload.attachments
    if (files === undefined || files.length === 0) return
    await this.page.attach(
      files.map(file => ({
        name: file.name,
        mimeType: file.mimeType,
        buffer: Buffer.from(file.data, 'base64'),
      })),
      this.driver,
    )
  }

  /** @returns Resolves when the page is released. */
  async close(): Promise<void> {
    await this.gate.release(this.key)
  }

  /**
   * Poll the answer container until its text stabilizes, yielding what the
   * mode names: growth-suffix deltas (a mid-answer rewrite yields the full
   * container as one delta), or complete snapshots that each replace the
   * previous item.
   *
   * A site's answer selector is a class name, not a promise: a landing page,
   * a recommendation card, or the previous turn can occupy the same node, and
   * reading it as this turn's answer ends the loop on text the model never
   * wrote. Whatever the container held before the prompt was submitted is
   * therefore not an answer, and the turn waits until it changes.
   * @param prompt - rendered prompt whose echo is not an answer.
   * @param collected - receives the final stable text when the turn completes.
   * @param baseline - container text read just before submission.
   * @param mode - `deltas` for suffix growth, `snapshots` for full markup.
   * @returns What the mode names, in page order.
   */
  private async *streamUntilComplete(
    prompt: string,
    collected: TurnContent,
    baseline: string,
    mode: 'deltas' | 'snapshots',
  ): AsyncIterable<string> {
    const pollMs = this.driver.pollMs ?? this.config.pollMs
    const stablePolls = this.driver.stablePolls ?? this.config.stablePolls
    // The turn budget is an *idle* budget, not a wall clock: a deep-thinking
    // site can reason for minutes and then stream a long reply, and every
    // observable page change renews it. The hard ceiling only stops a site
    // that keeps mutating forever without ever settling.
    const hardDeadline = Date.now() + this.config.turnTimeoutMs * 3
    let deadline = Date.now() + this.config.turnTimeoutMs
    let lastText = baseline
    let stable = 0
    let emitted = ''
    let lastBodyLength = -1
    this.reasoning = ''
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        // A reply that landed but never reached its last stable poll is still
        // an answer. Handing it back beats discarding a turn the site finished.
        if (lastText !== baseline && lastText.length > 0) {
          collected.content = lastText
          await this.collectReasoning()
          return
        }
        throw new BrowserTransportError(
          'chathub-turn-timeout',
          `${this.key}: answer did not stabilize within ${this.config.turnTimeoutMs}ms`,
        )
      }
      await sleep(Math.min(pollMs, remaining))
      await this.assertNotSignedOut()
      const current = this.answerFrom(
        await this.page.answerHtml(this.driver.answer, this.driver.answerBody),
        prompt,
      )
      const body = answerTextOf(await this.page.bodyMarkup())
      // Some sites keep a busy label visible while they fill the answer slot
      // with intermediate status cards. Those cards can sit unchanged for
      // several polls, so stability alone would end the turn on one of them.
      // While the site says it is still working, keep polling and renew the
      // idle deadline instead of accepting the answer slot.
      if (this.driver.working !== undefined
        && new RegExp(this.driver.working, 'i').test(body)) {
        if (Date.now() < hardDeadline) deadline = Date.now() + this.config.turnTimeoutMs
        stable = 0
        lastText = current
        continue
      }
      // Unchanged means the site has not started this turn's answer yet.
      // The answer selector keeps a thinking card out, so while a site works
      // its last answer reads unchanged; a changing page body (or the site's
      // status phrase) then proves it is busy, not stuck.
      if (current === baseline) {
        // An empty body reads as pending only because the remainder is empty;
        // require a non-empty body so a page that returned nothing does not
        // reset the deadline forever.
        const active = body.length > 0
          && (body.length !== lastBodyLength
            || (this.driver.pending !== undefined && this.isPending(body, this.driver.pending)))
        lastBodyLength = body.length
        if (active && Date.now() < hardDeadline) deadline = Date.now() + this.config.turnTimeoutMs
        stable = 0
        continue
      }
      // The reply is being written. Renewing on each changed poll is what keeps
      // a long streaming answer alive: previously the budget ran from submit
      // time, so a site that started writing late was cut off mid-sentence.
      if (current !== lastText && Date.now() < hardDeadline) {
        deadline = Date.now() + this.config.turnTimeoutMs
      }
      if (current.length > 0 && current === lastText) stable += 1
      else stable = 0
      lastText = current
      if (stable >= stablePolls) {
        collected.content = lastText
        await this.collectReasoning()
        return
      }
      if (current.length === 0) continue
      if (mode === 'snapshots') {
        if (current !== emitted) {
          emitted = current
          yield current
        }
        continue
      }
      if (current.startsWith(emitted) && current.length > emitted.length) {
        const delta = current.slice(emitted.length)
        emitted = current
        yield delta
      } else if (current !== emitted) {
        emitted = current
        yield current
      }
    }
  }

  /**
   * Read the answer container as it stands right now.
   * @param prompt - rendered prompt whose echo is not an answer.
   * @returns The container's current text, or an empty string when unreadable.
   */
  private async answerNow(prompt: string): Promise<string> {
    return this.answerFrom(await this.page.answerHtml(this.driver.answer, this.driver.answerBody), prompt)
  }

  /**
   * Reject a page that navigated to a login path or showed the site's
   * signed-out wall mid-turn. A page that merely closed is a browser
   * lifecycle failure, not a sign-out, so it carries the browser token.
   * @throws BrowserTransportError with `chathub-signed-out` or
   * `chathub-browser-unavailable`.
   */
  private async assertNotSignedOut(): Promise<void> {
    if (this.page.isClosed()) {
      throw new BrowserTransportError('chathub-browser-unavailable', `${this.key}: page closed during the turn`)
    }
    if (this.driver.signedOutPath !== undefined) {
      let path = ''
      try {
        path = new URL(this.page.url()).pathname
      } catch {
        // An unparsable URL means the page left the site; report the same signed-out token.
        throw new BrowserTransportError('chathub-signed-out', `${this.key}: page navigated off-site`)
      }
      if (new RegExp(this.driver.signedOutPath, 'i').test(path)) {
        throw new BrowserTransportError('chathub-signed-out', `${this.key}: redirected to a login path`)
      }
    }
    // A wall that appears after submission — a session expiring or a guest
    // gate locking generation — never changes the URL, so the path check
    // alone would let the turn burn its whole timeout on an answer the site
    // will never produce.
    if (this.driver.loginWall !== undefined && await this.page.wallVisible(this.driver.loginWall)) {
      throw new BrowserTransportError('chathub-signed-out', `${this.key}: the site's signed-out wall is up`)
    }
    // A site judged by its session cookie expires by dropping that cookie,
    // with no wall element stable enough to name.
    if (this.driver.loginCookie !== undefined && !(await this.page.cookiePresent(this.driver.loginCookie))) {
      throw new BrowserTransportError('chathub-signed-out', `${this.key}: the session cookie is gone`)
    }
  }

  /**
   * Read the site's visible reasoning blocks once, after the reply settled.
   *
   * A missing driver declaration or a selector the site changed is not a turn
   * failure: the answer still stands, only the reasoning channel stays empty.
   * @returns Resolves once the reasoning text has been cached.
   */
  private async collectReasoning(): Promise<void> {
    if (this.driver.reasoning === undefined) return
    try {
      const markup = await this.page.reasoningHtml(this.driver.reasoning, this.driver.reasoningExpand)
      // Each block is converted on its own so the site's thinking steps stay
      // separated instead of collapsing into one wall of prose.
      this.reasoning = markup
        .split('\n\n')
        .map(part => answerMarkupText(part))
        .filter(part => part.length > 0)
        .join('\n\n')
    } catch {
      this.reasoning = ''
    }
  }

  /**
   * Treat the prompt echo, a thinking placeholder, or an empty container as
   * "no answer yet".
   * @param html - markup read from the answer container.
   * @param prompt - rendered prompt.
   * @returns The answer markup, or an empty string.
   */
  private answerFrom(html: string, prompt: string): string {
    if (html.length === 0) return ''
    const normalized = answerTextOf(html)
    const promptNormalized = prompt.replace(/\s+/g, ' ').trim()
    if (normalized === promptNormalized) return ''
    // A site's "thinking" placeholder sits in the same container and can stay
    // unchanged for several polls; counting it as an answer ends the turn with
    // the placeholder instead of the reply that follows it.
    if (this.driver.pending !== undefined && this.isPending(normalized, this.driver.pending)) return ''
    return html
  }

  /**
   * Whether the answer slot holds nothing but the site's working status.
   * @param normalized - whitespace-normalized answer text.
   * @param pattern - the driver's status-phrase pattern.
   * @returns true when removing the status phrases leaves only punctuation.
   */
  private isPending(normalized: string, pattern: string): boolean {
    const remainder = normalized
      .replace(new RegExp(pattern, 'gi'), '')
      .replace(/[\s·•,，.。:：;；!！?？~～|/\\\-—_]+/g, '')
    return remainder.length === 0
  }
}
