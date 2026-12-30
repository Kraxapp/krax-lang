import {
  crc32,
  KBC_ABSENT_FN,
  MAX_KBC_BYTES,
  KBC_FLAG_WANTS_RAW_KEYS,
  KBC_FUNC_DESC_BYTES,
  KBC_HEADER_BYTES,
  KBC_MAGIC,
  KBC_VERSION,
  OP,
  OPCODE_BY_CODE,
  permMaskToAddonPermissions,
  SYSCALL_BY_ID,
} from './isa.ts'
import { textDecoder } from './packer.ts'
import { validateCode } from './validate.ts'
import type { CompiledFuncInfo, DisassembledInstruction, DisassemblyResult, KbcHeaderInfo } from './types.ts'

export function disassembleKbc(bytes: Uint8Array): DisassemblyResult {
  const errors: string[] = []
  if (bytes.byteLength < KBC_HEADER_BYTES) {
    return { ok: false, errors: ['Файл меньше 32-байтного заголовка KBC1'], header: null, strings: [], functions: [], instructions: [], text: '' }
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
  if (magic !== KBC_MAGIC) {
    return { ok: false, errors: [`Неверная сигнатура '${magic}' (ожидалась 'KBC1')`], header: null, strings: [], functions: [], instructions: [], text: '' }
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = dv.getUint8(4)
  if (version !== KBC_VERSION) {
    errors.push(`Неподдерживаемая версия KBC: ${version}`)
  }
  const flags = dv.getUint8(5)
  const permMask = dv.getUint16(6, true)
  const globalCount = dv.getUint16(8, true)
  const strCount = dv.getUint16(10, true)
  const strPoolBytes = dv.getUint16(12, true)
  const funcCount = dv.getUint16(14, true)
  const fnMount = dv.getUint16(16, true)
  const fnTick = dv.getUint16(18, true)
  const fnAction = dv.getUint16(20, true)
  const fnDraw = dv.getUint16(22, true)
  const fnUnmount = dv.getUint16(24, true)
  const initFn = dv.getUint16(26, true)
  const codeBytes = dv.getUint32(28, true)

  const expectedMin =
    KBC_HEADER_BYTES + strCount * 2 + funcCount * KBC_FUNC_DESC_BYTES + strPoolBytes + codeBytes
  if (bytes.byteLength !== expectedMin || bytes.byteLength > MAX_KBC_BYTES) {
    return {
      ok: false,
      errors: [`Неверный размер KBC1: ${bytes.byteLength} Б, ожидалось ${expectedMin} Б, максимум ${MAX_KBC_BYTES} Б`],
      header: null,
      strings: [],
      functions: [],
      instructions: [],
      text: '',
    }
  }

  let cursor = KBC_HEADER_BYTES
  const strOffsets: number[] = []
  for (let i = 0; i < strCount; i++) {
    strOffsets.push(dv.getUint16(cursor, true))
    cursor += 2
  }

  const rawFuncs: Array<{
    index: number
    nameStrIdx: number
    argCount: number
    localCount: number
    entryPc: number
    codeLen: number
  }> = []
  for (let i = 0; i < funcCount; i++) {
    rawFuncs.push({
      index: i,
      nameStrIdx: dv.getUint16(cursor, true),
      argCount: dv.getUint8(cursor + 2),
      localCount: dv.getUint8(cursor + 3),
      entryPc: dv.getUint16(cursor + 4, true),
      codeLen: dv.getUint16(cursor + 6, true),
    })
    cursor += KBC_FUNC_DESC_BYTES
  }

  const poolStart = cursor
  const poolSlice = bytes.subarray(poolStart, poolStart + strPoolBytes)
  const strings: string[] = []
  let poolCursor = 0
  for (let i = 0; i < strCount; i++) {
    const off = strOffsets[i]
    if (off !== poolCursor || off >= poolSlice.byteLength) {
      errors.push(`Неверное смещение строки ${i}`)
      break
    }
    let end = off
    while (end < poolSlice.byteLength && poolSlice[end] !== 0) end++
    if (end === poolSlice.byteLength) {
      errors.push(`Строка ${i} не завершена`)
      break
    }
    poolCursor = end + 1
    try {
      strings.push(textDecoder.decode(poolSlice.subarray(off, end)))
    } catch {
      errors.push(`Строка ${i} содержит некорректный UTF-8`)
      break
    }
  }
  if (poolCursor !== poolSlice.byteLength) errors.push('Неверный размер пула строк')

  const functions: CompiledFuncInfo[] = rawFuncs.map((f) => {
    if (f.nameStrIdx !== KBC_ABSENT_FN && f.nameStrIdx >= strCount) errors.push('Неверный индекс имени функции')
    let hookRole: CompiledFuncInfo['hookRole'] = null
    if (f.index === fnMount) hookRole = 'mount'
    else if (f.index === fnTick) hookRole = 'tick'
    else if (f.index === fnAction) hookRole = 'action'
    else if (f.index === fnDraw) hookRole = 'draw'
    else if (f.index === fnUnmount) hookRole = 'unmount'
    else if (f.index === initFn) hookRole = 'init'
    return {
      index: f.index,
      name: strings[f.nameStrIdx] || `fn_${f.index}`,
      argCount: f.argCount,
      localCount: f.localCount,
      entryPc: f.entryPc,
      codeLen: f.codeLen,
      hookRole,
    }
  })

  const codeStart = poolStart + strPoolBytes
  const code = bytes.subarray(codeStart, codeStart + codeBytes)
  const invalid = validateCode({
    code, functions, globalCount, strCount, permMask,
    hooks: [fnMount, fnTick, fnAction, fnDraw, fnUnmount, initFn],
  })
  if (invalid) errors.push(invalid)
  const codeDv = new DataView(code.buffer, code.byteOffset, code.byteLength)
  const funcByEntry = new Map<number, CompiledFuncInfo>(functions.map((f) => [f.entryPc, f]))

  // A repeated PUSH_STR must not expand a small binary to megabytes of
  // duplicate literal text. Full values remain available in strings[].
  const quoted = new Map<number, string>()
  const label = (s: string) => s.length <= 96 ? s : Array.from(s.slice(0, 96)).slice(0, 48).join('') + '…'
  const instructions: DisassembledInstruction[] = []
  const sum = crc32(bytes)
  const checksum = sum.toString(16).padStart(8, '0')
  const lines: string[] = [
    `; KBC1 v${version} · ${bytes.byteLength} B · CRC32=0x${checksum}`,
    `; title="${strings[0] ?? ''}" desc="${strings[1] ?? ''}"`,
    `; flags=0x${flags.toString(16).padStart(2, '0')} permMask=0x${permMask.toString(16).padStart(4, '0')} (${permMaskToAddonPermissions(permMask).join(', ')}) globals=${globalCount}`,
    '',
  ]

  let pc = 0
  while (pc < code.byteLength) {
    const fnHere = funcByEntry.get(pc)
    if (fnHere) {
      lines.push(`.fn ${fnHere.name} ${fnHere.argCount} ${fnHere.localCount}  ; entry=0x${pc.toString(16).padStart(4, '0')} len=${fnHere.codeLen}B`)
    }

    const op = code[pc]
    const def = OPCODE_BY_CODE.get(op)
    if (!def) {
      const hex = op.toString(16).padStart(2, '0')
      instructions.push({
        pc,
        bytes: [op],
        bytesHex: hex,
        mnemonic: `.hex`,
        operands: hex,
        text: `.hex ${hex}`,
        comment: 'неизвестный опкод',
      })
      lines.push(`  ${pc.toString(16).padStart(4, '0')}: ${hex.padEnd(14)} .hex ${hex} ; неизвестный опкод`)
      pc += 1
      continue
    }

    if (pc + def.bytes > code.byteLength) {
      const rest = Array.from(code.subarray(pc))
      const hex = rest.map((b) => b.toString(16).padStart(2, '0')).join(' ')
      errors.push(`Усечённая инструкция ${def.mnemonic} по смещению 0x${pc.toString(16)}`)
      lines.push(`  ${pc.toString(16).padStart(4, '0')}: ${hex} ; truncated ${def.mnemonic}`)
      break
    }

    const rawBytes = Array.from(code.subarray(pc, pc + def.bytes))
    const bytesHex = rawBytes.map((b) => b.toString(16).padStart(2, '0')).join(' ')
    let operands = ''
    let comment: string | null = null

    switch (def.operand) {
      case 'none':
        break
      case 'i8': {
        const v = codeDv.getInt8(pc + 1)
        operands = String(v)
        break
      }
      case 'u8': {
        const v = codeDv.getUint8(pc + 1)
        operands = String(v)
        break
      }
      case 'i32': {
        const v = codeDv.getInt32(pc + 1, true)
        operands = v > 0xffff ? `0x${(v >>> 0).toString(16)}` : String(v)
        break
      }
      case 'f32': {
        const v = codeDv.getFloat32(pc + 1, true)
        operands = Object.is(v, -0) ? '-0.0' : Number.isInteger(v) && Math.abs(v) < 1e21 ? `${v}.0` : String(v)
        break
      }
      case 'u16': {
        const v = codeDv.getUint16(pc + 1, true)
        operands = String(v)
        if (def.code === OP.PUSH_STR && strings[v] !== undefined) {
          if (!quoted.has(v)) quoted.set(v, JSON.stringify(label(strings[v])))
          comment = quoted.get(v)!
        }
        break
      }
      case 'rel16': {
        const rel = codeDv.getInt16(pc + 1, true)
        const target = pc + 3 + rel
        operands = `${rel >= 0 ? '+' : ''}${rel}`
        comment = `-> 0x${target.toString(16).padStart(4, '0')}`
        break
      }
      case 'call': {
        const fnIdx = codeDv.getUint16(pc + 1, true)
        const argc = codeDv.getUint8(pc + 3)
        const targetFn = functions[fnIdx]
        operands = `${targetFn ? label(targetFn.name) : fnIdx} ${argc}`
        comment = targetFn ? `fn#${fnIdx}` : null
        break
      }
      case 'sys': {
        const sysId = codeDv.getUint16(pc + 1, true)
        const argc = codeDv.getUint8(pc + 3)
        const sysDef = SYSCALL_BY_ID.get(sysId)
        operands = `${sysDef ? sysDef.name : `0x${sysId.toString(16).padStart(4, '0')}`} ${argc}`
        comment = `0x${sysId.toString(16).padStart(4, '0')}`
        break
      }
    }

    const text = operands ? `${def.mnemonic} ${operands}` : def.mnemonic
    instructions.push({ pc, bytes: rawBytes, bytesHex, mnemonic: def.mnemonic, operands, text, comment })
    lines.push(
      `  ${pc.toString(16).padStart(4, '0')}: ${bytesHex.padEnd(14)} ${text}${comment ? ` ; ${comment}` : ''}`,
    )
    pc += def.bytes
  }

  const header: KbcHeaderInfo = {
    version,
    flags,
    wantsRawKeys: (flags & KBC_FLAG_WANTS_RAW_KEYS) !== 0,
    permMask,
    permissions: permMaskToAddonPermissions(permMask),
    globalCount,
    strCount,
    strPoolBytes,
    funcCount,
    fnMount,
    fnTick,
    fnAction,
    fnDraw,
    fnUnmount,
    initFn,
    codeBytes,
    totalBytes: bytes.byteLength,
    crc32: sum,
    crc32Hex: checksum,
  }

  return {
    ok: errors.length === 0,
    errors,
    header,
    strings,
    functions,
    instructions,
    text: lines.join('\n'),
  }
}

export function formatHexDump(bytes: Uint8Array, maxBytes = 1024): string {
  const len = Math.min(bytes.byteLength, maxBytes)
  const lines: string[] = []
  for (let off = 0; off < len; off += 16) {
    const slice = bytes.subarray(off, Math.min(len, off + 16))
    const hex = Array.from(slice, (b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47)
    const ascii = Array.from(slice, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')
    lines.push(`${off.toString(16).padStart(4, '0')}  ${hex}  ${ascii}`)
  }
  if (bytes.byteLength > maxBytes) {
    lines.push(`... ещё ${bytes.byteLength - maxBytes} байт`)
  }
  return lines.join('\n')
}
