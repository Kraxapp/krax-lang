import type { CompileResult } from './compiler.ts'
import { MAX_KBC_STACK, OP, SYSCALL_BY_ID, VM_LIMITS } from './isa.ts'
import { DynamicText, FloatValue, PreviewMemory, scalar, str, truncateUtf8, utf8Enc, type Value } from './preview-memory.ts'
import { hsv, ledOff, rgb, supportsQrPayload } from './preview-output.ts'

const rawText = (v: Value) => v instanceof DynamicText ? v.value : v
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const channel = (v: Value) => clamp(int(v), 0, 255)
const truth = (v: Value) => scalar(v) === '' || Boolean(scalar(v))
const num = (v: Value) => v instanceof FloatValue ? v.value : typeof v === 'number' || typeof v === 'boolean' ? Number(v) : 0
const int = (v: Value) => Math.min(2147483647, Math.max(-2147483648, Math.trunc(num(v)))) || 0

function substring(text: string, start: number, count?: number) {
  if (start < 0 || count === 0) return ''
  let i = 0, first = -1, pos = 0
  for (const ch of text) {
    if (i === start) first = pos
    if (count !== undefined && i >= start + count) break
    pos += ch.length
    i++
  }
  return first === -1 ? '' : text.slice(first, pos)
}

function binary(op: number, a: Value, b: Value): Value {
  // Avoid evaluating *every* opcode (including encoding both strings) for each add.
  if (op === OP.EQ) return scalar(a) === scalar(b)
  if (op === OP.NEQ) return scalar(a) !== scalar(b)
  if (op >= OP.LT && op <= OP.GE) {
    const left = scalar(a), right = scalar(b)
    const strings = typeof left === 'string' && typeof right === 'string'
    const x = strings ? cmpUtf8Bytes(left, right) : num(a)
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

export type Draw = [string, ...(number | string | null)[]]
export class Preview {
  static readonly GAS_LIMIT = VM_LIMITS.instructions
  static readonly DRAW_LIMIT = VM_LIMITS.drawCommands
  program: CompileResult
  data: DataView
  globals: Value[] = []
  private drawing: Draw[] = []
  private readonly qrCodes = new Set<string>()
  private clearDrawing() {
    this.drawing = []
    this.textUsed = 0
    this.qrCodes.clear()
  }
  private footer?: Draw
  private toast?: Draw
  private toastTime = 0
  get commands(): Draw[] {
    const toast = this.toast && ((this.clock - this.toastTime) >>> 0) < 1800 ? this.toast : null
    if (!this.footer && !toast) return this.drawing
    const list = this.drawing.slice()
    if (this.footer) list.push(this.footer)
    if (toast) list.push(toast)
    return list
  }
  notes = new Set<string>()
  sounds: number[][] = []
  private volume = 65
  private readonly toneEnds: number[] = []
  audioReset = false
  led = ledOff
  firmwareVersion = 'preview'
  keepAwake = false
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
  frames: { name: string; locals: Value[]; stack: Value[]; pc: number }[] = []
  private runner?: Generator<void, void>
  private readonly tags = new Map<number, FloatValue | DynamicText>()
  private readonly memory = new PreviewMemory(() => this.roots())
  private *roots() {
    yield* this.tags.values()
    yield* this.globals
    for (const frame of this.frames) {
      yield* frame.locals
      yield* frame.stack
    }
  }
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
    this.audioReset = false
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
      if (role === 'draw') this.clearDrawing()
      const args: Value[] = []
      if (role === 'tick') {
        if (fn.argCount >= 2) args.push(null)
        args.push(this.clock | 0)
      } else if (role === 'action') {
        const kind = Math.max(0, actionKinds.indexOf(this.action))
        if (fn.argCount === 2) args.push(null)
        args.push(kind)
        if (fn.argCount >= 3) args.push(this.memory.text(this.char), this.repeat)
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
        if (role === 'draw' && this.drawing.length > this.maxCommands) {
          this.maxCommands = this.drawing.length
        }
      }
    }
  }
  private *invoke(index: number, args: Value[], baseStack: number, baseLocal: number): Generator<void, Value> {
    const f = this.program.functions[index]
    if (!f || this.frames.length >= VM_LIMITS.frames) throw Error('Недоступная функция или переполнение стека')
    if (baseLocal + f.localCount > VM_LIMITS.locals) throw Error(`Превышен лимит локальных слотов KraxVM (${VM_LIMITS.locals})`)
    const locals: Value[] = Array(f.localCount).fill(null)
    args.slice(0, f.argCount).forEach((a, i) => (locals[i] = a))
    const stack: Value[] = []
    const frame = { name: f.name, locals, stack, pc: f.entryPc }
    this.frames.push(frame)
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
    while (!this.stopped && !this.halted) {
      if (pc < f.entryPc || --this.gas < 0) throw Error('Превышен лимит KraxVM')
      // Falling through a function also consumes one instruction (implicit RET).
      if (pc >= f.entryPc + f.codeLen) break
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
          stack.push(this.tags.get(slot) ?? this.globals[slot] ?? null)
          break
        }
        case OP.STORE_G: {
          const slot = word()
          const value = pop()
          if (value instanceof FloatValue || value instanceof DynamicText) this.tags.set(slot, value)
          else this.tags.delete(slot)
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
          if (size > VM_LIMITS.arrayLength) throw Error('Array limit')
          stack.push(this.memory.array(take(size)))
          break
        }
        case OP.GET_IDX: {
          const i = int(pop()),
            a = pop()
          const raw = scalar(a)
          if (typeof raw === 'string') {
            const ch = substring(raw, i, 1)
            stack.push(ch ? this.memory.text(ch, a) : null)
          } else stack.push(Array.isArray(a) ? a[i] ?? null : null)
          break
        }
        case OP.SET_IDX: {
          const v = pop(),
            i = int(pop()),
            a = pop()
          if (Array.isArray(a) && i >= 0 && i < VM_LIMITS.arrayLength) {
            while (a.length < i) a.push(null)
            a[i] = v
          }
          break
        }
        case OP.CONCAT: {
          const b = pop(), a = pop()
          stack.push(this.memory.text(truncateUtf8(str(a, 191) + str(b, 191), 191)))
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
          const id = word(), count = byte()
          if (op === OP.SYS) {
            if (stack.length < count) throw Error('Stack underflow')
            const sysDef = SYSCALL_BY_ID.get(id)
            if (!sysDef) throw Error(`Неизвестный syscall 0x${id.toString(16).padStart(4, '0')}`)
            const permMask = this.program.header?.permMask ?? 0
            if ((permMask & sysDef.permBit) === 0) {
              throw Error(`Perm denied: ${sysDef.name}`)
            }
            // The board keeps syscall operands rooted through allocation.
            const result = this.sys(sysDef.name, stack.slice(stack.length - count))
            stack.length -= count
            stack.push(result)
          } else {
            const args = take(count)
            const result = yield* this.invoke(id, args, baseStack + stack.length, baseLocal + f.localCount)
            stack.push(result)
          }
          break
        }
        default: {
          const b = pop()
          stack.push(binary(op, pop(), b))
        }
      }
      if (baseStack + stack.length > MAX_KBC_STACK) throw Error(`Превышен лимит стека KraxVM (${MAX_KBC_STACK})`)
    }
    this.frames.pop()
    return stack.pop() ?? null
  }
  private sys(name: string, args: Value[]): Value {
    const a = rawText(args[0]), b = rawText(args[1]), c = rawText(args[2]),
      x = num(a),
      y = num(b)
    switch (name) {
      case 'input.kind':
        return this.memory.text(this.action || 'none')
      case 'input.ch':
        return this.memory.text(this.char)
      case 'input.repeat':
        return this.repeat
      case 'input.g0':
      case 'power.charging':
        return false
      case 'sys.fw':
        return this.memory.text(this.firmwareVersion)
      case 'sys.millis':
        return this.clock | 0
      case 'sys.exit':
        this.stopped = true
        return null
      case 'ui.footer': {
        const hints = args.length === 1 ? [str(a, 47)]
          : args.slice(0, args.length & ~1).map((v, i) => str(v, i % 2 ? 15 : 11))
        this.footer = hints.length === 1 && !hints[0] ? undefined : ['ui.footer', ...hints]
        return null
      }
      case 'ui.toast':
        this.toast = ['ui.toast', str(a, 39), str(b ?? 'info')]
        this.toastTime = this.clock
        return null
      case 'ui.invalidate':
        return null
      case 'power.keep_awake':
        this.keepAwake = truth(a)
        return this.keepAwake
      case 'audio.stop':
        this.sounds.length = 0
        this.toneEnds.length = 0
        this.audioReset = true
        this.volume = 65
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
        return ((channel(a) & 0xf8) << 8) | ((channel(b) & 0xfc) << 3) | (channel(c) >> 3)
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
        return this.memory.text(str(a))
      case 'str.num': {
        if (a instanceof FloatValue || typeof a === 'number') return a
        if (typeof a === 'boolean') return Number(a)
        if (typeof a !== 'string') return null
        const raw = a.replace(/^[\t-\r ]+|[\t-\r ]+$/g, '')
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
        const count = c === undefined ? undefined : Math.max(0, int(c))
        return this.memory.text(typeof a === 'string' ? substring(a, Math.max(0, int(b)), count) : '')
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
        if (name === 'store.get') {
          const found = validKey ? this.storage.get(key) : undefined
          return found === undefined ? args[1] ?? null : this.memory.text(found)
        }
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
        this.led = rgb(channel(a), channel(b), channel(c))
        return null
      case 'led.off':
        this.led = ledOff
        return null
      case 'led.hsv':
        this.led = hsv(x, y, num(c), b instanceof FloatValue || c instanceof FloatValue)
        return null
      case 'audio.tone': {
        while (this.toneEnds.length && ((this.clock - this.toneEnds[0]) | 0) >= 0) this.toneEnds.shift()
        if (this.toneEnds.length >= 4) return false
        if (args.length >= 3) this.volume = clamp(int(c), 0, 100)
        const ms = args.length >= 2 ? clamp(int(b), 10, 500) : 80
        this.toneEnds.push(((this.toneEnds.at(-1) ?? this.clock) + ms) >>> 0)
        if (this.sounds.length >= 4) this.sounds.shift()
        this.sounds.push([clamp(int(a), 120, 12000), ms, this.volume])
        return true
      }
      default:
        if (name.startsWith('gfx.') || name.startsWith('ui.')) {
          if (name === 'gfx.clear') this.clearDrawing()
          const visible = args.map(v => {
            const item = scalar(v)
            return typeof item === 'string' || item === null ? item : int(v)
          })
          const qr = name === 'gfx.qr'
          if (qr) {
            const payload = typeof a === 'string' ? a : str(a)
            if (this.qrCodes.size < VM_LIMITS.drawQrCodes && supportsQrPayload(payload)) this.qrCodes.add(payload)
            visible[0] = this.qrCodes.has(payload) ? payload : ''
          }
          if (name === 'ui.card' && typeof a !== 'string' && args.length >= 5) visible[4] = Number(truth(args[4]))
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
          if (this.textUsed > VM_LIMITS.drawTextBytes) throw Error(`Превышен лимит текста на кадр (${VM_LIMITS.drawTextBytes} Б)`)
          if (this.drawing.length >= Preview.DRAW_LIMIT) throw Error(`Больше ${Preview.DRAW_LIMIT} команд отрисовки`)
          this.drawing.push([name, ...visible])
          return qr ? visible[0] !== '' : null
        }
        this.notes.add(name + ' доступно только на устройстве')
        return null
    }
  }
}
