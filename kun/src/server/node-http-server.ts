import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { Router } from './router.js'
import { dispatchRequest } from './http-server.js'

export type NodeHttpServerHandle = {
  server: Server
  host: string
  port: number
  close(): Promise<void>
}

export async function startNodeHttpServer(input: {
  router: Router
  host: string
  port: number
}): Promise<NodeHttpServerHandle> {
  const eventStreams = new Set<() => void>()
  let closing: Promise<void> | undefined
  const watchEventStream = (cancel: () => void): (() => void) => {
    if (closing) cancel()
    else eventStreams.add(cancel)
    return () => { eventStreams.delete(cancel) }
  }
  const server = createServer((request, response) => {
    void handleNodeRequest(input.router, request, response, watchEventStream, input.host)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(input.port, input.host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : input.port
  return {
    server,
    host: input.host,
    port,
    close: () => {
      if (!closing) {
        closing = new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
        // Event subscribers can stay connected indefinitely. Drain them so
        // shutdown can reach the runtime cleanup while ordinary requests finish.
        for (const cancel of eventStreams) cancel()
      }
      return closing
    }
  }
}

function isAllowedLoopbackHost(hostHeader: string | undefined, boundHost: string): boolean {
  if (!hostHeader) return true
  const trimmed = hostHeader.trim().toLowerCase()
  if (!trimmed) return false
  // Strip optional :port (handling IPv6 bracketed hosts like [::1]:18789)
  let hostname = trimmed
  if (hostname.startsWith('[')) {
    const close = hostname.indexOf(']')
    if (close < 0) return false
    hostname = hostname.slice(1, close)
  } else {
    const colon = hostname.lastIndexOf(':')
    if (colon >= 0) hostname = hostname.slice(0, colon)
  }
  const normalizedBound = boundHost.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (hostname === normalizedBound) return true
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
}

async function handleNodeRequest(
  router: Router,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  watchEventStream: (cancel: () => void) => () => void,
  boundHost: string
): Promise<void> {
  if (
    (boundHost === '127.0.0.1' || boundHost === 'localhost' || boundHost === '::1') &&
    !isAllowedLoopbackHost(incoming.headers.host, boundHost)
  ) {
    outgoing.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
    outgoing.end(JSON.stringify({ code: 'forbidden_host', message: 'Host header is not permitted for loopback runtime' }))
    return
  }
  const abortController = new AbortController()
  const onDisconnect = (): void => {
    if (!outgoing.writableEnded && !abortController.signal.aborted) {
      abortController.abort()
    }
  }
  incoming.once('aborted', onDisconnect)
  outgoing.once('close', onDisconnect)
  try {
    const request = toFetchRequest(incoming, abortController.signal)
    const response = await dispatchRequest(router, request)
    await writeFetchResponse(outgoing, response, watchEventStream)
  } catch (error) {
    if (outgoing.headersSent || outgoing.writableEnded) {
      if (!outgoing.writableEnded) outgoing.end()
      return
    }
    const body = JSON.stringify({
      code: 'internal_error',
      message: error instanceof Error ? error.message : String(error)
    })
    outgoing.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
    outgoing.end(body)
  } finally {
    incoming.off('aborted', onDisconnect)
    outgoing.off('close', onDisconnect)
  }
}

function toFetchRequest(incoming: IncomingMessage, signal: AbortSignal): Request {
  const method = incoming.method ?? 'GET'
  const host = incoming.headers.host ?? '127.0.0.1'
  const url = `http://${host}${incoming.url ?? '/'}`
  const headers = new Headers()
  for (const [key, raw] of Object.entries(incoming.headers)) {
    if (raw == null) continue
    if (Array.isArray(raw)) {
      for (const value of raw) headers.append(key, value)
    } else {
      headers.set(key, raw)
    }
  }
  // IncomingMessage is always a readable stream, including an empty POST.
  // Preserve Fetch's null-body semantics for requests without payload framing;
  // otherwise bodyless connector routes reject a legitimate empty POST.
  // Chunked requests remain streaming, even when they eventually contain zero
  // bytes. Do not peek or buffer input before routing and authorization.
  const hasBody = method !== 'GET' && method !== 'HEAD' && (
    incoming.headers['transfer-encoding'] !== undefined ||
    Number(incoming.headers['content-length'] ?? 0) > 0
  )
  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers,
    signal
  }
  if (hasBody) {
    init.body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>
    init.duplex = 'half'
  }
  return new Request(url, init)
}

async function writeFetchResponse(
  outgoing: ServerResponse,
  response: Response,
  watchEventStream: (cancel: () => void) => () => void
): Promise<void> {
  outgoing.statusCode = response.status
  response.headers.forEach((value, key) => {
    outgoing.setHeader(key, value)
  })
  if (!response.body) {
    outgoing.end()
    return
  }
  const reader = response.body.getReader()
  let closed = false
  const cancel = (): void => {
    if (closed) return
    closed = true
    void reader.cancel().catch(() => { /* A transport close can race a completed stream. */ })
  }
  outgoing.once('close', cancel)
  const isEventStream = response.headers.get('content-type')?.split(';', 1)[0].trim() === 'text/event-stream'
  const unwatch = isEventStream ? watchEventStream(() => {
    cancel()
    // Release any pending write backpressure immediately during shutdown.
    if (!outgoing.destroyed) outgoing.destroy()
  }) : undefined
  try {
    if (!closed) outgoing.flushHeaders()
    while (!closed) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && !closed && !outgoing.write(Buffer.from(value))) {
        await new Promise<void>(resolve => {
          const resume = () => { outgoing.off('drain', resume); outgoing.off('close', resume); resolve() }
          outgoing.once('drain', resume)
          outgoing.once('close', resume)
          if (outgoing.destroyed) resume()
        })
      }
    }
  } finally {
    unwatch?.()
    outgoing.off('close', cancel)
    if (!outgoing.destroyed) outgoing.end()
    reader.releaseLock()
  }
}
