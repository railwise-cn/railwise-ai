import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

export const DINGTALK_OPENAPI_BASE = 'https://api.dingtalk.com'
export const DINGTALK_STREAM_TOPIC_BOT_MESSAGE = '/v1.0/im/bot/messages/get'
export const MAX_DINGTALK_ATTACHMENT_BYTES = 25 * 1024 * 1024

export const SURVEY_FIELDBOOK_EXTENSIONS = new Set([
  '.gsi',
  '.dat',
  '.m5',
  '.in1',
  '.in2',
  '.suc',
  '.csv',
  '.xlsx',
  '.dxf'
])

export class DingTalkApprovalRequiredError extends Error {
  readonly code = 'DINGTALK_HUMAN_APPROVAL_REQUIRED' as const
  constructor(message = '正式预警通报推送前必须获得人工审批（humanApproved === true），已拦截未审批发送。') {
    super(message)
    this.name = 'DingTalkApprovalRequiredError'
  }
}

export type DingTalkStreamConfig = {
  clientId?: string
  clientSecret?: string
  appKey?: string
  robotCode?: string
  webhookUrl?: string
  webhookSecret?: string
  openApiBaseUrl?: string
  inboxDir?: string
  maxAttachmentBytes?: number
}

export type DingTalkInboundAttachment = {
  kind: 'image' | 'file' | 'audio'
  downloadCode?: string
  fileName: string
  localPath?: string
  bytes?: number
  isSurveyFieldbook: boolean
  error?: string
}

export type DingTalkInboundMessage = {
  messageId: string
  conversationId: string
  conversationType: '1' | '2'
  senderId: string
  senderNick: string
  msgtype: 'text' | 'picture' | 'file' | 'audio' | 'richText' | 'unknown'
  text: string
  sessionWebhook?: string
  robotCode?: string
  attachments: DingTalkInboundAttachment[]
  raw: Record<string, unknown>
}

export type DingTalkSendResult = {
  ok: boolean
  status: number
  messageId?: string
  raw?: Record<string, unknown>
  error?: string
}

export type DingTalkSocketLike = {
  readyState: number
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
}

export type DingTalkStreamRuntimeDeps = {
  config: DingTalkStreamConfig
  fetchImpl?: typeof fetch
  createWebSocket?: (url: string) => DingTalkSocketLike
  onInboundMessage?: (message: DingTalkInboundMessage) => Promise<{ reply?: string; title?: string } | void>
  logInfo?: (category: string, message: string, detail?: unknown) => void
  logError?: (category: string, message: string, detail?: unknown) => void
}

export function sanitizeDingTalkFilename(rawName: string | undefined, fallbackPrefix: string, fallbackExt = ''): string {
  const withoutControls = Array.from(basename((rawName ?? '').trim()))
    .map((ch) => (ch.charCodeAt(0) < 32 ? '_' : ch))
    .join('')
  const base = withoutControls
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
  if (base) return base.slice(0, 128)
  return `${fallbackPrefix}-${randomUUID().slice(0, 8)}${fallbackExt}`
}

export function isSurveyFieldbookFileName(fileName: string): boolean {
  return SURVEY_FIELDBOOK_EXTENSIONS.has(extname(fileName.trim()).toLowerCase())
}

/** Compute DingTalk HMAC-SHA256 webhook/callback signature (base64). */
export function signDingTalkTimestamp(timestampMs: string | number, secret: string): string {
  const stringToSign = `${timestampMs}\n${secret}`
  return createHmac('sha256', secret).update(stringToSign, 'utf8').digest('base64')
}

export function verifyDingTalkCallbackSignature(
  timestamp: string,
  signature: string,
  secret: string,
  nowMs = Date.now(),
  maxSkewMs = 60 * 60_000
): boolean {
  if (!timestamp.trim() || !signature.trim() || !secret.trim()) return false
  const parsedTs = Number(timestamp)
  if (!Number.isFinite(parsedTs) || Math.abs(nowMs - parsedTs) > maxSkewMs) return false
  const expected = signDingTalkTimestamp(timestamp, secret)
  const a = Buffer.from(signature.trim(), 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function buildSignedDingTalkWebhookUrl(webhookUrl: string, webhookSecret?: string, nowMs = Date.now()): string {
  const trimmedUrl = webhookUrl.trim()
  const secret = webhookSecret?.trim()
  if (!secret) return trimmedUrl
  const timestamp = String(nowMs)
  const sign = encodeURIComponent(signDingTalkTimestamp(timestamp, secret))
  const separator = trimmedUrl.includes('?') ? '&' : '?'
  return `${trimmedUrl}${separator}timestamp=${timestamp}&sign=${sign}`
}

export function assertFormalAlertApproval(options: { formalAlert?: boolean; humanApproved?: boolean }): void {
  if (options.formalAlert && options.humanApproved !== true) {
    throw new DingTalkApprovalRequiredError()
  }
}

export function parseDingTalkInboundPayload(payload: Record<string, unknown>): DingTalkInboundMessage {
  const rawType = typeof payload.msgtype === 'string' ? payload.msgtype.trim() : ''
  const messageId = typeof payload.msgId === 'string' && payload.msgId.trim()
    ? payload.msgId.trim()
    : `dt-${randomUUID()}`
  const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : ''
  const conversationType = payload.conversationType === '1' ? '1' : '2'
  const senderId =
    (typeof payload.senderStaffId === 'string' && payload.senderStaffId.trim()) ||
    (typeof payload.senderId === 'string' && payload.senderId.trim()) ||
    'unknown'
  const senderNick =
    (typeof payload.senderNick === 'string' && payload.senderNick.trim()) || senderId
  const sessionWebhook =
    typeof payload.sessionWebhook === 'string' && payload.sessionWebhook.trim()
      ? payload.sessionWebhook.trim()
      : undefined
  const robotCode =
    typeof payload.robotCode === 'string' && payload.robotCode.trim()
      ? payload.robotCode.trim()
      : undefined

  const contentObj =
    payload.content && typeof payload.content === 'object' && !Array.isArray(payload.content)
      ? (payload.content as Record<string, unknown>)
      : {}
  const textObj =
    payload.text && typeof payload.text === 'object' && !Array.isArray(payload.text)
      ? (payload.text as Record<string, unknown>)
      : {}

  const attachments: DingTalkInboundAttachment[] = []
  let text = ''
  let msgtype: DingTalkInboundMessage['msgtype'] = 'unknown'

  if (rawType === 'text') {
    msgtype = 'text'
    text = String(textObj.content ?? contentObj.text ?? '').trim()
  } else if (rawType === 'picture' || rawType === 'image') {
    msgtype = 'picture'
    const downloadCode = typeof contentObj.downloadCode === 'string' ? contentObj.downloadCode.trim() : undefined
    const fileName = sanitizeDingTalkFilename(
      typeof contentObj.fileName === 'string' ? contentObj.fileName : undefined,
      'dingtalk-photo',
      '.jpg'
    )
    attachments.push({
      kind: 'image',
      downloadCode,
      fileName,
      isSurveyFieldbook: false
    })
  } else if (rawType === 'file') {
    msgtype = 'file'
    const downloadCode = typeof contentObj.downloadCode === 'string' ? contentObj.downloadCode.trim() : undefined
    const fileName = sanitizeDingTalkFilename(
      typeof contentObj.fileName === 'string' ? contentObj.fileName : undefined,
      'dingtalk-file',
      '.dat'
    )
    attachments.push({
      kind: 'file',
      downloadCode,
      fileName,
      isSurveyFieldbook: isSurveyFieldbookFileName(fileName)
    })
  } else if (rawType === 'audio') {
    msgtype = 'audio'
    text = typeof contentObj.recognition === 'string' ? contentObj.recognition.trim() : ''
    const downloadCode = typeof contentObj.downloadCode === 'string' ? contentObj.downloadCode.trim() : undefined
    attachments.push({
      kind: 'audio',
      downloadCode,
      fileName: sanitizeDingTalkFilename(undefined, 'dingtalk-audio', '.amr'),
      isSurveyFieldbook: false
    })
  } else if (rawType === 'richText') {
    msgtype = 'richText'
    const segments = Array.isArray(contentObj.richText) ? contentObj.richText : []
    const textParts: string[] = []
    for (const seg of segments) {
      if (!seg || typeof seg !== 'object') continue
      const item = seg as Record<string, unknown>
      if (typeof item.text === 'string' && item.text.trim()) {
        textParts.push(item.text.trim())
      } else if (item.type === 'picture' || typeof item.downloadCode === 'string') {
        const fileName = sanitizeDingTalkFilename(
          typeof item.fileName === 'string' ? item.fileName : undefined,
          'dingtalk-richtext-img',
          '.jpg'
        )
        attachments.push({
          kind: 'image',
          downloadCode: typeof item.downloadCode === 'string' ? item.downloadCode : undefined,
          fileName,
          isSurveyFieldbook: false
        })
      }
    }
    text = textParts.join('\n')
  } else {
    text = String(textObj.content ?? contentObj.text ?? '').trim()
  }

  return {
    messageId,
    conversationId,
    conversationType,
    senderId,
    senderNick,
    msgtype,
    text,
    sessionWebhook,
    robotCode,
    attachments,
    raw: payload
  }
}

export class DingTalkStreamRuntime {
  private readonly deps: DingTalkStreamRuntimeDeps
  private readonly fetchImpl: typeof fetch
  private readonly apiBase: string
  private socket: DingTalkSocketLike | null = null
  private connected = false
  private stopped = true
  private accessTokenCache: { token: string; expiresAtMs: number } | null = null

  constructor(deps: DingTalkStreamRuntimeDeps) {
    this.deps = deps
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch
    this.apiBase = (deps.config.openApiBaseUrl ?? DINGTALK_OPENAPI_BASE).replace(/\/+$/, '')
  }

  isConnected(): boolean {
    return this.connected
  }

  /** Acquire and cache DingTalk OAuth2 access token using clientId / appKey + clientSecret. */
  async getAccessToken(): Promise<string> {
    const now = Date.now()
    if (this.accessTokenCache && this.accessTokenCache.expiresAtMs - 60_000 > now) {
      return this.accessTokenCache.token
    }
    const appKey = (this.deps.config.clientId || this.deps.config.appKey || '').trim()
    const appSecret = (this.deps.config.clientSecret || '').trim()
    if (!appKey || !appSecret) {
      throw new Error('缺少钉钉 clientId/appKey 或 clientSecret，无法获取访问令牌。')
    }
    const res = await this.fetchImpl(`${this.apiBase}/v1.0/oauth2/accessToken`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appKey, appSecret })
    })
    const json = (await res.json()) as { accessToken?: string; expireIn?: number; message?: string }
    if (!res.ok || !json.accessToken) {
      throw new Error(`获取钉钉 accessToken 失败 (${res.status}): ${json.message ?? 'unknown error'}`)
    }
    const ttlMs = Math.max(300, Number(json.expireIn ?? 7200)) * 1000
    this.accessTokenCache = { token: json.accessToken, expiresAtMs: now + ttlMs }
    return json.accessToken
  }

  /** Open DingTalk Stream WebSocket connection for bidirectional bot messaging. */
  async connectStream(): Promise<void> {
    const clientId = (this.deps.config.clientId || this.deps.config.appKey || '').trim()
    const clientSecret = (this.deps.config.clientSecret || '').trim()
    if (!clientId || !clientSecret) {
      throw new Error('启动钉钉 Stream 长连接需要配置 clientId 与 clientSecret。')
    }
    this.stopped = false
    const res = await this.fetchImpl(`${this.apiBase}/v1.0/gateway/connections/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId,
        clientSecret,
        subscriptions: [{ type: 'CALLBACK', topic: DINGTALK_STREAM_TOPIC_BOT_MESSAGE }],
        ua: 'railwise-ai-dingtalk-stream/1.0'
      })
    })
    const body = (await res.json()) as { endpoint?: string; ticket?: string; message?: string }
    if (!res.ok || !body.endpoint || !body.ticket) {
      throw new Error(`钉钉 Stream 握手失败 (${res.status}): ${body.message ?? 'missing endpoint/ticket'}`)
    }
    const wsUrl = `${body.endpoint}?ticket=${encodeURIComponent(body.ticket)}`
    const factory =
      this.deps.createWebSocket ??
      ((url: string): DingTalkSocketLike => {
        const WsCtor = (globalThis as unknown as { WebSocket?: new (u: string) => DingTalkSocketLike }).WebSocket
        if (!WsCtor) throw new Error('当前运行环境缺少 WebSocket 实现。')
        return new WsCtor(url)
      })
    const ws = factory(wsUrl)
    this.socket = ws
    ws.onopen = () => {
      this.connected = true
      this.deps.logInfo?.('dingtalk-stream', 'DingTalk Stream WebSocket connected')
    }
    ws.onmessage = (ev) => {
      void this.handleStreamFrame(String(ev.data ?? ''))
    }
    ws.onerror = (err) => {
      this.deps.logError?.('dingtalk-stream', 'DingTalk Stream WebSocket error', err)
    }
    ws.onclose = () => {
      this.connected = false
      if (!this.stopped) {
        this.deps.logInfo?.('dingtalk-stream', 'DingTalk Stream WebSocket closed')
      }
    }
  }

  disconnect(): void {
    this.stopped = true
    this.connected = false
    if (this.socket) {
      try {
        this.socket.close(1000, 'client_shutdown')
      } catch {
        // ignore close errors
      }
      this.socket = null
    }
  }

  /** Process one DingTalk Stream WebSocket JSON frame (SYSTEM ping or CALLBACK bot message). */
  async handleStreamFrame(rawFrame: string): Promise<void> {
    let frame: {
      specVersion?: string
      type?: string
      headers?: { messageId?: string; topic?: string; contentType?: string }
      data?: string
    }
    try {
      frame = JSON.parse(rawFrame) as typeof frame
    } catch {
      return
    }

    const messageId = frame.headers?.messageId ?? ''
    if (frame.type === 'SYSTEM' && frame.headers?.topic === 'ping') {
      this.sendStreamAck(messageId, 200, 'OK', frame.data ?? '{}')
      return
    }

    if (frame.type === 'CALLBACK' && frame.data) {
      try {
        const payload = JSON.parse(frame.data) as Record<string, unknown>
        await this.processInboundPayload(payload)
        this.sendStreamAck(messageId, 200, 'OK', JSON.stringify({ response: null }))
      } catch (error) {
        this.deps.logError?.('dingtalk-stream', 'Failed to process Stream callback', {
          messageId,
          error: error instanceof Error ? error.message : String(error)
        })
        this.sendStreamAck(messageId, 500, 'ERROR', JSON.stringify({ error: 'processing_failed' }))
      }
    }
  }

  private sendStreamAck(messageId: string, code: number, message: string, data: string): void {
    if (!this.socket || !messageId) return
    this.socket.send(
      JSON.stringify({
        code,
        headers: { contentType: 'application/json', messageId },
        message,
        data
      })
    )
  }

  /** Handle HTTP webhook callback payload (with optional signature verification). */
  async handleWebhookCallback(input: {
    payload: Record<string, unknown>
    timestamp?: string
    signature?: string
  }): Promise<{ ok: boolean; message?: DingTalkInboundMessage; error?: string }> {
    const secret = (this.deps.config.clientSecret || this.deps.config.webhookSecret || '').trim()
    if (secret && input.timestamp !== undefined && input.signature !== undefined) {
      if (!verifyDingTalkCallbackSignature(input.timestamp, input.signature, secret)) {
        return { ok: false, error: '钉钉回调签名校验失败' }
      }
    }
    const parsed = await this.processInboundPayload(input.payload)
    return { ok: true, message: parsed }
  }

  /** Parse inbound message, download any image/file attachments safely into inboxDir, and dispatch handler. */
  async processInboundPayload(payload: Record<string, unknown>): Promise<DingTalkInboundMessage> {
    const parsed = parseDingTalkInboundPayload(payload)
    if (parsed.attachments.length > 0 && this.deps.config.inboxDir) {
      const robotCode = parsed.robotCode || this.deps.config.robotCode || this.deps.config.clientId || ''
      for (const att of parsed.attachments) {
        if (!att.downloadCode || !robotCode) continue
        try {
          const downloaded = await this.downloadRobotAttachment(att.downloadCode, robotCode, att.fileName)
          att.localPath = downloaded.localPath
          att.bytes = downloaded.bytes
        } catch (error) {
          att.error = error instanceof Error ? error.message : String(error)
          this.deps.logError?.('dingtalk-stream', 'Failed to download DingTalk inbound attachment', {
            fileName: att.fileName,
            error: att.error
          })
        }
      }
    }

    const reply = await this.deps.onInboundMessage?.(parsed)
    if (reply?.reply && parsed.sessionWebhook) {
      await this.sendSessionWebhookReply(parsed.sessionWebhook, {
        title: reply.title || 'RailWise AI 回复',
        markdown: reply.reply
      })
    }
    return parsed
  }

  /** Download a DingTalk bot attachment using downloadCode into inboxDir with safe size cap. */
  async downloadRobotAttachment(
    downloadCode: string,
    robotCode: string,
    fileName: string
  ): Promise<{ localPath: string; bytes: number }> {
    const inboxDir = this.deps.config.inboxDir
    if (!inboxDir) {
      throw new Error('未配置钉钉附件接收目录 inboxDir')
    }
    const maxBytes = this.deps.config.maxAttachmentBytes ?? MAX_DINGTALK_ATTACHMENT_BYTES
    const token = await this.getAccessToken()
    const metaRes = await this.fetchImpl(`${this.apiBase}/v1.0/robot/messageFiles/download`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-acs-dingtalk-access-token': token
      },
      body: JSON.stringify({ downloadCode, robotCode })
    })
    const metaJson = (await metaRes.json()) as { downloadUrl?: string; message?: string }
    if (!metaRes.ok || !metaJson.downloadUrl) {
      throw new Error(`获取钉钉附件下载地址失败 (${metaRes.status}): ${metaJson.message ?? 'missing downloadUrl'}`)
    }

    const fileRes = await this.fetchImpl(metaJson.downloadUrl, { method: 'GET' })
    if (!fileRes.ok) {
      throw new Error(`下载钉钉附件字节流失败 (${fileRes.status})`)
    }
    const buffer = Buffer.from(await fileRes.arrayBuffer())
    if (buffer.byteLength > maxBytes) {
      throw new Error(`附件体积 ${buffer.byteLength} 字节超出上限 ${maxBytes} 字节`)
    }

    await mkdir(inboxDir, { recursive: true })
    const safeName = `${Date.now()}-${sanitizeDingTalkFilename(fileName, 'dt-file')}`
    const localPath = join(inboxDir, safeName)
    await writeFile(localPath, buffer)
    return { localPath, bytes: buffer.byteLength }
  }

  /** Reply to an active inbound DingTalk conversation via sessionWebhook. */
  async sendSessionWebhookReply(
    sessionWebhook: string,
    input: { title: string; markdown: string; formalAlert?: boolean; humanApproved?: boolean }
  ): Promise<DingTalkSendResult> {
    assertFormalAlertApproval(input)
    return this.postDingTalkPayload(sessionWebhook, {
      msgtype: 'markdown',
      markdown: { title: input.title, text: input.markdown }
    })
  }

  /** Proactive outbound Markdown message via DingTalk Custom Robot Webhook. */
  async sendWebhookMarkdown(input: {
    title: string
    markdown: string
    atMobiles?: string[]
    isAtAll?: boolean
    formalAlert?: boolean
    humanApproved?: boolean
    webhookUrl?: string
    webhookSecret?: string
  }): Promise<DingTalkSendResult> {
    assertFormalAlertApproval(input)
    const targetUrl = (input.webhookUrl ?? this.deps.config.webhookUrl ?? '').trim()
    if (!targetUrl) {
      return { ok: false, status: 0, error: '未配置钉钉群机器人 Webhook URL。' }
    }
    const signedUrl = buildSignedDingTalkWebhookUrl(
      targetUrl,
      input.webhookSecret ?? this.deps.config.webhookSecret
    )
    return this.postDingTalkPayload(signedUrl, {
      msgtype: 'markdown',
      markdown: { title: input.title, text: input.markdown },
      at: {
        atMobiles: input.atMobiles ?? [],
        isAtAll: Boolean(input.isAtAll)
      }
    })
  }

  /** Proactive outbound ActionCard message via DingTalk Custom Robot Webhook. */
  async sendActionCard(input: {
    title: string
    markdown: string
    singleTitle?: string
    singleURL?: string
    btns?: Array<{ title: string; actionURL: string }>
    formalAlert?: boolean
    humanApproved?: boolean
    webhookUrl?: string
    webhookSecret?: string
  }): Promise<DingTalkSendResult> {
    assertFormalAlertApproval(input)
    const targetUrl = (input.webhookUrl ?? this.deps.config.webhookUrl ?? '').trim()
    if (!targetUrl) {
      return { ok: false, status: 0, error: '未配置钉钉群机器人 Webhook URL。' }
    }
    const signedUrl = buildSignedDingTalkWebhookUrl(
      targetUrl,
      input.webhookSecret ?? this.deps.config.webhookSecret
    )
    const actionCard: Record<string, unknown> = {
      title: input.title,
      text: input.markdown,
      btnOrientation: '0'
    }
    if (input.btns && input.btns.length > 0) {
      actionCard.btns = input.btns
    } else {
      actionCard.singleTitle = input.singleTitle || '查看详情'
      actionCard.singleURL = input.singleURL || 'https://workwise.local'
    }
    return this.postDingTalkPayload(signedUrl, {
      msgtype: 'actionCard',
      actionCard
    })
  }

  /** Proactive group message via DingTalk OpenAPI (/v1.0/robot/groupMessages/send). */
  async sendOpenApiGroupMessage(input: {
    openConversationId: string
    title: string
    markdown: string
    robotCode?: string
    formalAlert?: boolean
    humanApproved?: boolean
  }): Promise<DingTalkSendResult> {
    assertFormalAlertApproval(input)
    const token = await this.getAccessToken()
    const robotCode = (input.robotCode || this.deps.config.robotCode || this.deps.config.clientId || '').trim()
    if (!robotCode) {
      return { ok: false, status: 0, error: '缺少钉钉 robotCode / clientId。' }
    }
    const res = await this.fetchImpl(`${this.apiBase}/v1.0/robot/groupMessages/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-acs-dingtalk-access-token': token
      },
      body: JSON.stringify({
        msgParam: JSON.stringify({ title: input.title, text: input.markdown }),
        msgKey: 'sampleMarkdown',
        openConversationId: input.openConversationId,
        robotCode
      })
    })
    const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) {
      return { ok: false, status: res.status, raw, error: String(raw.message ?? `HTTP ${res.status}`) }
    }
    return {
      ok: true,
      status: res.status,
      messageId: typeof raw.processQueryKey === 'string' ? raw.processQueryKey : undefined,
      raw
    }
  }

  private async postDingTalkPayload(url: string, body: Record<string, unknown>): Promise<DingTalkSendResult> {
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>
    const errcode = typeof raw.errcode === 'number' ? raw.errcode : 0
    if (!res.ok || errcode !== 0) {
      return {
        ok: false,
        status: res.status,
        raw,
        error: String(raw.errmsg ?? raw.message ?? `HTTP ${res.status}`)
      }
    }
    return { ok: true, status: res.status, raw }
  }
}
