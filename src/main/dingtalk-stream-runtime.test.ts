import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  DingTalkApprovalRequiredError,
  DingTalkStreamRuntime,
  type DingTalkSocketLike,
  buildSignedDingTalkWebhookUrl,
  parseDingTalkInboundPayload,
  signDingTalkTimestamp,
  verifyDingTalkCallbackSignature
} from './dingtalk-stream-runtime'

describe('dingtalk-stream-runtime', () => {
  it('signs and verifies HMAC-SHA256 callback timestamps and webhook URLs', () => {
    const ts = String(Date.now())
    const secret = 'SEC-test-secret-key'
    const sig = signDingTalkTimestamp(ts, secret)
    expect(verifyDingTalkCallbackSignature(ts, sig, secret)).toBe(true)
    expect(verifyDingTalkCallbackSignature(ts, 'bad-signature', secret)).toBe(false)
    expect(verifyDingTalkCallbackSignature('1000', sig, secret, Date.now(), 60_000)).toBe(false)

    const signedUrl = buildSignedDingTalkWebhookUrl('https://oapi.dingtalk.com/robot/send?access_token=abc', secret, 1700000000000)
    expect(signedUrl).toContain('&timestamp=1700000000000&sign=')
  })

  it('parses inbound text, image, surveying fieldbook file, audio, and richText payloads', () => {
    const fileMsg = parseDingTalkInboundPayload({
      msgId: 'm-1',
      conversationId: 'cid-field',
      conversationType: '2',
      senderStaffId: 'u-1',
      senderNick: '王工',
      msgtype: 'file',
      content: { downloadCode: 'dl-gsi-1', fileName: 'station02.gsi' }
    })
    expect(fileMsg.msgtype).toBe('file')
    expect(fileMsg.attachments).toHaveLength(1)
    expect(fileMsg.attachments[0]).toMatchObject({
      kind: 'file',
      fileName: 'station02.gsi',
      isSurveyFieldbook: true
    })

    const imgMsg = parseDingTalkInboundPayload({
      msgId: 'm-2',
      conversationId: 'cid-field',
      msgtype: 'picture',
      content: { downloadCode: 'dl-img-1' }
    })
    expect(imgMsg.msgtype).toBe('picture')
    expect(imgMsg.attachments[0]?.kind).toBe('image')

    const richMsg = parseDingTalkInboundPayload({
      msgId: 'm-3',
      conversationId: 'cid-field',
      msgtype: 'richText',
      content: {
        richText: [
          { text: '请复核这张沉降现场照片' },
          { type: 'picture', downloadCode: 'dl-img-2' }
        ]
      }
    })
    expect(richMsg.text).toBe('请复核这张沉降现场照片')
    expect(richMsg.attachments).toHaveLength(1)
  })

  it('blocks unapproved formal alerts across webhook, actionCard, and OpenAPI push', async () => {
    const fetchMock = vi.fn()
    const runtime = new DingTalkStreamRuntime({
      config: {
        clientId: 'cli_1',
        clientSecret: 'sec_1',
        webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=tok'
      },
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    await expect(
      runtime.sendWebhookMarkdown({
        title: '红色报警',
        markdown: 'DB-01 累计沉降超控制值',
        formalAlert: true
      })
    ).rejects.toBeInstanceOf(DingTalkApprovalRequiredError)

    await expect(
      runtime.sendActionCard({
        title: '红色报警',
        markdown: 'DB-01 超限',
        formalAlert: true,
        humanApproved: false
      })
    ).rejects.toBeInstanceOf(DingTalkApprovalRequiredError)

    await expect(
      runtime.sendOpenApiGroupMessage({
        openConversationId: 'cid-1',
        title: '红色报警',
        markdown: 'DB-01 超限',
        formalAlert: true
      })
    ).rejects.toBeInstanceOf(DingTalkApprovalRequiredError)

    expect(fetchMock).not.toHaveBeenCalled()

    // Approved formal alert succeeds
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 })
    )
    const sent = await runtime.sendWebhookMarkdown({
      title: '红色报警',
      markdown: 'DB-01 累计沉降 -22.5mm，已获审批推送',
      formalAlert: true,
      humanApproved: true
    })
    expect(sent.ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('connects DingTalk Stream WebSocket, responds to pings, downloads surveying attachments, and replies via sessionWebhook', async () => {
    const inboxDir = await mkdtemp(join(tmpdir(), 'railwise-dt-inbox-'))
    const sentFrames: string[] = []
    const sessionReplies: Array<{ url: string; body: Record<string, unknown> }> = []
    let socketRef: DingTalkSocketLike | null = null

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url)
      if (target.endsWith('/v1.0/gateway/connections/open')) {
        return new Response(
          JSON.stringify({ endpoint: 'wss://wss-open-connection.dingtalk.com/connect', ticket: 'tkt-1' }),
          { status: 200 }
        )
      }
      if (target.endsWith('/v1.0/oauth2/accessToken')) {
        return new Response(JSON.stringify({ accessToken: 'atk-123', expireIn: 7200 }), { status: 200 })
      }
      if (target.endsWith('/v1.0/robot/messageFiles/download')) {
        return new Response(JSON.stringify({ downloadUrl: 'https://cdn.dingtalk.test/station.gsi' }), { status: 200 })
      }
      if (target === 'https://cdn.dingtalk.test/station.gsi') {
        return new Response('110001+0000BM01 331..8+00150000 32...0+00025000', { status: 200 })
      }
      if (target === 'https://oapi.dingtalk.com/robot/sendBySession?session=abc') {
        sessionReplies.push({ url: target, body: JSON.parse(String(init?.body ?? '{}')) })
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    })

    const received: Array<{ fileName: string; localPath?: string; isSurveyFieldbook: boolean }> = []
    const runtime = new DingTalkStreamRuntime({
      config: {
        clientId: 'dt-client-1',
        clientSecret: 'dt-secret-1',
        robotCode: 'dt-client-1',
        inboxDir
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      createWebSocket: () => {
        socketRef = {
          readyState: 1,
          send: (d) => sentFrames.push(d),
          close: () => undefined,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null
        }
        return socketRef
      },
      onInboundMessage: async (msg) => {
        for (const a of msg.attachments) {
          received.push({ fileName: a.fileName, localPath: a.localPath, isSurveyFieldbook: a.isSurveyFieldbook })
        }
        return { title: '外业快检结果', reply: '测站已收悉，正在执行 GSI 快检' }
      }
    })

    try {
      await runtime.connectStream()
      socketRef!.onopen?.({})
      expect(runtime.isConnected()).toBe(true)

      // System ping -> ACK
      await runtime.handleStreamFrame(
        JSON.stringify({
          type: 'SYSTEM',
          headers: { messageId: 'ping-1', topic: 'ping' },
          data: '{"opaque":"1"}'
        })
      )
      expect(sentFrames).toHaveLength(1)
      expect(JSON.parse(sentFrames[0]!)).toMatchObject({ code: 200, headers: { messageId: 'ping-1' } })

      // Inbound file message -> downloads file + replies via sessionWebhook + ACKs frame
      await runtime.handleStreamFrame(
        JSON.stringify({
          type: 'CALLBACK',
          headers: { messageId: 'cb-1', topic: '/v1.0/im/bot/messages/get' },
          data: JSON.stringify({
            msgId: 'dt-msg-1',
            conversationId: 'cid-99',
            conversationType: '2',
            senderStaffId: 'staff-1',
            senderNick: '张工',
            msgtype: 'file',
            sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=abc',
            content: { downloadCode: 'dl-1', fileName: 'dna03.gsi' }
          })
        })
      )

      expect(received).toHaveLength(1)
      expect(received[0]?.isSurveyFieldbook).toBe(true)
      expect(received[0]?.localPath).toBeTruthy()
      const savedContent = await readFile(received[0]!.localPath!, 'utf8')
      expect(savedContent).toContain('331..8+00150000')
      expect(sessionReplies).toHaveLength(1)
      expect(sessionReplies[0]?.body).toMatchObject({
        msgtype: 'markdown',
        markdown: { title: '外业快检结果', text: '测站已收悉，正在执行 GSI 快检' }
      })
      expect(sentFrames).toHaveLength(2)
      expect(JSON.parse(sentFrames[1]!)).toMatchObject({ code: 200, headers: { messageId: 'cb-1' } })

      runtime.disconnect()
      expect(runtime.isConnected()).toBe(false)
    } finally {
      await rm(inboxDir, { recursive: true, force: true })
    }
  })
})
