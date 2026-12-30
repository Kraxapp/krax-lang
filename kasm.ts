import {
  addonPermissionsToMask,
  KBC_ABSENT_FN,
  KBC_FLAG_WANTS_RAW_KEYS,
  KBC_PERM_BITS,
  MAX_KBC_FUNCS,
  MAX_KBC_GLOBALS,
  OP,
  OPCODE_BY_NAME,
  permMaskToAddonPermissions,
  SYSCALL_BY_ID,
  SYSCALL_BY_NAME,
  type OpcodeDef,
  type SyscallDef,
} from './isa.ts'
import { CodeBuffer, extractHeaderMeta, packKbcBinary, textEncoder } from './packer.ts'
import type { CompiledFuncInfo, CompileOptions, CompileResult } from './types.ts'

const directiveArgs = new Map<string, [number, number]>([
  ['.name', [1, 1]], ['.desc', [1, 1]], ['.entry', [1, 1]], ['.global', [1, 1]], ['.globals', [1, 1]],
  ['.fn', [1, 3]], ['.str', [1, 2]], ['.flags', [1, Infinity]], ['.perm', [1, Infinity]],
  ['.hex', [1, Infinity]], ['.db', [1, Infinity]],
])

function splitAsmTokens(line: string): string[] | null {
  const out: string[] = []
  let i = 0
  const n = line.length
  while (i < n) {
    while (i < n && (line[i] === ' ' || line[i] === '\t' || line[i] === ',')) i++
    if (i >= n) break
    if (line[i] === ';' || (line[i] === '-' && line[i + 1] === '-') || (line[i] === '/' && line[i + 1] === '/')) {
      break
    }
    if (line[i] === '"') {
      i++
      let s = ''
      while (i < n && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < n) {
          i++
          const esc = line[i]
          if (esc === 'n') s += '\n'
          else if (esc === 'r') s += '\r'
          else if (esc === 't') s += '\t'
          else s += esc
          i++
        } else {
          s += line[i++]
        }
      }
      if (i >= n) return null
      i++
      out.push(`"${s}"`)
      continue
    }
    const start = i
    while (i < n && line[i] !== ' ' && line[i] !== '\t' && line[i] !== ',' && line[i] !== ';') {
      if ((line[i] === '-' && line[i + 1] === '-') || (line[i] === '/' && line[i + 1] === '/')) break
      i++
    }
    out.push(line.slice(start, i))
  }
  return out
}

function parseIntLiteral(raw: string): number | null {
  if (/^[+-]?0x[0-9a-f]+$/i.test(raw)) {
    const sign = raw.startsWith('-') ? -1 : 1
    return sign * parseInt(raw.replace(/^[+-]?0x/i, ''), 16)
  }
  if (/^[+-]?\d+$/.test(raw)) return parseInt(raw, 10)
  return null
}

function parseKasmPermToken(raw: string): number | null {
  const clean = raw.toLowerCase()
  const hex = parseIntLiteral(clean)
  if (hex !== null) return hex >= 0 && hex <= 0xffff ? hex : null
  const stripped = clean.replace(/^hw\./, '').replace(/^radio\./, '')
  if (Object.hasOwn(KBC_PERM_BITS, stripped)) {
    return KBC_PERM_BITS[stripped as keyof typeof KBC_PERM_BITS]
  }
  return null
}

export function compileKasmToKbc(source: string, opts: CompileOptions = {}): CompileResult {
  const meta = extractHeaderMeta(source)
  let name = opts.name?.trim() || meta.name || opts.slug || 'KraxASM Addon'
  const slug = (opts.slug || meta.slug || 'kasm-addon').toLowerCase()
  let description = opts.description?.trim() ?? meta.description ?? ''

  const errors: string[] = []
  const warnings: string[] = []
  const detectedNs = new Set<string>()
  const strings: string[] = [name, description]
  const strMap = new Map<string, number>([
    [name, 0],
    [description, 1],
  ])
  const namedStrings = new Map<string, number>()
  const globalMap = new Map<string, number>()
  let explicitGlobals = 0
  let flags = 0
  let permMask = opts.permissions ? addonPermissionsToMask(opts.permissions) : KBC_PERM_BITS.ui

  const addStr = (val: string): number => {
    const existing = strMap.get(val)
    if (existing !== undefined) return existing
    const idx = strings.length
    strings.push(val)
    strMap.set(val, idx)
    return idx
  }

  interface PendingFunc {
    index: number
    name: string
    argCount: number
    localCount: number
    entryPc: number
    codeLen: number
    maxLocalSeen: number
  }

  const code = new CodeBuffer()
  const funcs: PendingFunc[] = []
  const funcMap = new Map<string, PendingFunc>()
  const calls: { name: string; pos: number; line: number }[] = []
  const labels = new Set<string>()
  const debugLines: { pc: number; line: number }[] = []
  let activeFn: PendingFunc | null = null
  let entryOverride: string | null = null

  const finishActiveFn = () => {
    if (!activeFn) return
    activeFn.codeLen = code.pc - activeFn.entryPc
    activeFn.localCount = Math.max(activeFn.localCount, activeFn.argCount, activeFn.maxLocalSeen)
  }

  const lines = source.split(/\r?\n/)
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const lineNo = lineIdx + 1
    let raw = lines[lineIdx].trim()
    if (!raw || raw.startsWith(';') || raw.startsWith('--') || raw.startsWith('//') || raw.startsWith('#')) {
      continue
    }
    if (/^@mode\b/i.test(raw)) continue

    let tokens = splitAsmTokens(raw)
    if (!tokens) {
      errors.push(`Строка ${lineNo}: незакрытая строка`)
      continue
    }
    if (tokens.length === 0) continue

    // Support leading label(s): `loop: PUSH_I8 1`
    while (tokens.length > 0 && tokens[0].endsWith(':') && tokens[0].length > 1) {
      const label = tokens[0].slice(0, -1)
      if (!activeFn) {
        const fn: PendingFunc = {
          index: funcs.length,
          name: 'on_draw',
          argCount: 0,
          localCount: 0,
          entryPc: code.pc,
          codeLen: 0,
          maxLocalSeen: 0,
        }
        addStr(fn.name)
        funcs.push(fn)
        funcMap.set(fn.name, fn)
        activeFn = fn
      }
      const key = `${activeFn.index}:${label}`
      if (labels.has(key)) errors.push(`Строка ${lineNo}: повторная метка '${label}'`)
      labels.add(key)
      code.defineLabel(key)
      tokens = tokens.slice(1)
    }
    if (tokens.length === 0) continue

    const opTok = tokens[0]
    const opUpper = opTok.toUpperCase()
    const opLower = opTok.toLowerCase()

    const arity = directiveArgs.get(opLower)
    if (arity && (tokens.length - 1 < arity[0] || tokens.length - 1 > arity[1])) {
      errors.push(`Строка ${lineNo}: неверное число аргументов у ${opTok}`)
      continue
    }
    // Changing an interned title later could also rewrite an earlier literal.
    if ((opLower === '.name' || opLower === '.desc') && (activeFn || namedStrings.size || strings.length > 2)) {
      errors.push(`Строка ${lineNo}: укажите ${opTok} перед строками и функциями`)
      continue
    }

    // Directives
    const rebuildHeaderStrMap = () => {
      strMap.clear()
      for (let i = 0; i < strings.length; i++) {
        if (!strMap.has(strings[i])) strMap.set(strings[i], i)
      }
    }
    if (opLower === '.name') {
      if (tokens[1]?.startsWith('"')) {
        name = tokens[1].slice(1, -1)
        strings[0] = name
        rebuildHeaderStrMap()
      } else {
        errors.push(`Строка ${lineNo}: .name ожидает строку в кавычках`)
      }
      continue
    }
    if (opLower === '.desc') {
      if (tokens[1]?.startsWith('"')) {
        description = tokens[1].slice(1, -1)
        strings[1] = description
        rebuildHeaderStrMap()
      } else {
        errors.push(`Строка ${lineNo}: .desc ожидает строку в кавычках`)
      }
      continue
    }
    if (opLower === '.flags') {
      for (const fTok of tokens.slice(1)) {
        if (fTok.toLowerCase() === 'raw_keys' || fTok.toLowerCase() === 'raw') flags |= KBC_FLAG_WANTS_RAW_KEYS
        else {
          const n = parseIntLiteral(fTok)
          if (n === null || n < 0 || n > 255) errors.push(`Строка ${lineNo}: некорректный флаг '${fTok}'`)
          else flags |= n
        }
      }
      continue
    }
    if (opLower === '.perm') {
      for (const pTok of tokens.slice(1)) {
        const bit = parseKasmPermToken(pTok)
        if (bit === null) errors.push(`Строка ${lineNo}: неизвестное разрешение '${pTok}'`)
        else permMask |= bit
      }
      continue
    }
    if (opLower === '.global') {
      const gName = tokens[1]
      if (!gName) errors.push(`Строка ${lineNo}: .global ожидает имя`)
      else if (!globalMap.has(gName)) globalMap.set(gName, globalMap.size)
      continue
    }
    if (opLower === '.globals') {
      const n = parseIntLiteral(tokens[1] || '')
      if (n === null || n < 0 || n > MAX_KBC_GLOBALS) {
        errors.push(`Строка ${lineNo}: .globals ожидает число 0..${MAX_KBC_GLOBALS}`)
      } else {
        explicitGlobals = Math.max(explicitGlobals, n)
      }
      continue
    }
    if (opLower === '.str') {
      if (tokens.length === 2 && tokens[1].startsWith('"')) {
        addStr(tokens[1].slice(1, -1))
      } else if (tokens.length === 3 && !tokens[1].startsWith('"') && tokens[2].startsWith('"')) {
        if (namedStrings.has(tokens[1])) {
          errors.push(`Строка ${lineNo}: строка '${tokens[1]}' уже объявлена`)
          continue
        }
        const idx = addStr(tokens[2].slice(1, -1))
        namedStrings.set(tokens[1], idx)
      } else {
        errors.push(`Строка ${lineNo}: .str ожидает "[имя]" "текст"`)
      }
      continue
    }
    if (opLower === '.entry') {
      if (!tokens[1]) errors.push(`Строка ${lineNo}: .entry ожидает имя функции`)
      else if (entryOverride) errors.push(`Строка ${lineNo}: повторная директива .entry`)
      else entryOverride = tokens[1]
      continue
    }
    if (opLower === '.fn') {
      finishActiveFn()
      const fnName = tokens[1]
      if (!fnName) {
        errors.push(`Строка ${lineNo}: .fn ожидает имя функции`)
        continue
      }
      if (funcMap.has(fnName)) {
        errors.push(`Строка ${lineNo}: повторная функция '${fnName}'`)
        continue
      }
      const argCount = tokens[2] ? (parseIntLiteral(tokens[2]) ?? -1) : 0
      const localCount = tokens[3] ? (parseIntLiteral(tokens[3]) ?? -1) : 0
      if (argCount < 0 || argCount > 255 || localCount < 0 || localCount > 255) {
        errors.push(`Строка ${lineNo}: некорректные argCount/localCount у функции '${fnName}'`)
        continue
      }
      addStr(fnName)
      const fn: PendingFunc = {
        index: funcs.length,
        name: fnName,
        argCount,
        localCount,
        entryPc: code.pc,
        codeLen: 0,
        maxLocalSeen: 0,
      }
      funcs.push(fn)
      funcMap.set(fnName, fn)
      activeFn = fn
      continue
    }

    // Auto-create default function if raw opcodes/.hex appear without .fn
    if (!activeFn) {
      const fn: PendingFunc = {
        index: funcs.length,
        name: 'on_draw',
        argCount: 0,
        localCount: 0,
        entryPc: code.pc,
        codeLen: 0,
        maxLocalSeen: 0,
      }
      addStr(fn.name)
      funcs.push(fn)
      funcMap.set(fn.name, fn)
      activeFn = fn
    }

    debugLines.push({ pc: code.pc, line: lineNo })
    if (opLower === '.hex' || opLower === '.db') {
      for (const item of tokens.slice(1)) {
        if (opLower === '.db' && item.startsWith('"')) {
          const rawBytes = textEncoder.encode(item.slice(1, -1))
          for (const b of rawBytes) code.u8(b)
          continue
        }
        const stripped = item.replace(/^0x/i, '')
        if (!/^[0-9a-f]+$/i.test(stripped)) {
          errors.push(`Строка ${lineNo}: некорректный hex-байт '${item}'`)
          continue
        }
        if (stripped.length <= 2) {
          code.u8(parseInt(stripped, 16))
        } else if (stripped.length % 2 === 0) {
          for (let j = 0; j < stripped.length; j += 2) {
            code.u8(parseInt(stripped.slice(j, j + 2), 16))
          }
        } else {
          errors.push(`Строка ${lineNo}: нечётная длина hex-последовательности '${item}'`)
        }
      }
      continue
    }

    const def: OpcodeDef | undefined = OPCODE_BY_NAME.get(opUpper)
    if (!def) {
      errors.push(`Строка ${lineNo}: неизвестный опкод или директива '${opTok}'`)
      continue
    }

    const maxArgs = def.operand === 'none' ? 0 : def.operand === 'call' || def.operand === 'sys' ? 2 : 1
    if (tokens.length - 1 > maxArgs) {
      errors.push(`Строка ${lineNo}: лишний операнд у ${def.mnemonic}`)
      continue
    }
    switch (def.operand) {
      case 'none':
        code.u8(def.code)
        break

      case 'i8': {
        const val = parseIntLiteral(tokens[1] || '')
        if (val === null || val < -128 || val > 127) {
          errors.push(`Строка ${lineNo}: ${def.mnemonic} ожидает i8 (-128..127)`)
        } else {
          code.u8(def.code)
          code.i8(val)
        }
        break
      }

      case 'u8': {
        const val = parseIntLiteral(tokens[1] || '')
        if (val === null || val < 0 || val > 255) {
          errors.push(`Строка ${lineNo}: ${def.mnemonic} ожидает u8 (0..255)`)
        } else {
          code.u8(def.code)
          code.u8(val)
          if (def.code === OP.LOAD_L || def.code === OP.STORE_L) {
            activeFn.maxLocalSeen = Math.max(activeFn.maxLocalSeen, val + 1)
          }
        }
        break
      }

      case 'i32': {
        const val = parseIntLiteral(tokens[1] || '')
        if (val === null || val < -2147483648 || val > 0xffffffff) {
          errors.push(`Строка ${lineNo}: ${def.mnemonic} ожидает 32-битное целое`)
        } else {
          code.u8(def.code)
          code.i32(val | 0)
        }
        break
      }

      case 'f32': {
        const val = Number(tokens[1])
        if (!tokens[1] || !Number.isFinite(Math.fround(val))) {
          errors.push(`Строка ${lineNo}: ${def.mnemonic} ожидает число с плавающей точкой`)
        } else {
          code.u8(def.code)
          code.f32(val)
        }
        break
      }

      case 'u16': {
        const arg = tokens[1]
        if (!arg) {
          errors.push(`Строка ${lineNo}: ${def.mnemonic} ожидает операнд`)
          break
        }
        if (def.code === OP.PUSH_STR) {
          let idx = parseIntLiteral(arg)
          if (idx === null) {
            if (arg.startsWith('"')) idx = addStr(arg.slice(1, -1))
            else if (namedStrings.has(arg)) idx = namedStrings.get(arg)!
          }
          if (idx === null || idx < 0 || idx > 0xffff) {
            errors.push(`Строка ${lineNo}: неизвестная строка '${arg}' для PUSH_STR`)
          } else {
            code.u8(def.code)
            code.u16(idx)
          }
        } else {
          let slot = parseIntLiteral(arg)
          if (slot === null) {
            if (!globalMap.has(arg)) globalMap.set(arg, globalMap.size)
            slot = globalMap.get(arg)!
          }
          if (slot < 0 || slot >= MAX_KBC_GLOBALS) {
            errors.push(`Строка ${lineNo}: слот глобальной переменной '${arg}' вне 0..${MAX_KBC_GLOBALS - 1}`)
          } else {
            code.u8(def.code)
            code.u16(slot)
            explicitGlobals = Math.max(explicitGlobals, slot + 1)
          }
        }
        break
      }

      case 'rel16': {
        const target = tokens[1]
        if (!target) {
          errors.push(`Строка ${lineNo}: ${def.mnemonic} ожидает метку или смещение`)
          break
        }
        const rel = parseIntLiteral(target)
        if (rel !== null) {
          if (rel < -32768 || rel > 32767) {
            errors.push(`Строка ${lineNo}: смещение перехода вне диапазона i16`)
            break
          }
          code.u8(def.code)
          code.i16(rel)
        } else {
          code.emitJump(def.code, `${activeFn.index}:${target}`)
        }
        break
      }

      case 'call': {
        const fnArg = tokens[1]
        const argc = parseIntLiteral(tokens[2] || '0')
        if (!fnArg || argc === null || argc < 0 || argc > 255) {
          errors.push(`Строка ${lineNo}: CALL ожидает <funcIdx|name> <argc>`)
          break
        }
        const fnIdx = parseIntLiteral(fnArg)
        if (fnIdx !== null && (fnIdx < 0 || fnIdx >= MAX_KBC_FUNCS)) {
          errors.push(`Строка ${lineNo}: неизвестная функция '${fnArg}' в CALL`)
        } else {
          code.u8(def.code)
          if (fnIdx === null) calls.push({ name: fnArg, pos: code.pc, line: lineNo })
          code.u16(fnIdx ?? 0)
          code.u8(argc)
        }
        break
      }

      case 'sys': {
        const sysArg = tokens[1]
        const argc = parseIntLiteral(tokens[2] || '0')
        if (!sysArg || argc === null || argc < 0 || argc > 255) {
          errors.push(`Строка ${lineNo}: SYS ожидает <sysId|name> <argc>`)
          break
        }
        let sysDef: SyscallDef | undefined
        const numId = parseIntLiteral(sysArg)
        if (numId !== null) {
          sysDef = SYSCALL_BY_ID.get(numId)
          if (!sysDef) {
            errors.push(`Строка ${lineNo}: неизвестный syscall ID 0x${numId.toString(16).padStart(4, '0')}`)
            break
          }
        } else {
          sysDef = SYSCALL_BY_NAME.get(sysArg) ?? SYSCALL_BY_NAME.get(sysArg.toLowerCase())
          if (!sysDef) {
            errors.push(`Строка ${lineNo}: неизвестный syscall '${sysArg}'`)
            break
          }
        }
        permMask |= sysDef.permBit
        detectedNs.add(sysDef.namespace)
        code.u8(def.code)
        code.u16(sysDef.id)
        code.u8(argc)
        break
      }
    }
  }

  finishActiveFn()
  for (const call of calls) {
    const fn = funcMap.get(call.name)
    if (!fn) errors.push(`Строка ${call.line}: неизвестная функция '${call.name}' в CALL`)
    else code.bytes[call.pos] = fn.index // KBC1 has at most 64 functions
  }
  if (funcs.length === 0) {
    errors.push('KraxASM файл пуст или не содержит инструкций')
  }
  errors.push(...code.resolvePatches())

  let fnMount = KBC_ABSENT_FN
  let fnTick = KBC_ABSENT_FN
  let fnAction = KBC_ABSENT_FN
  let fnDraw = KBC_ABSENT_FN
  let fnUnmount = KBC_ABSENT_FN
  let initFn = KBC_ABSENT_FN

  const compiledFuncs: CompiledFuncInfo[] = funcs.map((fn) => {
    let hookRole: CompiledFuncInfo['hookRole'] = null
    if (fn.name === 'on_mount') { hookRole = 'mount'; fnMount = fn.index }
    else if (fn.name === 'on_tick') { hookRole = 'tick'; fnTick = fn.index }
    else if (fn.name === 'on_action') { hookRole = 'action'; fnAction = fn.index }
    else if (fn.name === 'on_draw') { hookRole = 'draw'; fnDraw = fn.index }
    else if (fn.name === 'on_unmount') { hookRole = 'unmount'; fnUnmount = fn.index }
    else if (fn.name === '__init' || fn.name === 'init') { hookRole = 'init'; initFn = fn.index }
    return {
      index: fn.index,
      name: fn.name,
      argCount: fn.argCount,
      localCount: fn.localCount,
      entryPc: fn.entryPc,
      codeLen: fn.codeLen,
      hookRole,
    }
  })

  if (entryOverride) {
    const f = funcMap.get(entryOverride)
    if (!f) errors.push(`Функция входа .entry '${entryOverride}' не найдена`)
    else initFn = f.index
  }

  const globalCount = Math.max(globalMap.size, explicitGlobals)
  const codeBytes = new Uint8Array(code.bytes)
  const packed =
    errors.length === 0
      ? packKbcBinary({
          flags,
          permMask,
          globalCount,
          strings,
          functions: compiledFuncs,
          fnMount,
          fnTick,
          fnAction,
          fnDraw,
          fnUnmount,
          initFn,
          code: codeBytes,
        })
      : { bytes: null, header: null, errors: [] }

  errors.push(...packed.errors)

  return {
    ok: errors.length === 0,
    mode: 'kasm',
    name,
    slug,
    description,
    errors,
    warnings,
    detectedNamespaces: Array.from(detectedNs).sort(),
    requiredPermissions: permMaskToAddonPermissions(permMask),
    unsupportedNamespaces: [],
    bannedHits: [],
    bytecode: packed.bytes,
    header: packed.header,
    strings,
    functions: compiledFuncs,
    debug: { lines: debugLines, locals: [], globals: Object.fromEntries(globalMap) },
  }
}
