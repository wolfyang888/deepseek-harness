/** Host transport configuration, page-driver facts, and browser automation faces. */

import type {
  ChatAttachment,
  ChatMessage,
  IModelProvider,
  ModelCapabilities,
  ModelKind,
  ProviderErrorCode,
  ProviderHealth,
} from '@deepseek-ai/dsh-experimental-chathub'

/** One site's selectors, entry URL, and completion rules. */
export interface SiteDriverConfig {
  /** Chat entry URL. */
  url: string
  /** Chat input: a `textarea` or contenteditable element. */
  input: string
  /** Assistant answer containers; the last one is the current answer. */
  answer: string
  /**
   * Optional element inside the last answer container that carries the reply
   * text itself.
   *
   * A card container is as wide as the site's layout needs: on Qianwen the same
   * wrap holds the thinking card, the tool/workflow card, and the reply, so
   * reading the wrap returns all three run together. The last match of this
   * selector inside the last container is the answer body; when it matches
   * nothing, the container itself is read.
   */
  answerBody?: string
  /**
   * Optional selector for the site's visible reasoning / thinking blocks.
   *
   * These are deliberately kept out of `answer` (which must contain only the
   * reply), but a client still wants them: the host reads every match and
   * exposes the joined text as the turn's reasoning, which the gateway emits
   * as `reasoning_content` deltas.
   */
  reasoning?: string
  /** Element that only appears on a signed-out wall. */
  loginWall?: string
  /**
   * Cookie whose presence proves a signed-in session, such as Doubao's
   * `sessionid`.
   *
   * Some sites render the composer for a guest too, so a visible input proves
   * nothing and no wall element is stable across their DOM churn: those sites
   * are detected by this cookie instead, at every checkpoint that judges
   * sign-in — opening a page, the login window's success poll, a send the
   * site dropped, and the mid-turn wall checks.
   */
  loginCookie?: string
  /** Path pattern identifying a login or logout redirect; matched case-insensitively. */
  signedOutPath?: string
  /** Key that submits the rendered prompt. */
  submitKey: string
  /**
   * Selector for the site's send button; tried before {@linkcode submitKey}.
   *
   * Some composers ignore a synthetic Enter entirely — Qianwen's editor only
   * sends through its send button — so a driver names the button here and the
   * key press stays as the fallback when the button is absent or disabled.
   */
  submitButton?: string
  /**
   * Pattern for text that only means the site is still working, such as a
   * "thinking" placeholder. Matches are removed before judging, so text that
   * leaves only punctuation counts as pending while a real answer that merely
   * mentions the phrase still counts as an answer.
   */
  pending?: string
  /**
   * Pattern for the site's own busy indicator, matched against the whole page.
   *
   * Some sites keep a visible "working" label up while the reply is being
   * prepared, and fill the answer slot with intermediate status cards in the
   * meantime. Those cards can stay unchanged long enough to look stable; a
   * turn must not finish while the site still says it is working. While the
   * pattern matches, the host keeps polling and renews the idle deadline
   * instead of accepting the answer slot.
   */
  working?: string
  /**
   * Optional control whose click reveals the site's collapsed work steps.
   *
   * A deep-thinking site hides its chain of thought behind a toggle. Reading
   * the reasoning blocks before opening it returns markup with no text, so the
   * host clicks this once when the newest block reads empty.
   */
  reasoningExpand?: string
  /**
   * Optional `input[type=file]` selector accepting the turn's attachments.
   *
   * A site whose paper clip opens the operating system's picker cannot be
   * automated through that button; setting this hidden input leaves the site
   * exactly as a real pick does. When several inputs match, the host picks one
   * whose `accept` attribute admits every file — a page can ship an image-only
   * input ahead of the document one, and the site silently drops a file its own
   * input never accepted. A driver with neither this nor an
   * {@linkcode SiteDriverConfig.uploadTrigger} declares attachments unsupported.
   */
  fileInput?: string
  /**
   * Optional control that opens the site's attachment menu.
   *
   * Some sites mount no file input until their upload menu opens (gemini
   * mounts three), and others only start a real pick from a menu entry
   * (chatgpt, doubao, qianwen). Clicking the control the way a user does keeps
   * the upload on the site's own path, so the files bind to the next message
   * exactly as a hand-picked file does.
   */
  uploadTrigger?: string
  /**
   * Optional entry inside that menu which starts the file pick.
   *
   * Naming it also keeps the host off stray inputs the page mounts for other
   * features: chatgpt ships four `input[type=file]` nodes, three of them
   * image-only, and a document set on the wrong one is dropped without an
   * error while the turn goes on to ask about a file that was never there
   * (2026-11-24).
   */
  uploadMenuItem?: string
  /**
   * Milliseconds the site gets to bind picked attachments to the next message.
   *
   * The composer accepts the prompt the instant the files are picked while the
   * upload is still running, and sending then drops the files; this window
   * runs between the pick and the first keystroke.
   */
  uploadSettleMs?: number
  /**
   * Optional indicator the site shows while it is still ingesting an attached
   * file.
   *
   * The attachment chip appears the instant the pick is answered, so its
   * presence says nothing about readiness. Gemini keeps a `mat-spinner` inside
   * that chip until the bytes are stored and parsed, and sends nothing in the
   * meantime while its send button stays visible and enabled — the control
   * claims "ready" and both the click and the Enter are ignored (2026-11-26:
   * a 112KB .docx kept it spinning for 15s, longer than the submit retries).
   * Naming the indicator lets the host wait for the site instead of guessing at
   * a fixed settle window.
   */
  uploadBusy?: string
  /** Stable polls required before an answer counts as finished; defaults to the service value. */
  stablePolls?: number
  /** Milliseconds between answer polls; defaults to the service value. */
  pollMs?: number
  /**
   * Characters the site's composer accepts in one insertion.
   *
   * Composers cap input length silently — Qianwen's editor keeps the first
   * 10 000 characters of an insertion and drops the rest — and a head-only
   * read-back cannot see that. The adapter clamps its render budget to this
   * ceiling, and the submit read-back checks the prompt's tail arrived.
   */
  maxPromptChars?: number
}

/** Provider-id keyed site drivers. */
export type SiteDrivers = Record<string, SiteDriverConfig>

/** Browser ownership mode and launch inputs. */
export type BrowserRuntimeConfig =
  | {
    /** The Host launches and owns a persistent Chrome profile. */
    mode: 'managed'
    /** Persistent Chrome profile directory; required and never defaulted. */
    profileDir: string
    /** Chrome binary to launch; omitted searches the platform's well-known Chrome/Chromium locations. */
    executablePath?: string
    /** Run without a visible window. */
    headless: boolean
    /** Proxy URL the launched Chrome uses for every request; omitted connects directly. */
    proxy?: string
  }
  | {
    /** The Host attaches to a Chrome the user already runs. */
    mode: 'cdp'
    /** Profile directory whose lock prevents a second Host from using it. */
    profileDir: string
    /** Remote debugging endpoint of the user's already running Chrome. */
    cdpEndpoint: string
    /** Report only; the connected browser keeps its own window mode. */
    headless: boolean
  }

/** Timing and queue policy shared by the transport, sessions, and pages. */
export interface TransportConfig {
  /** Milliseconds `open` waits for the chat input before reporting a signed-out site. */
  loginTimeoutMs: number
  /** Hard cap on one turn. */
  turnTimeoutMs: number
  /** Cap on one page operation. */
  actionTimeoutMs: number
  /** Milliseconds between answer polls. */
  pollMs: number
  /** Stable polls required before an answer counts as finished. */
  stablePolls: number
  /** Turns allowed to wait behind the active turn for one key. */
  maxQueuedTurns: number
  /** Milliseconds between keystrokes when typing a prompt. */
  typeDelayMs: number
}

/** Named anti-abuse envelopes; see {@linkcode PACING_PRESETS}. */
export type PacingProfile = 'conservative' | 'balanced' | 'responsive' | 'off'

/** A composer-independent pacing envelope for one site's turns. */
export interface PacingPolicy {
  /** Minimum milliseconds between two turn starts on the same site. */
  minTurnGapMs: number
  /** Turn starts allowed inside one rolling hour; 0 removes the cap. */
  maxTurnsPerHour: number
  /** Longest wait the governor performs before refusing the turn. */
  maxWaitMs: number
}

/** Configured pacing: a profile, per-field overrides, or both. */
export interface PacingConfig {
  /** Shipped envelope to start from; defaults to `conservative`. */
  profile?: PacingProfile
  /** Overrides the profile's minimum gap. */
  minTurnGapMs?: number
  /** Overrides the profile's hourly budget. */
  maxTurnsPerHour?: number
  /** Overrides the profile's longest tolerated wait. */
  maxWaitMs?: number
}

/** Service configuration after schema defaults have been applied. */
export interface Config extends TransportConfig {
  /** Browser ownership mode and launch inputs. */
  browser: BrowserRuntimeConfig
  /** Provider-id keyed partial overrides of the shipped site drivers. */
  drivers?: Record<string, Partial<SiteDriverConfig>>
  /** Anti-abuse envelope applied to every site turn; omitted keeps the default profile. */
  pacing?: PacingConfig
}

/** Service configuration with the driver-override map and pacing policy resolved. */
export interface ResolvedConfig extends Omit<Config, 'pacing'> {
  drivers: Record<string, Partial<SiteDriverConfig>>
  pacing: PacingPolicy
}

/** One registered provider's identity and current health. */
export interface WebChatProviderView {
  id: string
  name: string
  kind: ModelKind
  capabilities: ModelCapabilities
  health: ProviderHealth
}

/** Provider identity with the driver and adapter the host built for it. */
export interface WebChatTarget {
  driver: SiteDriverConfig
  provider: IModelProvider
}

/** Answer container handle used by session polling. */
export interface BrowserLocatorLike {
  /**
   * @param options - optional operation timeout.
   * @returns Whether any element matching this locator is visible.
   */
  isVisible(options?: { timeout?: number }): Promise<boolean>
  /**
   * @param options - optional operation timeout.
   * @returns The element box, or `null` when no element matches.
   */
  boundingBox(options?: { timeout?: number }): Promise<{ x: number; y: number; width: number; height: number } | null>
  /**
   * @param options - optional operation timeout.
   * @returns The element's inner markup, which keeps an answer's formatting.
   */
  innerHTML(options?: { timeout?: number }): Promise<string>
  /**
   * @param name - attribute name.
   * @param options - optional operation timeout.
   * @returns The attribute value, or `null` when the element lacks it.
   */
  getAttribute(name: string, options?: { timeout?: number }): Promise<string | null>
}

/** Locator face the page wrapper drives. */
export interface BrowserInputLike extends BrowserLocatorLike {
  /** @returns The first matching element locator. */
  first(): BrowserInputLike
  /** @returns The number of matching elements. */
  count(): Promise<number>
  /**
   * @returns Whether the matching element is in its disabled state.
   */
  isDisabled(options?: { timeout?: number }): Promise<boolean>
  /**
   * Click the matching element.
   * @param options - optional click options such as a timeout.
   */
  click(options?: { timeout?: number }): Promise<void>
  /**
   * @param index - zero-based element index.
   * @returns The locator for that element.
   */
  nth(index: number): BrowserInputLike
  /**
   * @param selector - CSS selector resolved inside this element.
   * @returns A locator over matching descendants.
   */
  locator(selector: string): BrowserInputLike
}

/**
 * A file pick the page started itself.
 *
 * Answering it is the same as choosing files in the operating system's dialog:
 * the site's own change handler receives the files, so its upload, preview,
 * and message binding all run as they do for a hand-picked file.
 */
export interface FileChooserLike {
  /**
   * @param files - decoded attachments in pick order.
   * @param options - optional operation timeout.
   * @returns Resolves when the site has the files.
   */
  setFiles(files: readonly FilePayloadLike[], options?: { timeout?: number }): Promise<void>
}

/** One browser page or tab. */
export interface BrowserPageLike {
  /** @returns Whether the page has been closed. */
  isClosed(): boolean
  /** @returns The current absolute page URL. */
  url(): string
  /** @returns The context this page belongs to, which owns the cookies. */
  context(): BrowserContextLike
  /**
   * @param selector - CSS selector to resolve.
   * @returns A locator over matching elements.
   */
  locator(selector: string): BrowserInputLike
  /**
   * @param url - destination URL.
   * @param options - navigation timeout and readiness target.
   * @returns Resolves when the document is ready.
   */
  goto(url: string, options?: { timeout?: number; waitUntil?: 'domcontentloaded' }): Promise<unknown>
  /**
   * Wait for an event the page reports, so a pick the site starts itself can
   * be answered instead of guessed at.
   *
   * The event name stays a plain string and the result untyped because
   * Playwright declares one overload per event with its own result; a
   * literal-typed member would reject a real `Page`. Only `filechooser` is
   * used, and the caller narrows the result.
   * @param event - event name.
   * @param options - longest wait.
   * @returns Whatever the event reported.
   */
  waitForEvent?(event: string, options?: { timeout?: number }): Promise<unknown>
  /** @returns Resolves when the page is closed. */
  close(): Promise<void>
  /**
   * Raise the page's window and give it focus.
   * @returns Resolves when the activation request is delivered.
   */
  bringToFront(): Promise<void>
  /** Mouse operations on the page viewport. */
  mouse: {
    /**
     * @param x - viewport x coordinate.
     * @param y - viewport y coordinate.
     * @param options - click delay.
     * @returns Resolves when the click is delivered.
     */
    click(x: number, y: number, options?: { delay?: number }): Promise<void>
  }
  /** Keyboard operations on the focused element. */
  keyboard: {
    /**
     * @param text - text to type.
     * @param options - per-key delay.
     * @returns Resolves when typing finishes.
     */
    type(text: string, options?: { delay?: number }): Promise<void>
    /**
     * Insert text in one IME-style insertion without key events, so newline
     * characters never reach the site as Enter presses.
     * @param text - text to insert.
     * @returns Resolves when the insertion is delivered.
     */
    insertText(text: string): Promise<void>
    /**
     * @param key - key name to press.
     * @returns Resolves when the key is delivered.
     */
    press(key: string): Promise<void>
  }
}

/** Browser context shared by every open page. */
export interface BrowserContextLike {
  /** @returns Pages currently open in this context. */
  pages(): BrowserPageLike[]
  /** @returns A newly opened page. */
  newPage(): Promise<BrowserPageLike>
  /**
   * @returns The context's cookies; a driver's {@linkcode SiteDriverConfig.loginCookie}
   * is looked up here to judge whether the site session is signed in.
   */
  cookies(): Promise<readonly { name: string }[]>
  /** @returns Resolves when the context is closed. */
  close(): Promise<void>
  /**
   * @returns The browser that owns this context, or null when none is attached;
   * callers use its connection state to judge whether pages can still be opened.
   */
  browser?(): { isConnected(): boolean } | null
  /**
   * @param timeout - default timeout for page operations.
   */
  setDefaultTimeout(timeout: number): void
}

/** Browser attached over CDP. */
export interface ConnectedBrowserLike {
  /** @returns Contexts the connected browser already owns. */
  contexts(): BrowserContextLike[]
  /** @returns A newly created context. */
  newContext(): Promise<BrowserContextLike>
  /** @returns Resolves when the connection is released. */
  close(): Promise<void>
}

/** Chromium launcher face the runtime consumes. */
export interface ChromiumLauncher {
  /**
   * @param profileDir - persistent profile directory.
   * @param options - launch flags.
   * @returns The launched persistent context.
   */
  launchPersistentContext(profileDir: string, options: LaunchOptions): Promise<BrowserContextLike>
  /**
   * @param endpoint - remote debugging endpoint.
   * @returns The attached browser.
   */
  connectOverCDP(endpoint: string): Promise<ConnectedBrowserLike>
}

/** Launch flags for a managed persistent context. */
export interface LaunchOptions {
  headless: boolean
  viewport: null
  args: string[]
  executablePath?: string
}

/** Decoded attachment bytes the page hands to the site's upload input. */
export interface FilePayloadLike {
  /** Filename the site shows in the composer. */
  name: string
  /** MIME type the site's upload input validates against. */
  mimeType: string
  /** Raw file bytes, decoded once from the payload's base64. */
  buffer: Uint8Array
}

/** Page operations one turn needs. */
export interface TurnPage {
  /** @returns Whether the page has been closed. */
  isClosed(): boolean
  /** @returns The current absolute page URL. */
  url(): string
  /**
   * @param selector - answer container selector.
   * @param body - optional reply-body selector read inside the last container.
   * @returns The last answer's markup, or an empty string when none exists.
   */
  answerHtml(selector: string, body?: string): Promise<string>
  /**
   * @returns The whole page body's markup, used to tell a site that is still
   *   thinking from one that went quiet while its last answer reads unchanged.
   */
  bodyMarkup(): Promise<string>
  /**
   * @param selector - reasoning-block selector declared by the driver.
   * @param expand - optional control opened before the blocks are read, so a
   *   site that collapses its work steps still yields their text.
   * @returns The markup of every matching block joined together, or an empty
   *   string when the site shows none; the session converts it to text.
   */
  reasoningHtml(selector: string, expand?: string): Promise<string>
  /**
   * Upload files through the site's attachment input before the prompt is typed.
   * @param files - decoded attachments in pick order.
   * @param driver - site facts: the upload input and its settle window.
   * @returns Resolves when the site has taken every file.
   */
  attach(files: readonly FilePayloadLike[], driver: SiteDriverConfig): Promise<void>
  /**
   * @param selector - signed-out wall selector.
   * @returns Whether the wall is currently visible.
   */
  wallVisible(selector: string): Promise<boolean>
  /**
   * @param name - cookie name the driver declares as its session proof.
   * @returns Whether the context carries that cookie; sites without one skip it.
   */
  cookiePresent(name: string): Promise<boolean>
  /**
   * @param prompt - rendered prompt to type.
   * @param driver - site facts for input and submission.
   * @param typeDelayMs - delay between keystrokes.
   * @returns Resolves when the prompt is submitted.
   */
  submit(prompt: string, driver: SiteDriverConfig, typeDelayMs: number): Promise<void>
}

/** Page handle the transport opens and releases. */
export interface ChatPageHandle extends TurnPage {
  /**
   * Navigate to a site's chat entry.
   * @param url - destination URL.
   * @returns Resolves when the document is ready; rejects with a classified
   *   transport failure when the navigation times out or the site is unreachable.
   */
  goto(url: string): Promise<void>
  /**
   * Wait for a signed-in composer, stopping early on a signed-out wall or
   * cancellation.
   *
   * A visible input alone proves nothing for a site whose driver declares a
   * {@linkcode SiteDriverConfig.loginCookie}: its guest pages render the
   * composer while the session is not signed in, so the cookie must be present
   * before this wait reports the page ready.
   * @param driver - site facts: input selector, wall selector, session cookie.
   * @param timeoutMs - longest wait for the signed-in composer.
   * @param pollMs - delay between visibility checks.
   * @param signal - cancels the wait.
   * @returns `true` when the chat input is visible, and the session cookie is
   * present when the site declares one, before the deadline.
   */
  waitForInput(
    driver: SiteDriverConfig,
    timeoutMs: number,
    pollMs: number,
    signal?: AbortSignal,
    options?: { readonly awaitingSignIn?: boolean },
  ): Promise<boolean>
  /** @returns Resolves when the page is closed. */
  close(): Promise<void>
  /**
   * Raise the page's window and give it focus, so a manual sign-in page is not
   * left behind the window the user is working in.
   * @returns Resolves when the activation request is delivered.
   */
  bringToFront(): Promise<void>
}

/** Per-key turn serialization the session uses. */
export interface TurnGate {
  /**
   * @param key - provider or conversation key.
   * @param driver - site facts for navigation of a reopened page.
   * @returns The reusable signed-in page for that key.
   */
  acquire(key: string, driver: SiteDriverConfig): Promise<ChatPageHandle>
  /**
   * @param key - provider or conversation key.
   * @param maxQueuedTurns - turns allowed to wait behind the active turn.
   * @returns A lease that must be released when the turn settles.
   */
  acquireTurn(key: string, maxQueuedTurns: number): Promise<() => void>
  /**
   * @param key - page key to release.
   * @returns Resolves when the page is closed.
   */
  release(key: string): Promise<void>
}

/** Runtime face the transport drives. */
export interface TransportRuntime extends TurnGate {
  /**
   * @param providerId - provider whose site page the user signs in on.
   * @param driver - site facts for navigation.
   * @param timeoutMs - longest wait for the chat input.
   * @param signal - cancels the wait.
   * @returns Whether the site reported a signed-in session.
   */
  login(providerId: string, driver: SiteDriverConfig, timeoutMs: number, signal: AbortSignal): Promise<boolean>
  /** @returns Resolves when every page and browser resource is released. */
  dispose(): Promise<void>
}

/** Lifecycle state of one ChatHub session as the panel shows it. */
export type SessionStatus = 'idle' | 'thinking' | 'tool-running' | 'waiting' | 'done' | 'failed'

/** Connection state of one provider as the panel shows it; `expired` maps to `needs-auth`. */
export type ProviderStatus = 'not-started' | 'ready' | 'needs-auth' | 'failed'

/** One provider row of the panel's provider selector. */
export interface ChatHubProviderView {
  id: string
  name: string
  kind: ModelKind
  capabilities: ModelCapabilities
  status: ProviderStatus
  /** Stable failure category when the last probe could not confirm readiness. */
  failureReason?: ProviderErrorCode
}

/** One session row of the panel's session list. */
export interface ChatHubSessionSummary {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  currentProvider: string
  status: SessionStatus
  /** Stable failure of the most recent failed turn, when the session has one. */
  lastError?: string
}

/** One session opened in the panel: a summary plus the task facts the switch handoff preserves. */
export interface ChatHubSessionView extends ChatHubSessionSummary {
  goal: string
  providerHistory: string[]
}

/** Everything the panel renders on load or refresh. */
export interface ChatHubPanelState {
  providers: ChatHubProviderView[]
  sessions: ChatHubSessionSummary[]
}

/** Inputs for one new panel session. */
export interface ChatHubCreateInput {
  title: string
  goal: string
  /** Provider the session starts on; must be registered. */
  provider: string
}

/** Outcome of one completed turn as the panel shows it. */
export interface ChatHubTurnResult {
  sessionId: string
  status: SessionStatus
  /** The provider's answer; absent when the turn failed. */
  assistant?: ChatMessage
  /** Stable `provider: code` failure of the turn, when it failed. */
  lastError?: string
}

/** Outcome of one completed model switch as the panel shows it. */
export interface ChatHubSwitchResult {
  sessionId: string
  from: string
  to: string
  /** Checkpoint written before the target provider saw the task. */
  checkpointId: string
  status: SessionStatus
}

/** Inputs for one scratch comparison across several models. */
export interface ChatHubCompareInput {
  /** The shared prompt every column asks. */
  content: string
  /** Model ids to ask, in display order; duplicates collapse. */
  providers: readonly string[]
  /** Files uploaded to every column's site before the prompt. */
  attachments?: readonly ChatAttachment[]
}

/** One column's final state inside a comparison. */
export interface ChatHubCompareSide {
  /** Model id the column asked. */
  provider: string
  /** Human-readable model name at the time of the run. */
  providerName: string
  /** Whether the column produced an answer or failed on its own. */
  status: 'done' | 'failed'
  /** The answer text so far, complete once `status` is `done`. */
  content?: string
  /** The site's visible reasoning trace, when it rendered one. */
  reasoning?: string
  /** Stable failure code; present only when `status` is `failed`. */
  lastError?: string
  /** Milliseconds the column ran. */
  elapsedMs: number
}

/** One comparison update: a column's growing text, or its final state. */
export type ChatHubCompareEvent =
  | { kind: 'progress'; provider: string; content: string }
  | { kind: 'settled'; side: ChatHubCompareSide }

/** Every column of one completed comparison. */
export interface ChatHubCompareResult {
  /** One entry per requested model, in request order; missing columns are dropped. */
  sides: ChatHubCompareSide[]
}
