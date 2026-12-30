export type LuaTokType = 'kw' | 'id' | 'num' | 'str' | 'op' | 'eof'

export interface LuaToken {
  type: LuaTokType
  val: string
  numVal?: number
  isFloat?: boolean
  line: number
  col: number
}

export const LUA_KEYWORDS = new Set([
  'local', 'function', 'end', 'if', 'then', 'elseif', 'else',
  'for', 'in', 'do', 'while', 'repeat', 'until', 'break', 'return',
  'and', 'or', 'not', 'true', 'false', 'nil',
])

export const TWO_CHAR_OPS = new Set(['==', '~=', '<=', '>=', '..', '<<', '>>', '//'])

export function tokenizeLua(src: string): { tokens: LuaToken[]; errors: string[] } {
  const tokens: LuaToken[] = []
  const errors: string[] = []
  let i = 0
  let line = 1
  let col = 1
  const n = src.length

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < n; k++) {
      if (src[i] === '\n') {
        line++
        col = 1
      } else {
        col++
      }
      i++
    }
  }

  const matchLongBracket = (pos: number): number => {
    if (src[pos] !== '[') return -1
    let eq = 0
    let j = pos + 1
    while (j < n && src[j] === '=') {
      eq++
      j++
    }
    return j < n && src[j] === '[' ? eq : -1
  }

  const readLongBracket = (eq: number, startLine: number): string | null => {
    const close = ']' + '='.repeat(eq) + ']'
    advance(eq + 2)
    if (src[i] === '\r' && src[i + 1] === '\n') advance(2)
    else if (src[i] === '\n') advance(1)
    let out = ''
    while (i < n) {
      if (src.startsWith(close, i)) {
        advance(close.length)
        return out
      }
      out += src[i]
      advance(1)
    }
    errors.push(`Строка ${startLine}: незакрытый длинный строковый блок/комментарий`)
    return null
  }

  while (i < n) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance(1)
      continue
    }

    // Comments
    if (ch === '-' && src[i + 1] === '-') {
      const startLine = line
      advance(2)
      const eq = matchLongBracket(i)
      if (eq >= 0) {
        readLongBracket(eq, startLine)
      } else {
        while (i < n && src[i] !== '\n') advance(1)
      }
      continue
    }

    const tokLine = line
    const tokCol = col

    // Long string [[...]]
    if (ch === '[') {
      const eq = matchLongBracket(i)
      if (eq >= 0) {
        const text = readLongBracket(eq, tokLine)
        if (text === null) break
        tokens.push({ type: 'str', val: text, line: tokLine, col: tokCol })
        continue
      }
    }

    // Quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch
      advance(1)
      let val = ''
      let closed = false
      while (i < n) {
        const c = src[i]
        if (c === '\\') {
          advance(1)
          if (i >= n) break
          const esc = src[i]
          advance(1)
          if (esc === 'n') val += '\n'
          else if (esc === 'r') val += '\r'
          else if (esc === 't') val += '\t'
          else if (esc === '0') val += '\0'
          else if (esc === 'x') {
            const hex = src.slice(i, i + 2)
            if (/^[0-9a-fA-F]{2}$/.test(hex)) {
              val += String.fromCharCode(parseInt(hex, 16))
              advance(2)
            } else {
              errors.push(`Строка ${tokLine}: некорректная \\x-последовательность`)
            }
          } else {
            val += esc
          }
          continue
        }
        if (c === quote) {
          advance(1)
          closed = true
          break
        }
        if (c === '\n') {
          errors.push(`Строка ${tokLine}: незакрытая строка`)
          closed = true
          break
        }
        val += c
        advance(1)
      }
      if (!closed) errors.push(`Строка ${tokLine}: незакрытая строка`)
      tokens.push({ type: 'str', val, line: tokLine, col: tokCol })
      continue
    }

    // Numbers (hex or decimal/float)
    if ((ch >= '0' && ch <= '9') || (ch === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      const start = i
      let isFloat = false
      if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        advance(2)
        const hexStart = i
        while (i < n && /[0-9a-fA-F]/.test(src[i])) advance(1)
        if (i === hexStart) {
          errors.push(`Строка ${tokLine}:${tokCol}: некорректный hex-литерал`)
        }
        const raw = src.slice(start, i)
        const bits = parseInt(raw, 16)
        if (bits > 0xffffffff) errors.push(`Строка ${tokLine}:${tokCol}: hex-литерал длиннее 32 бит`)
        // KBC1 has a signed word. Preserve the bit pattern, including its high bit.
        tokens.push({ type: 'num', val: raw, numVal: bits | 0, isFloat: false, line: tokLine, col: tokCol })
        continue
      }
      while (i < n && src[i] >= '0' && src[i] <= '9') advance(1)
      if (src[i] === '.' && src[i + 1] !== '.') {
        isFloat = true
        advance(1)
        while (i < n && src[i] >= '0' && src[i] <= '9') advance(1)
      }
      if (src[i] === 'e' || src[i] === 'E') {
        isFloat = true
        advance(1)
        if (src[i] === '+' || src[i] === '-') advance(1)
        const expStart = i
        while (i < n && src[i] >= '0' && src[i] <= '9') advance(1)
        if (i === expStart) errors.push(`Строка ${tokLine}:${tokCol}: некорректная экспонента числа`)
      }
      const raw = src.slice(start, i)
      const numVal = Number(raw)
      tokens.push({
        type: 'num',
        val: raw,
        numVal,
        isFloat: isFloat || !Number.isInteger(numVal),
        line: tokLine,
        col: tokCol,
      })
      continue
    }

    // Identifiers and keywords
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i
      advance(1)
      while (i < n && /[a-zA-Z0-9_]/.test(src[i])) advance(1)
      const word = src.slice(start, i)
      tokens.push({
        type: LUA_KEYWORDS.has(word) ? 'kw' : 'id',
        val: word,
        line: tokLine,
        col: tokCol,
      })
      continue
    }

    // Multi-char operators
    const two = src.slice(i, i + 2)
    if (TWO_CHAR_OPS.has(two)) {
      advance(2)
      tokens.push({ type: 'op', val: two, line: tokLine, col: tokCol })
      continue
    }

    // Single-char operators & punctuation
    if ('+-*/%^#&|~<>=(){}[],.:;'.includes(ch)) {
      advance(1)
      tokens.push({ type: 'op', val: ch, line: tokLine, col: tokCol })
      continue
    }

    errors.push(`Строка ${tokLine}:${tokCol}: неожиданный символ '${ch}'`)
    advance(1)
  }

  tokens.push({ type: 'eof', val: '', line, col })
  return { tokens, errors }
}
