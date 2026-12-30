import type { CompileResult } from './compiler.ts'
import { OP, SYSCALL_BY_ID } from './isa.ts'

// The board keeps int32 and float32 distinct even when a float is integral.
// Expose plain numbers to callers and retain the tag on internal operands.
class FloatValue {
  readonly value: number
  constructor(value: number) { this.value = Math.fround(value) }
  toString() { return String(this.value) }
}
type Value = string | number | boolean | null | Value[] | FloatValue
const scalar = (v: Value) => v instanceof FloatValue ? v.value : v
const truth = (v: Value) => v === '' || Boolean(scalar(v))
const num = (v: Value) => v instanceof FloatValue ? v.value : typeof v === 'number' || typeof v === 'boolean' ? Number(v) : 0
const int = (v: Value) => Math.min(2147483647, Math.max(-2147483648, Math.trunc(num(v)))) || 0
const utf8Enc = new TextEncoder()
function truncateUtf8(value: string, limit: number) {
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
const str = (v: Value, bytes = 95) => truncateUtf8(Array.isArray(v) ? '[array]' : String(v ?? 'nil'), bytes)

function binary(op: number, a: Value, b: Value): Value {
  // Avoid evaluating *every* opcode (including encoding both strings) for each add.
  if (op === OP.EQ) return scalar(a) === scalar(b)
  if (op === OP.NEQ) return scalar(a) !== scalar(b)
  if (op === OP.CONCAT) return truncateUtf8(str(a, 191) + str(b, 191), 191)
  if (op >= OP.LT && op <= OP.GE) {
    const strings = typeof a === 'string' && typeof b === 'string'
    const x = strings ? cmpUtf8Bytes(a, b) : num(a)
    const y = strings ? 0 : num(b)
    return op === OP.LT ? x < y : op === OP.LE ? x <= y : op === OP.GT ? x > y : x >= y
  }
  if (op >= OP.BAND && op <= OP.SHR) {
    const x = int(a), y = int(b)
    switch (op) {
      case OP.BAND: return x & y
      case OP.BOR: return x | y
      case OP.BXOR: return x ^ y
      case OP.SHL: return x << y
      case OP.SHR: return (x >>> y) | 0
    }
  }
  if (op === OP.DIV || a instanceof FloatValue || b instanceof FloatValue) {
    const x = Math.fround(num(a)), y = Math.fround(num(b))
    switch (op) {
      case OP.ADD: return new FloatValue(x + y)
      case OP.SUB: return new FloatValue(x - y)
      case OP.MUL: return new FloatValue(x * y)
      case OP.DIV: return new FloatValue(y === 0 ? 0 : x / y)
      case OP.MOD: return new FloatValue(y === 0 ? 0 : x % y)
    }
  } else {
    const x = num(a), y = num(b)
    switch (op) {
      case OP.ADD: return (x + y) | 0
      case OP.SUB: return (x - y) | 0
      case OP.MUL: return Math.imul(x, y)
      case OP.MOD: return y === 0 ? 0 : (x % y) | 0
    }
  }
  throw Error('Неизвестная инструкция')
}
function cmpUtf8Bytes(a: string, b: string): number {
  const ba = utf8Enc.encode(a)
  const bb = utf8Enc.encode(b)
  const n = Math.min(ba.length, bb.length)
  for (let i = 0; i < n; i++) {
    if (ba[i] !== bb[i]) return ba[i] - bb[i]
  }
  return ba.length - bb.length
}
const themeTokens = [
  'bg', 'surface', 'surfacealt', 'surfacehi', 'divider', 'textprimary', 'textsecondary',
  'textdim', 'accent', 'accentbright', 'accentsoft', 'onaccent', 'ok', 'warn', 'danger',
]
const themeColors = [
  0x05070a, 0x10141b, 0x171f2c, 0x202b3d, 0x1a222f, 0xf4f7fb, 0x99a7ba, 0x66758a,
  0x304dff, 0x60a5fa, 0x132542, 0xf8fafc, 0x22c55e, 0xf59e0b, 0xef4444,
].map(c => ((c >> 8) & 0xf800) | ((c >> 5) & 0x07e0) | ((c >> 3) & 0x1f))
const actionKinds = ['none', 'up', 'down', 'left', 'right', 'select', 'back', 'action', 'shortcut', 'delete', 'char']

export type Draw = [string, ...(number | string)[]]
export class Preview {
  static readonly GAS_LIMIT = 48000
  static readonly DRAW_LIMIT = 128
  program: CompileResult
  data: DataView
  globals: Value[] = []
  commands: Draw[] = []
  notes = new Set<string>()
  sounds: number[][] = []
  led = '#242424'
  pitch = 0
  roll = 0
  battery = 85
  clock = 0
  repeat = false
  action = ''
  char = ''
  paused = false
  stopped = false
  line = 0
  breakpoint = 0
  lastRole = ''
  lastGasUsed = 0
  peakGas = 0
  peakRole = ''
  maxCommands = 0
  storage = new Map<string, string>()
  frames: { name: string; locals: Value[]; pc: number }[] = []
  private runner?: Generator<void, void>
  private readonly floatGlobals = new Set<number>()
  private readonly sourceLines = new Map<number, number>()
  private textUsed = 0
  private halted = false
  private gas = 0
  private step = false
  constructor(program: CompileResult) {
    this.program = program
    for (const { pc, line } of program.debug?.lines ?? []) {
      if (!this.sourceLines.has(pc)) this.sourceLines.set(pc, line)
    }
    const bytes = program.bytecode
    if (!bytes || !program.header) throw Error('Ошибка сборки')
    this.data = new DataView(
      bytes.buffer,
      bytes.byteOffset + bytes.length - program.header.codeBytes,
      program.header.codeBytes,
    )
  }
  run(event: 'mount' | 'tick' | 'action' | 'resume', step = false) {
    if (this.stopped) return
    if (event === 'resume') {
      if (!this.paused) return
    } else {
      if (this.paused) return
      this.runner = this.dispatch(event)
    }
    this.paused = false
    this.step = step
    try {
      this.paused = !this.runner!.next().done
    } catch (error) {
      this.frames.length = 0
      this.stopped = true
      throw error
    }
  }
  private *dispatch(event: string): Generator<void, void> {
    const h = this.program.header!
    const handlers: Record<string, number> = {
      init: h.initFn, mount: h.fnMount, draw: h.fnDraw, tick: h.fnTick, action: h.fnAction,
    }
    for (const role of event === 'mount' ? ['init', 'mount', 'draw'] : [event, 'draw']) {
      const fn = this.program.functions[handlers[role]]
      if (!fn || this.stopped) continue
      this.lastRole = role
      this.gas = Preview.GAS_LIMIT
      this.halted = false
      if (role === 'draw') {
        this.commands = []
        this.textUsed = 0
      }
      const args: Value[] = []
      if (role === 'tick') {
        if (fn.argCount >= 2) args.push(null)
        args.push(this.clock | 0)
      } else if (role === 'action') {
        const kind = Math.max(0, actionKinds.indexOf(this.action))
        if (fn.argCount === 2) args.push(null)
        args.push(kind, this.char, this.repeat)
      }
      try {
        yield* this.invoke(fn.index, args, 0, 0)
      } finally {
        const used = Math.min(Preview.GAS_LIMIT, Math.max(0, Preview.GAS_LIMIT - this.gas))
        this.lastGasUsed = used
        if (used >= this.peakGas) {
          this.peakGas = used
          this.peakRole = role
        }
        if (role === 'draw' && this.commands.length > this.maxCommands) {
          this.maxCommands = this.commands.length
        }
      }
    }
  }
  private *invoke(index: number, args: Value[], baseStack: number, baseLocal: number): Generator<void, Value> {
    const f = this.program.functions[index]
    if (!f || this.frames.length >= 16) throw Error('Недоступная функция или переполнение стека')
    if (baseLocal + f.localCount > 256) throw Error('Превышен лимит локальных слотов KraxVM (256)')
    const locals: Value[] = Array(f.localCount).fill(null)
    args.slice(0, f.argCount).forEach((a, i) => (locals[i] = a))
    const frame = { name: f.name, locals, pc: f.entryPc }
    this.frames.push(frame)
    const stack: Value[] = []
    const pop = () => {
      if (!stack.length) throw Error('Stack underflow')
      return stack.pop()!
    }
    const take = (n: number) => {
      if (stack.length < n) throw Error('Stack underflow')
      return stack.splice(stack.length - n, n)
    }
    const d = this.data
    let pc = f.entryPc
    const byte = () => d.getUint8(pc++)
    const word = () => {
      pc += 2
      return d.getUint16(pc - 2, true)
    }
    while (pc < f.entryPc + f.codeLen && !this.stopped && !this.halted) {
      if (pc < f.entryPc || --this.gas < 0) throw Error('Превышен лимит KraxVM')
      frame.pc = pc
      const mark = this.sourceLines.get(pc)
      if (mark) {
        this.line = mark
        if (this.step || this.breakpoint === this.line) yield
      }
      const op = byte()
      if (op === OP.HALT) this.halted = true
      if (op === OP.RET || this.halted) break
      switch (op) {
        case OP.NOP:
          break
        case OP.POP:
          pop()
          break
        case OP.DUP: {
          const v = pop()
          stack.push(v, v)
          break
        }
        case OP.PUSH_NIL:
          stack.push(null)
          break
        case OP.PUSH_TRUE:
        case OP.PUSH_FALSE:
          stack.push(op === OP.PUSH_TRUE)
          break
        case OP.PUSH_I8:
          stack.push(d.getInt8(pc++))
          break
        case OP.PUSH_I32:
          stack.push(d.getInt32(pc, true))
          pc += 4
          break
        case OP.PUSH_F32:
          stack.push(new FloatValue(d.getFloat32(pc, true)))
          pc += 4
          break
        case OP.PUSH_STR:
          stack.push(this.program.strings[word()])
          break
        case OP.LOAD_G: {
          const slot = word()
          const value = this.globals[slot] ?? null
          stack.push(this.floatGlobals.has(slot) ? new FloatValue(num(value)) : value)
          break
        }
        case OP.STORE_G: {
          const slot = word()
          const value = pop()
          if (value instanceof FloatValue) this.floatGlobals.add(slot)
          else this.floatGlobals.delete(slot)
          this.globals[slot] = scalar(value)
          break
        }
        case OP.LOAD_L:
          stack.push(locals[byte()] ?? null)
          break
        case OP.STORE_L:
          locals[byte()] = pop()
          break
        case OP.NEW_ARR: {
          const size = byte()
          if (size > 32) throw Error('Array limit')
          stack.push(take(size))
          break
        }
        case OP.GET_IDX: {
          const i = int(pop()),
            a = pop()
          stack.push(typeof a === 'string' ? Array.from(a)[i] ?? null : Array.isArray(a) ? a[i] ?? null : null)
          break
        }
        case OP.SET_IDX: {
          const v = pop(),
            i = int(pop()),
            a = pop()
          if (Array.isArray(a) && i >= 0 && i < 32) a[i] = v
          break
        }
        case OP.NEG: {
          const value = pop()
          stack.push(value instanceof FloatValue ? new FloatValue(-value.value) : (-num(value)) | 0)
          break
        }
        case OP.NOT:
          stack.push(!truth(pop()))
          break
        case OP.BNOT:
          stack.push(~int(pop()))
          break
        case OP.JMP:
        case OP.JZ:
        case OP.JNZ: {
          const offset = d.getInt16(pc, true)
          pc += 2
          if (op === OP.JMP || truth(pop()) === (op === OP.JNZ)) pc += offset
          break
        }
        case OP.SYS:
        case OP.CALL: {
          const id = word(),
            params = take(byte())
          if (op === OP.SYS) {
            const sysDef = SYSCALL_BY_ID.get(id)
            if (!sysDef) throw Error(`Неизвестный syscall 0x${id.toString(16).padStart(4, '0')}`)
            const permMask = this.program.header?.permMask ?? 0
            if ((permMask & sysDef.permBit) === 0) {
              throw Error(`Perm denied: ${sysDef.name}`)
            }
            stack.push(this.sys(sysDef.name, params))
          } else {
            stack.push(yield* this.invoke(id, params, baseStack + stack.length, baseLocal + f.localCount))
          }
          break
        }
        default: {
          const b = pop()
          stack.push(binary(op, pop(), b))
        }
      }
      if (baseStack + stack.length > 128) throw Error('Превышен лимит стека KraxVM (128)')
    }
    this.frames.pop()
    return stack.pop() ?? null
  }
  private sys(name: string, args: Value[]): Value {
    const [a, b, c] = args,
      x = num(a),
      y = num(b)
    switch (name) {
      case 'input.kind':
        return this.action || 'none'
      case 'input.ch':
        return this.char
      case 'input.repeat':
        return this.repeat
      case 'input.g0':
      case 'power.charging':
        return false
      case 'sys.millis':
        return this.clock | 0
      case 'sys.exit':
        this.stopped = true
        return null
      case 'ui.invalidate':
      case 'power.keep_awake':
      case 'audio.stop':
        return null
      case 'ui.width':
        return 240
      case 'ui.height':
        return 106
      case 'ui.theme': {
        if (args.length === 0) return 0
        if (typeof a !== 'string') return themeColors[int(a)] ?? 0
        const name = a.toLowerCase()
        const token = name === 'text' ? 'textprimary' : name === 'dim' ? 'textdim' : name
        return themeColors[themeTokens.indexOf(token)] ?? themeColors[9]
      }
      case 'gfx.rgb565': {
        const c8 = (v: number) => Math.max(0, Math.min(255, Math.floor(v)))
        const r = c8(x),
          g = c8(y),
          b8 = c8(num(c))
        return ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b8 >> 3)
      }
      case 'imu.ok':
        return true
      case 'imu.pitch':
        return new FloatValue(this.pitch)
      case 'imu.roll':
        return new FloatValue(this.roll)
      case 'power.pct':
        return this.battery
      case 'str.str':
        return str(a)
      case 'str.num': {
        if (a instanceof FloatValue || typeof a === 'number') return a
        if (typeof a === 'boolean') return Number(a)
        if (typeof a !== 'string') return null
        const raw = a.trim()
        if (!/^[+-]?(?:0x[0-9a-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.test(raw)) return null
        const hex = /^[+-]?0x/i.test(raw)
        const n = hex ? parseInt(raw, 16) : Number(raw)
        if (!Number.isFinite(Math.fround(n))) return null
        if (!hex && /[.e]/i.test(raw)) return new FloatValue(n)
        return n >= -2147483648 && n <= 2147483647 ? n : null
      }
      case 'str.len':
        return Array.isArray(a) ? a.length : typeof a === 'string' ? utf8Enc.encode(a).length : 0
      case 'str.sub': {
        if (typeof a !== 'string') return ''
        const chars = Array.from(a)
        const start = Math.max(0, int(b))
        const end = c === undefined ? undefined : start + Math.max(0, int(c))
        return truncateUtf8(chars.slice(start, end).join(''), 1024)
      }
      case 'math.rand': {
        if (!args.length) return new FloatValue(Math.floor(Math.random() * 16777216) / 16777216)
        const lo = args.length === 1 ? 0 : int(a)
        const hi = args.length === 1 ? int(a) - 1 : int(b)
        return lo + Math.floor(Math.random() * Math.max(1, hi - lo + 1))
      }
      case 'math.floor':
        return int(Math.floor(x))
      case 'math.abs':
        return a instanceof FloatValue ? new FloatValue(Math.abs(x)) : Math.min(2147483647, Math.abs(x))
      case 'math.cos':
        return new FloatValue(Math.cos(Math.fround(x)))
      case 'math.sin':
        return new FloatValue(Math.sin(Math.fround(x)))
      case 'math.sqrt':
        return new FloatValue(x > 0 ? Math.sqrt(Math.fround(x)) : 0)
      case 'math.min':
      case 'math.max': {
        const n = name === 'math.min' ? Math.min(x, y) : Math.max(x, y)
        return a instanceof FloatValue || b instanceof FloatValue ? new FloatValue(n) : n
      }
      case 'store.get':
      case 'store.set': {
        const key = (typeof a === 'string' ? a : str(a)).replace(/[\r\n]/g, ' ').replace(/=/g, '_')
        const validKey = key.length > 0 && utf8Enc.encode(key).length <= 47
        if (name === 'store.get') return (validKey ? this.storage.get(key) : undefined) ?? b ?? null
        if (!validKey) return false
        if (b == null) {
          this.storage.delete(key)
          return true
        }
        if (this.storage.size >= 64 && !this.storage.has(key)) return false
        const value = (typeof b === 'string' ? b : str(b)).replace(/[\r\n]/g, ' ')
        if (utf8Enc.encode(value).length > 95) return false
        let size = utf8Enc.encode(key + '=' + value).length + 1
        for (const [k, v] of this.storage) {
          if (k !== key) size += utf8Enc.encode(k + '=' + v).length + 1
        }
        if (size > 2048) return false
        this.storage.set(key, value)
        return true
      }
      case 'led.set':
        this.led = 'rgb(' + [x, y, num(c)].join(',') + ')'
        return true
      case 'led.off':
        this.led = '#242424'
        return null
      case 'led.hsv':
        this.led = 'hsl(' + x + ' ' + y / 2.55 + '% ' + num(c) / 5.1 + '%)'
        return true
      case 'audio.tone':
        if (this.sounds.length < 4) this.sounds.push([x, y || 80])
        return true
      default:
        if (name.startsWith('gfx.') || name.startsWith('ui.')) {
          if (name === 'gfx.clear') {
            this.commands = []
            this.textUsed = 0
          }
          const visible = args.map(v => typeof scalar(v) === 'number' ? num(v) : str(v))
          const text = (index: number, limit: number) => {
            const value = args[index] == null && index > 0 ? '' : str(args[index], limit)
            this.textUsed += utf8Enc.encode(value).length + 1
            if (index < args.length) visible[index] = value
          }
          if (name === 'gfx.text') text(0, 95)
          if (name === 'ui.hero' || (name === 'ui.card' && typeof a === 'string')) {
            text(0, 39)
            text(1, name === 'ui.hero' ? 47 : 63)
          }
          if (this.textUsed > 768) throw Error('Превышен лимит текста на кадр (768 Б)')
          if (this.commands.length >= Preview.DRAW_LIMIT) throw Error(`Больше ${Preview.DRAW_LIMIT} команд отрисовки`)
          this.commands.push([name, ...visible])
          return null
        }
        this.notes.add(name + ' доступно только на устройстве')
        return null
    }
  }
}
