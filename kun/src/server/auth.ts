import { timingSafeEqual } from 'node:crypto'

export function bearerToken(headers: Headers): string | null {
  const header = headers.get('authorization')
  if (!header) return null
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match?.[1] ?? null
}

function constantTimeTokenMatch(actual: string, expected: string): boolean {
  const actualBuf = Buffer.from(actual, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (actualBuf.length !== expectedBuf.length) return false
  return timingSafeEqual(actualBuf, expectedBuf)
}

export function isAuthorized(headers: Headers, expectedToken: string, insecure = false): boolean {
  if (insecure) return true
  if (expectedToken.length === 0) return false
  const token = bearerToken(headers)
  return token !== null && constantTimeTokenMatch(token, expectedToken)
}
