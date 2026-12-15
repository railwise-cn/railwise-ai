/**
 * Window-scoped accessibility tree incremental diff engine.
 *
 * Works alongside cua-driver v0.76.1's native `since: "latest"` parameter:
 * - When the driver already returned a compact native diff, preserves it verbatim.
 * - When a caller passes `showDiff: true` and the driver returns a full snapshot
 *   (e.g. after a slight scope change or via fallback adapters), computes a compact
 *   line-level diff (`+` added, `~` updated, `-` removed) relative to the last
 *   cached snapshot for the same `(pid, windowId, scopeKey)` to save context tokens.
 */

export type TreeDiffInput = {
  windowKey: string
  text: string
  snapshotId?: string
  showDiff?: boolean
}

export type TreeDiffOutput = {
  text: string
  mode: 'full' | 'native_diff' | 'computed_diff' | 'unchanged'
  addedCount: number
  changedCount: number
  removedCount: number
}

type CachedTree = {
  snapshotId?: string
  rowsById: Map<string, string>
  orderedKeys: string[]
  rawLines: string[]
}

const NATIVE_DIFF_SIGNALS = [
  /\bno change since\b/i,
  /^since_status\s*:/im
]

const ROW_ID_RE = /^\s*\[(\d+)\]\s*(.*)$/

export class CuaTreeDiffEngine {
  private readonly cache = new Map<string, CachedTree>()
  private readonly maxEntries: number

  constructor(maxEntries = 32) {
    this.maxEntries = Math.max(4, maxEntries)
  }

  process(input: TreeDiffInput): TreeDiffOutput {
    const text = input.text.replace(/\r\n/g, '\n')
    const nativeDiff = isLikelyNativeDiff(text)
    if (nativeDiff) {
      return {
        text,
        mode: /\bno change since\b/i.test(text) ? 'unchanged' : 'native_diff',
        addedCount: 0,
        changedCount: 0,
        removedCount: 0
      }
    }

    const parsed = parseSnapshotLines(text, input.snapshotId)
    const previous = this.cache.get(input.windowKey)
    this.remember(input.windowKey, parsed)

    if (!input.showDiff || !previous || parsed.rowsById.size === 0 || previous.rowsById.size === 0) {
      return {
        text,
        mode: 'full',
        addedCount: parsed.rowsById.size,
        changedCount: 0,
        removedCount: 0
      }
    }

    const added: string[] = []
    const changed: string[] = []
    const removedIds: string[] = []

    for (const id of parsed.orderedKeys) {
      const nextLine = parsed.rowsById.get(id)!
      const prevLine = previous.rowsById.get(id)
      if (prevLine === undefined) {
        added.push(`+ [${id}] ${nextLine}`)
      } else if (prevLine !== nextLine) {
        changed.push(`~ [${id}] ${nextLine}`)
      }
    }
    for (const id of previous.orderedKeys) {
      if (!parsed.rowsById.has(id)) {
        removedIds.push(id)
      }
    }

    if (added.length === 0 && changed.length === 0 && removedIds.length === 0) {
      const header = input.snapshotId ? `snapshot_id: ${input.snapshotId}\n` : ''
      return {
        text: `${header}No accessibility tree changes since previous snapshot (${previous.snapshotId ?? 'prior'}).`,
        mode: 'unchanged',
        addedCount: 0,
        changedCount: 0,
        removedCount: 0
      }
    }

    const diffLines: string[] = []
    if (input.snapshotId) {
      diffLines.push(`snapshot_id: ${input.snapshotId} (diff vs ${previous.snapshotId ?? 'previous'})`)
    } else {
      diffLines.push(`Accessibility tree diff (vs ${previous.snapshotId ?? 'previous'}):`)
    }
    diffLines.push(...changed, ...added)
    if (removedIds.length > 0) {
      diffLines.push(`- removed rows: ${compactIdRanges(removedIds)}`)
    }
    const diffText = diffLines.join('\n')

    // Fall back to full snapshot if the diff offers little compression (>75% of original bytes).
    if (Buffer.byteLength(diffText, 'utf8') > Buffer.byteLength(text, 'utf8') * 0.75) {
      return {
        text,
        mode: 'full',
        addedCount: added.length,
        changedCount: changed.length,
        removedCount: removedIds.length
      }
    }

    return {
      text: diffText,
      mode: 'computed_diff',
      addedCount: added.length,
      changedCount: changed.length,
      removedCount: removedIds.length
    }
  }

  clearWindow(prefix: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key)
    }
  }

  clearAll(): void {
    this.cache.clear()
  }

  private remember(key: string, entry: CachedTree): void {
    if (this.cache.has(key)) this.cache.delete(key)
    this.cache.set(key, entry)
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
    }
  }
}

function isLikelyNativeDiff(text: string): boolean {
  if (NATIVE_DIFF_SIGNALS.some((pattern) => pattern.test(text))) return true
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const diffPrefixed = lines.filter((line) => /^[+~-]\s*\[\d+\]/.test(line))
  return diffPrefixed.length >= 2 && diffPrefixed.length >= Math.floor(lines.length * 0.4)
}

function parseSnapshotLines(text: string, snapshotId?: string): CachedTree {
  const rowsById = new Map<string, string>()
  const orderedKeys: string[] = []
  const rawLines = text.split('\n')
  for (const line of rawLines) {
    const match = ROW_ID_RE.exec(line)
    if (!match) continue
    const id = match[1]!
    const body = match[2]!.trim()
    if (!rowsById.has(id)) orderedKeys.push(id)
    rowsById.set(id, body)
  }
  return { snapshotId, rowsById, orderedKeys, rawLines }
}

function compactIdRanges(ids: readonly string[]): string {
  const nums = ids
    .map((id) => Number(id))
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => a - b)
  if (!nums.length) return ids.join(', ')
  const ranges: string[] = []
  let start = nums[0]!
  let end = start
  for (let i = 1; i < nums.length; i += 1) {
    const current = nums[i]!
    if (current === end + 1) {
      end = current
    } else {
      ranges.push(start === end ? `${start}` : `${start}-${end}`)
      start = current
      end = current
    }
  }
  ranges.push(start === end ? `${start}` : `${start}-${end}`)
  return ranges.join(', ')
}
