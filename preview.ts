import type { CompileResult } from './compiler.ts'
import { OP, SYSCALL_BY_ID } from './isa.ts'

type Value = string | number | boolean | null | Value[]
const truth = (v: Value) => v === '' || Boolean(v)
const num = (v: Value) => (typeof v === 'number' || typeof v === 'boolean' ? Number(v) : 0)
const str = (v: Value) => (Array.isArray(v) ? '[array]' : String(v ?? 'nil').slice(0, 191))
const utf8Enc = new TextEncoder()
function cmpUtf8Bytes(a: string, b: string): number {
  const ba = utf8Enc.encode(a)
  const bb = utf8Enc.encode(b)
  const n = Math.min(ba.length, bb.length)
  for (let i = 0; i < n; i++) {
    if (ba[i] !== bb[i]) return ba[i] - bb[i]
  }
  return ba.length - bb.length
}
const DARK_THEME_RGB565: Record<string, number> = {
  bg: 0x0021,
  surface: 0x18e3,
  surfacealt: 0x2124,
  surfacehi: 0x2965,
  divider: 0x31a6,
  textprimary: 0xef7d,
  text: 0xef7d,
  textsecondary: 0x9cd3,
  textdim: 0x6b6d,
  dim: 0x6b6d,
  accent: 0x045f,
  accentbright: 0x45bf,
  accentsoft: 0x01ab,
  onaccent: 0xffff,
  ok: 0x2e8b,
  warn: 0xfd20,
  danger: 0xf986,
}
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
  private gas = 0
  private step = false
  constructor(program: CompileResult) {
    this.program = program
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
    this.paused = !this.runner!.next().done
  }
  private *dispatch(event: string): Generator<void, void> {
    for (const role of event === 'mount' ? ['init', 'mount', 'draw'] : [event, 'draw']) {
      const fn = this.program.functions.find((f) => f.hookRole === role)
      if (!fn || this.stopped) continue
      this.lastRole = role
      this.gas = Preview.GAS_LIMIT
      if (role === 'draw') this.commands = []
      try {
        yield* this.invoke(fn.index, role === 'tick' ? [null, this.clock] : [])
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
  private *invoke(index: number, args: Value[]): Generator<void, Value> {
    const f = this.program.functions[index]
    if (!f || this.frames.length >= 16) throw Error('Недоступная функция или переполнение стека')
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
    while (pc < f.entryPc + f.codeLen && !this.stopped) {
      if (pc < f.entryPc || --this.gas < 0 || stack.length > 128) throw Error('Превышен лимит KraxVM')
      frame.pc = pc
      const mark = this.program.debug?.lines.find((m) => m.pc === pc)
      if (mark) {
        this.line = mark.line
        if (this.step || this.breakpoint === this.line) yield
      }
      const op = byte()
      if (op === OP.RET || op === OP.HALT) break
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
          stack.push(d.getFloat32(pc, true))
          pc += 4
          break
        case OP.PUSH_STR:
          stack.push(this.program.strings[word()])
          break
        case OP.LOAD_G:
          stack.push(this.globals[word()] ?? null)
          break
        case OP.STORE_G:
          this.globals[word()] = pop()
          break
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
          const i = num(pop()),
            a = pop()
          stack.push(Array.isArray(a) || typeof a === 'string' ? (a[i] ?? null) : null)
          break
        }
        case OP.SET_IDX: {
          const v = pop(),
            i = num(pop()),
            a = pop()
          if (Array.isArray(a) && i >= 0 && i < 32) a[i] = v
          break
        }
        case OP.NEG:
          stack.push(-num(pop()))
          break
        case OP.NOT:
          stack.push(!truth(pop()))
          break
        case OP.BNOT:
          stack.push(~num(pop()))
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
            stack.push(yield* this.invoke(id, params))
          }
          break
        }
        default: {
          const b = pop(),
            a = pop(),
            x = num(a),
            y = num(b)
          const strCmp = typeof a === 'string' && typeof b === 'string' ? cmpUtf8Bytes(a, b) : null
          const result: Record<number, Value> = {
            [OP.ADD]: x + y,
            [OP.SUB]: x - y,
            [OP.MUL]: x * y,
            [OP.DIV]: y ? x / y : 0,
            [OP.MOD]: y ? x % y : 0,
            [OP.EQ]: a === b,
            [OP.NEQ]: a !== b,
            [OP.LT]: strCmp !== null ? strCmp < 0 : x < y,
            [OP.LE]: strCmp !== null ? strCmp <= 0 : x <= y,
            [OP.GT]: strCmp !== null ? strCmp > 0 : x > y,
            [OP.GE]: strCmp !== null ? strCmp >= 0 : x >= y,
            [OP.BAND]: x & y,
            [OP.BOR]: x | y,
            [OP.BXOR]: x ^ y,
            [OP.SHL]: x << y,
            [OP.SHR]: x >> y,
            [OP.CONCAT]: (str(a) + str(b)).slice(0, 191),
          }
          if (!(op in result)) throw Error('Неизвестная инструкция')
          stack.push(result[op])
        }
      }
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
        return this.action
      case 'input.ch':
        return this.char
      case 'input.repeat':
        return this.repeat
      case 'input.g0':
      case 'power.charging':
        return false
      case 'sys.millis':
        return this.clock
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
      case 'ui.theme':
        if (args.length === 0) return 0
        if (typeof a === 'string') return DARK_THEME_RGB565[a.toLowerCase()] ?? DARK_THEME_RGB565.accentbright
        return Object.values(DARK_THEME_RGB565)[Math.max(0, Math.floor(x))] ?? 0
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
        return this.pitch
      case 'imu.roll':
        return this.roll
      case 'power.pct':
        return this.battery
      case 'str.str':
        return str(a)
      case 'str.num':
        return Number(str(a)) || 0
      case 'str.len':
        return Array.isArray(a) ? a.length : utf8Enc.encode(str(a)).length
      case 'str.sub': {
        const chars = Array.from(str(a))
        const start = Math.max(0, Math.floor(y))
        if (start >= chars.length) return ''
        if (c === undefined) return chars.slice(start).join('')
        const takeCount = Math.max(0, Math.floor(num(c)))
        return chars.slice(start, start + takeCount).join('')
      }
      case 'math.rand':
        return !args.length
          ? Math.random()
          : args.length === 1
            ? Math.floor(Math.random() * Math.max(1, x))
            : x + Math.floor(Math.random() * Math.max(1, y - x + 1))
      case 'math.floor':
      case 'math.abs':
      case 'math.cos':
      case 'math.sin':
      case 'math.sqrt':
        return Math[name.slice(5) as 'floor'](x)
      case 'math.min':
        return Math.min(x, y)
      case 'math.max':
        return Math.max(x, y)
      case 'store.get':
        return this.storage.get(str(a)) ?? b ?? null
      case 'store.set':
        if (this.storage.size >= 128 && !this.storage.has(str(a))) return false
        if (b == null) this.storage.delete(str(a))
        else this.storage.set(str(a), str(b))
        return true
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
          if (this.commands.length >= Preview.DRAW_LIMIT) throw Error(`Больше ${Preview.DRAW_LIMIT} команд отрисовки`)
          this.commands.push([name, ...args.map((v) => (typeof v === 'number' ? v : str(v)))])
          return null
        }
        this.notes.add(name + ' доступно только на устройстве')
        return null
    }
  }
}
