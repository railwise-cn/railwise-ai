export type AssistantMathEntry = {
  source: string
  display: boolean
}

export type AssistantMathRegistry = ReadonlyMap<string, AssistantMathEntry>

// In TeX, control words terminate at the first non-ASCII-letter (so `\times9`, `\times6`, `\frac12` are valid).
const EXPLICIT_LATEX_CMD_RE =
  /\\(?:frac|dfrac|tfrac|text|mathrm|mathbf|mathit|times|cdot|div|pm|mp|sqrt|sum|prod|int|alpha|beta|gamma|delta|theta|lambda|mu|sigma|omega|pi|le|ge|leq|geq|neq|approx|equiv|sim|propto|infty|quad|qquad|left|right|begin|end|bar|hat|vec|overline|underline)(?![a-zA-Z])/

const CJK_RE = /[\u4e00-\u9fff]/
const CJK_PUNCT_RE = /[，。；：、！？]/

function quickHash(value: string): string {
  let h = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function isEscaped(source: string, pos: number): boolean {
  let slashes = 0
  for (let i = pos - 1; i >= 0 && source[i] === '\\'; i -= 1) slashes += 1
  return slashes % 2 === 1
}

function findUnescaped(source: string, needle: string, from: number): number {
  let idx = source.indexOf(needle, from)
  while (idx !== -1 && isEscaped(source, idx)) {
    idx = source.indexOf(needle, idx + needle.length)
  }
  return idx
}

/** Strip `\text{...}` / `\mathrm{...}` blocks before testing for bare CJK prose. */
function stripTexTextCommands(latex: string): string {
  return latex.replace(/\\(?:text|mathrm|mathbf)\{[^{}]*\}/g, '')
}

function findMatchingBalancedParen(source: string, openPos: number): number {
  let depth = 0
  for (let i = openPos; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '\n' || ch === '`') return -1
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function findClosingFenceEnd(source: string, afterFirstLine: number, fenceChar: string, fenceLen: number): number {
  let lineStart = afterFirstLine
  while (lineStart < source.length) {
    const nl = source.indexOf('\n', lineStart)
    const lineEnd = nl === -1 ? source.length : nl
    const line = source.slice(lineStart, lineEnd).replace(/\r$/, '')
    const trimmed = line.replace(/^ {0,3}/, '')
    if (trimmed.length >= fenceLen && trimmed[0] === fenceChar) {
      let run = 0
      while (run < trimmed.length && trimmed[run] === fenceChar) run += 1
      if (run >= fenceLen && !trimmed.slice(run).trim()) {
        return nl === -1 ? source.length : nl + 1
      }
    }
    if (nl === -1) break
    lineStart = nl + 1
  }
  return source.length
}

/**
 * Extract LaTeX math expressions (`\[...\]`, `$$...$$`, `\(...\)`, `$...$`,
 * plus defensive bare-bracket/paren formulas containing explicit LaTeX commands)
 * into collision-free inline-code sentinel tokens BEFORE CommonMark parsing so
 * `remark-parse` never strips `\[` / `\(` backslashes or breaks `_` / `{}` / `|`
 * inside tables and lists.
 *
 * Strictly skips fenced code blocks and inline backtick code spans, and leaves
 * unclosed mid-stream delimiters untouched so streaming responses never flicker.
 */
export function extractAssistantMath(markdown: string): {
  text: string
  registry: AssistantMathRegistry
} {
  if (
    !markdown ||
    (!markdown.includes('$') && !markdown.includes('\\') && !markdown.includes('['))
  ) {
    return { text: markdown, registry: new Map() }
  }

  let prefix = '@@RW_MATH_'
  while (markdown.includes(prefix)) {
    prefix += 'X_'
  }

  const registry = new Map<string, AssistantMathEntry>()
  let out = ''
  let i = 0
  let counter = 0
  const len = markdown.length

  const pushToken = (source: string, display: boolean): string => {
    const cleaned = source.trim()
    const key = `${prefix}${display ? 'B' : 'I'}_${counter++}_${quickHash(cleaned)}@@`
    registry.set(key, { source: cleaned, display })
    return `\`${key}\``
  }

  while (i < len) {
    const atLineStart = i === 0 || markdown[i - 1] === '\n'

    // 1. Skip fenced code blocks verbatim (``` or ~~~).
    if (atLineStart) {
      const nl = markdown.indexOf('\n', i)
      const lineEnd = nl === -1 ? len : nl
      const rawLine = markdown.slice(i, lineEnd).replace(/\r$/, '')
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine)
      if (fenceMatch) {
        const fence = fenceMatch[1]!
        const blockEnd = nl === -1 ? len : findClosingFenceEnd(markdown, nl + 1, fence[0]!, fence.length)
        out += markdown.slice(i, blockEnd)
        i = blockEnd
        continue
      }

      // 1b. Defensive standalone bare `[ \text{...}\frac{...} ]` display formula line
      // (some models occasionally omit the leading `\` on display brackets).
      const bareBracketMatch = /^([ \t]*)\[([^\n[\]]+)\]([ \t]*)$/.exec(rawLine)
      if (bareBracketMatch) {
        const inner = bareBracketMatch[2]!.trim()
        if (inner && EXPLICIT_LATEX_CMD_RE.test(inner) && !CJK_RE.test(stripTexTextCommands(inner))) {
          out += bareBracketMatch[1]! + pushToken(inner, true) + bareBracketMatch[3]!
          if (nl !== -1) {
            out += '\n'
            i = nl + 1
          } else {
            i = len
          }
          continue
        }
      }

      // 1c. Defensive multiline bare `[\n  ...\n]` display formula block (within 10 lines).
      if (/^[ \t]*\[[ \t]*$/.test(rawLine) && nl !== -1) {
        let scanPos = nl + 1
        let linesScanned = 0
        let foundEndLine = -1
        let foundBlockEnd = -1
        while (scanPos < len && linesScanned < 10) {
          const nextNl = markdown.indexOf('\n', scanPos)
          const nextLineEnd = nextNl === -1 ? len : nextNl
          const scanLine = markdown.slice(scanPos, nextLineEnd).replace(/\r$/, '')
          if (!scanLine.trim() || /^ {0,3}(?:`{3,}|~{3,})/.test(scanLine)) break
          if (/^[ \t]*\][ \t]*$/.test(scanLine)) {
            foundEndLine = scanPos
            foundBlockEnd = nextNl === -1 ? len : nextNl + 1
            break
          }
          linesScanned += 1
          if (nextNl === -1) break
          scanPos = nextNl + 1
        }
        if (foundEndLine !== -1) {
          const inner = markdown.slice(nl + 1, foundEndLine).trim()
          if (inner && EXPLICIT_LATEX_CMD_RE.test(inner) && !CJK_RE.test(stripTexTextCommands(inner))) {
            out += pushToken(inner, true) + (foundBlockEnd < len || markdown[len - 1] === '\n' ? '\n' : '')
            i = foundBlockEnd
            continue
          }
        }
      }
    }

    const ch = markdown[i]!

    // 2. Skip inline backtick code spans verbatim.
    if (ch === '`' && !isEscaped(markdown, i)) {
      let ticks = 1
      while (i + ticks < len && markdown[i + ticks] === '`') ticks += 1
      const delim = '`'.repeat(ticks)
      let close = markdown.indexOf(delim, i + ticks)
      while (close !== -1 && (markdown[close - 1] === '`' || markdown[close + ticks] === '`')) {
        close = markdown.indexOf(delim, close + ticks)
      }
      if (close !== -1) {
        out += markdown.slice(i, close + ticks)
        i = close + ticks
        continue
      }
      out += delim
      i += ticks
      continue
    }

    // 3. Display math: `\[ ... \]`
    if (ch === '\\' && markdown[i + 1] === '[' && !isEscaped(markdown, i)) {
      const close = findUnescaped(markdown, '\\]', i + 2)
      if (close !== -1) {
        const inner = markdown.slice(i + 2, close)
        if (inner.trim() && !inner.includes('```')) {
          out += pushToken(inner, true)
          i = close + 2
          continue
        }
      }
    }

    // 4. Inline math: `\( ... \)`
    if (ch === '\\' && markdown[i + 1] === '(' && !isEscaped(markdown, i)) {
      const close = findUnescaped(markdown, '\\)', i + 2)
      if (close !== -1) {
        const inner = markdown.slice(i + 2, close)
        if (inner.trim() && !inner.includes('\n\n') && !inner.includes('`')) {
          out += pushToken(inner, false)
          i = close + 2
          continue
        }
      }
    }

    // 5. Display math: `$$ ... $$`
    if (ch === '$' && markdown[i + 1] === '$' && !isEscaped(markdown, i)) {
      const close = findUnescaped(markdown, '$$', i + 2)
      if (close !== -1) {
        const inner = markdown.slice(i + 2, close)
        if (inner.trim() && !inner.includes('```')) {
          out += pushToken(inner, true)
          i = close + 2
          continue
        }
      }
    }

    // 6. Inline math: `$ ... $` (strict anti-currency heuristics)
    if (ch === '$' && markdown[i + 1] !== '$' && !isEscaped(markdown, i)) {
      const prevChar = i > 0 ? markdown[i - 1]! : ''
      const nextChar = i + 1 < len ? markdown[i + 1]! : ''
      if (!/\d/.test(prevChar) && nextChar && !/\s/.test(nextChar)) {
        const close = findUnescaped(markdown, '$', i + 1)
        if (close !== -1 && markdown[close + 1] !== '$') {
          const inner = markdown.slice(i + 1, close)
          const beforeClose = markdown[close - 1] ?? ''
          const afterClose = markdown[close + 1] ?? ''
          const strippedInner = stripTexTextCommands(inner)
          const hasBareCjk = CJK_RE.test(strippedInner)
          const hasMathSignal =
            EXPLICIT_LATEX_CMD_RE.test(inner) || /[=+\-*/^_<>±×÷≤≥√]/.test(strippedInner)
          if (
            inner.trim() &&
            !inner.includes('\n') &&
            !inner.includes('`') &&
            !/\s/.test(beforeClose) &&
            !/\d/.test(afterClose) &&
            !CJK_PUNCT_RE.test(strippedInner) &&
            (!hasBareCjk || hasMathSignal)
          ) {
            out += pushToken(inner, false)
            i = close + 1
            continue
          }
        }
      }
    }

    // 7. Defensive inline bare `( ... \times ... )` when a model drops `\(`/`\)`
    // while leaving unambiguous LaTeX commands inside balanced parentheses.
    if (ch === '(' && !isEscaped(markdown, i) && markdown[i - 1] !== ']') {
      const close = findMatchingBalancedParen(markdown, i)
      if (close !== -1) {
        const inner = markdown.slice(i + 1, close)
        if (
          inner.length <= 240 &&
          EXPLICIT_LATEX_CMD_RE.test(inner) &&
          !CJK_RE.test(stripTexTextCommands(inner))
        ) {
          out += pushToken(inner, false)
          i = close + 1
          continue
        }
      }
    }

    out += ch
    i += 1
  }

  return { text: out, registry }
}

export function lookupAssistantMath(
  inlineCodeText: string,
  registry: AssistantMathRegistry | undefined
): AssistantMathEntry | undefined {
  if (!registry || registry.size === 0) return undefined
  return registry.get(inlineCodeText)
}
