import { VM_LIMITS } from './isa.ts'

export type Value = string | number | boolean | null | Value[] | FloatValue | DynamicText
export const scalar = (v: Value) => v instanceof FloatValue || v instanceof DynamicText ? v.value : v
export const utf8Enc = new TextEncoder()

export function truncateUtf8(value: string, limit: number) {
  if (value.length * 3 <= limit) return value
  let bytes = 0
  let units = 0
  for (const ch of value) {
    const cp = ch.codePointAt(0)!
    bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4
    if (bytes > limit) break
    units += ch.length
  }
  return value.slice(0, units)
}

// KraxVm::valueToStr renders near-integral values as decimal integers and
// uses four significant digits (%g) for other float32 values.
function floatText(n: number) {
  if (Number.isNaN(n)) return 'nan'
  if (!Number.isFinite(n)) return n < 0 ? '-inf' : 'inf'
  if (Math.abs(n) < 2147483520 && Math.abs(n - Math.round(n)) < 1e-5) return String(Math.round(n))
  const [text, power] = n.toExponential(3).split('e')
  const exponent = Number(power)
  // JavaScript rounds decimal ties away from zero. The board's %.4g
  // rounds ties to even. Scale the original float32, avoiding reciprocal
  // powers that would introduce an extra rounding before the tie test.
  const scale = 10 ** Math.abs(3 - exponent)
  const scaled = exponent <= 3 ? Math.abs(n) * scale : Math.abs(n) / scale
  const mantissa = scaled % 2 === 0.5 ? Math.sign(n) * Math.floor(scaled) / 1000 : Number(text)
  if (exponent >= -4 && exponent < 4) return String(Number(`${mantissa}e${exponent}`))
  return String(mantissa) + 'e' + (exponent < 0 ? '-' : '+') + String(Math.abs(exponent)).padStart(2, '0')
}

export class FloatValue {
  readonly value: number
  constructor(value: number) { this.value = Math.fround(value) }
  toString() { return floatText(this.value) }
}

export class DynamicText {
  readonly value: string
  readonly bytes: number
  constructor(value: string) {
    this.value = truncateUtf8(value, VM_LIMITS.stringBytes / 2)
    this.bytes = utf8Enc.encode(this.value).length + 1
  }
  toString() { return this.value }
}

const arraySlots = new WeakMap<Value[], number>()
export function str(v: Value, bytes = 95) {
  const text = Array.isArray(v) ? `[arr:${arraySlots.get(v) ?? 0}]` : String(v ?? 'nil')
  return truncateUtf8(text, bytes)
}

// Keep the same allocation units and roots as the board. A literal borrows
// the constant pool, two equal strings allocated separately still cost two
// slots, and collection must handle nested and cyclic arrays.
export class PreviewMemory {
  private readonly arrays = Array<Value[] | null>(VM_LIMITS.arrays).fill(null)
  private strings = new Set<DynamicText>()
  private used = 0
  private readonly roots: () => Iterable<Value>

  constructor(roots: () => Iterable<Value>) { this.roots = roots }

  private live(pin?: Value) {
    const arrays = new Set<Value[]>()
    const strings = new Set<DynamicText>()
    const mark = (v?: Value) => {
      if (v instanceof DynamicText) strings.add(v)
      else if (Array.isArray(v)) arrays.add(v)
    }
    mark(pin)
    for (const v of this.roots()) mark(v)
    // Set iteration visits new entries once, without recursion.
    for (const array of arrays) for (const item of array) mark(item)
    return { arrays, strings }
  }

  array(items: Value[]): Value[] {
    let slot = this.arrays.indexOf(null)
    if (slot < 0) {
      const { arrays } = this.live(items)
      this.arrays.forEach((value, i) => { if (value && !arrays.has(value)) this.arrays[i] = null })
      slot = this.arrays.indexOf(null)
    }
    if (slot < 0) throw Error(`Исчерпан пул массивов KraxVM (${VM_LIMITS.arrays})`)
    this.arrays[slot] = items
    arraySlots.set(items, slot)
    return items
  }

  text(value: string, pin?: Value): DynamicText {
    const next = new DynamicText(value)
    const full = () => this.used + next.bytes > VM_LIMITS.stringBytes || this.strings.size >= VM_LIMITS.strings
    if (full()) {
      this.strings = this.live(pin).strings
      this.used = 0
      for (const item of this.strings) this.used += item.bytes
    }
    if (full()) throw Error(`Исчерпан пул строк KraxVM (до ${VM_LIMITS.strings} строк и ${VM_LIMITS.stringBytes} Б)`)
    this.strings.add(next)
    this.used += next.bytes
    return next
  }
}
