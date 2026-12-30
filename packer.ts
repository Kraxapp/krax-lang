import {
  crc32,
  KBC_FLAG_WANTS_RAW_KEYS,
  KBC_FUNC_DESC_BYTES,
  KBC_HEADER_BYTES,
  KBC_MAGIC,
  KBC_VERSION,
  MAX_KBC_BYTES,
  MAX_KBC_FUNCS,
  MAX_KBC_GLOBALS,
  permMaskToAddonPermissions,
} from './isa.ts'
import type { KbcHeaderInfo, KraxSourceMode, PackInput } from './types.ts'
import { validateCode } from './validate.ts'

export const textEncoder = new TextEncoder()
// KBC strings have explicit boundaries. A leading BOM belongs to the string.
export const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function detectSourceMode(source: string): KraxSourceMode {
  const lines = source.split(/\r?\n/)
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (/^(?:--|;|#)?\s*@mode\s+kasm\b/i.test(trimmed)) return 'kasm'
    if (/^\.(?:fn|perm|flags|globals?|str|hex|db|name|desc|entry)\b/i.test(trimmed)) {
      return 'kasm'
    }
    if (/^(?:;|--|#|\/\/)/.test(trimmed)) continue
    break
  }
  return 'lua'
}

export function extractHeaderMeta(source: string): { name?: string; slug?: string; description?: string } {
  const nameMatch = source.match(/^[ \t]*(?:--|;|#)[ \t]*@?name\b[ \t]*:?[ \t]*(.+)/im)
  const slugMatch = source.match(/^[ \t]*(?:--|;|#)[ \t]*@?slug\b[ \t]*:?[ \t]*([a-z0-9][a-z0-9_-]{1,39})[ \t]*$/im)
  const descMatch = source.match(/^[ \t]*(?:--|;|#)[ \t]*@?desc(?:ription)?\b[ \t]*:?[ \t]*(.+)/im)
  return {
    name: nameMatch?.[1]?.trim() || undefined,
    slug: slugMatch?.[1]?.toLowerCase() || undefined,
    description: descMatch?.[1]?.trim() || undefined,
  }
}

export function packKbcBinary(input: PackInput): { bytes: Uint8Array | null; header: KbcHeaderInfo | null; errors: string[] } {
  const errors: string[] = []
  if (input.globalCount > MAX_KBC_GLOBALS) {
    errors.push(`Превышен лимит глобальных переменных: ${input.globalCount} > ${MAX_KBC_GLOBALS}`)
  }
  if (input.functions.length < 1 || input.functions.length > MAX_KBC_FUNCS) {
    errors.push(`Число функций должно быть от 1 до ${MAX_KBC_FUNCS} (сейчас ${input.functions.length})`)
  }

  if (input.strings.some(s => s.includes('\0'))) errors.push('Строка KBC1 не может содержать нулевой байт')
  if (input.strings.some(s => /[\uD800-\uDFFF]/u.test(s))) errors.push('Строка KBC1 содержит непарный суррогат Unicode')
  const encodedStrs = input.strings.map((s) => textEncoder.encode(s))
  const strOffsets: number[] = []
  let strPoolBytes = 0
  for (const buf of encodedStrs) {
    strOffsets.push(strPoolBytes)
    strPoolBytes += buf.byteLength + 1
  }
  if (strPoolBytes > 0xffff) {
    errors.push(`Пул строк превышает 64 КБ (${strPoolBytes} Б)`)
  }

  const strOffsetsBytes = input.strings.length * 2
  const funcTableBytes = input.functions.length * KBC_FUNC_DESC_BYTES
  const totalBytes = KBC_HEADER_BYTES + strOffsetsBytes + funcTableBytes + strPoolBytes + input.code.byteLength

  if (totalBytes > MAX_KBC_BYTES) {
    errors.push(`Размер байткода KBC1 превышает лимит ${MAX_KBC_BYTES} Б (${totalBytes} Б)`)
  }
  if (!errors.length) {
    const invalid = validateCode({
      ...input,
      strCount: input.strings.length,
      hooks: [input.fnMount, input.fnTick, input.fnAction, input.fnDraw, input.fnUnmount, input.initFn],
    })
    if (invalid) errors.push(invalid)
  }
  if (errors.length > 0) {
    return { bytes: null, header: null, errors }
  }

  const out = new Uint8Array(totalBytes)
  const dv = new DataView(out.buffer)

  // Magic "KBC1"
  out[0] = KBC_MAGIC.charCodeAt(0)
  out[1] = KBC_MAGIC.charCodeAt(1)
  out[2] = KBC_MAGIC.charCodeAt(2)
  out[3] = KBC_MAGIC.charCodeAt(3)
  dv.setUint8(4, KBC_VERSION)
  dv.setUint8(5, input.flags & 0xff)
  dv.setUint16(6, input.permMask & 0xffff, true)
  dv.setUint16(8, input.globalCount & 0xffff, true)
  dv.setUint16(10, input.strings.length & 0xffff, true)
  dv.setUint16(12, strPoolBytes & 0xffff, true)
  dv.setUint16(14, input.functions.length & 0xffff, true)
  dv.setUint16(16, input.fnMount & 0xffff, true)
  dv.setUint16(18, input.fnTick & 0xffff, true)
  dv.setUint16(20, input.fnAction & 0xffff, true)
  dv.setUint16(22, input.fnDraw & 0xffff, true)
  dv.setUint16(24, input.fnUnmount & 0xffff, true)
  dv.setUint16(26, input.initFn & 0xffff, true)
  dv.setUint32(28, input.code.byteLength >>> 0, true)

  let cursor = KBC_HEADER_BYTES
  for (const off of strOffsets) {
    dv.setUint16(cursor, off & 0xffff, true)
    cursor += 2
  }

  for (const fn of input.functions) {
    const nameIdx = input.strings.indexOf(fn.name)
    dv.setUint16(cursor, nameIdx < 0 ? 0xffff : nameIdx, true)
    dv.setUint8(cursor + 2, fn.argCount & 0xff)
    dv.setUint8(cursor + 3, fn.localCount & 0xff)
    dv.setUint16(cursor + 4, fn.entryPc & 0xffff, true)
    dv.setUint16(cursor + 6, fn.codeLen & 0xffff, true)
    cursor += KBC_FUNC_DESC_BYTES
  }

  for (const buf of encodedStrs) {
    out.set(buf, cursor)
    cursor += buf.byteLength
    out[cursor++] = 0
  }

  out.set(input.code, cursor)

  const sum = crc32(out)
  const header: KbcHeaderInfo = {
    version: KBC_VERSION,
    flags: input.flags & 0xff,
    wantsRawKeys: (input.flags & KBC_FLAG_WANTS_RAW_KEYS) !== 0,
    permMask: input.permMask & 0xffff,
    permissions: permMaskToAddonPermissions(input.permMask & 0xffff),
    globalCount: input.globalCount,
    strCount: input.strings.length,
    strPoolBytes,
    funcCount: input.functions.length,
    fnMount: input.fnMount,
    fnTick: input.fnTick,
    fnAction: input.fnAction,
    fnDraw: input.fnDraw,
    fnUnmount: input.fnUnmount,
    initFn: input.initFn,
    codeBytes: input.code.byteLength,
    totalBytes,
    crc32: sum,
    crc32Hex: sum.toString(16).padStart(8, '0'),
  }
  return { bytes: out, header, errors: [] }
}

export class CodeBuffer {
  readonly bytes: number[] = []
  private patches: Array<{ opPc: number; relOffsetPos: number; targetLabel: string }> = []
  private labels = new Map<string, number>()

  get pc(): number {
    return this.bytes.length
  }

  u8(v: number) {
    this.bytes.push(v & 0xff)
  }

  i8(v: number) {
    this.bytes.push((v << 24) >> 24 & 0xff)
  }

  u16(v: number) {
    this.bytes.push(v & 0xff, (v >> 8) & 0xff)
  }

  i16(v: number) {
    this.u16(v & 0xffff)
  }

  i32(v: number) {
    const x = v | 0
    this.bytes.push(x & 0xff, (x >> 8) & 0xff, (x >> 16) & 0xff, (x >> 24) & 0xff)
  }

  f32(v: number) {
    const buf = new ArrayBuffer(4)
    new DataView(buf).setFloat32(0, v, true)
    const u = new Uint8Array(buf)
    this.bytes.push(u[0], u[1], u[2], u[3])
  }

  defineLabel(name: string) {
    this.labels.set(name, this.bytes.length)
  }

  emitJump(opcode: number, label: string) {
    const opPc = this.bytes.length
    this.u8(opcode)
    const relOffsetPos = this.bytes.length
    this.u16(0)
    this.patches.push({ opPc, relOffsetPos, targetLabel: label })
  }

  emitJumpAbs(opcode: number, targetPc: number) {
    const opPc = this.bytes.length
    const rel = targetPc - (opPc + 3)
    this.u8(opcode)
    this.i16(rel)
  }

  resolvePatches(): string[] {
    const errs: string[] = []
    for (const p of this.patches) {
      const target = this.labels.get(p.targetLabel)
      if (target === undefined) {
        errs.push(`Неизвестная метка перехода '${p.targetLabel}'`)
        continue
      }
      const rel = target - (p.opPc + 3)
      if (rel < -32768 || rel > 32767) {
        errs.push(`Смещение перехода к '${p.targetLabel}' выходит за пределы i16 (${rel})`)
        continue
      }
      this.bytes[p.relOffsetPos] = rel & 0xff
      this.bytes[p.relOffsetPos + 1] = (rel >> 8) & 0xff
    }
    return errs
  }
}

