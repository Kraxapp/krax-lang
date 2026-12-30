import type { AddonPermission } from './types.ts'
import {
  addonPermissionsToMask,
  BANNED_GLOBALS,
  KBC_ABSENT_FN,
  KBC_FLAG_WANTS_RAW_KEYS,
  KBC_PERM_BITS,
  KNOWN_NAMESPACES,
  OP,
  permMaskToAddonPermissions,
  SYSCALL_BY_NAME,
} from './isa.ts'
import { CodeBuffer } from './packer.ts'
import type { LuaExpr, LuaStmt } from './lua-parser.ts'
import type { CompiledFuncInfo } from './types.ts'

function numericLiteral(expr: LuaExpr) {
  const negated = expr.kind === 'unary' && expr.op === '-'
  const arg = negated ? expr.arg : expr
  if (arg.kind !== 'num') return null
  const n = negated && (arg.isFloat || arg.value !== -2147483648) ? -arg.value : arg.value
  const isFloat = arg.isFloat || n < -2147483648 || n > 2147483647
  return { value: isFloat ? Math.fround(n) : n, isFloat }
}

// Only loop bodies that write to the visible variable need a separate cursor.
// A shadowed assignment can conservatively reserve one extra local.
function assignsName(body: LuaStmt[], name: string): boolean {
  return body.some(st => {
    if (st.kind === 'assign') return st.targets.some(t => t.kind === 'var' && t.name === name)
    if (st.kind === 'if') return st.branches.some(b => assignsName(b.body, name)) ||
      (st.elseBody !== null && assignsName(st.elseBody, name))
    return 'body' in st && assignsName(st.body, name)
  })
}

interface LuaFuncMeta {
  index: number
  name: string
  params: string[]
  body: LuaStmt[]
  isHook: boolean
  hookRole: CompiledFuncInfo['hookRole']
  line: number
}

interface LoopContext {
  breakLabel: string
}

interface Scope {
  slots: Map<string, number>
  base: number
  firstSymbol: number
}

export class LuaCompiler {
  private readonly code = new CodeBuffer()
  private readonly strings: string[] = []
  private readonly strIndexMap = new Map<string, number>()
  readonly locals: { name: string; slot: number; start: number; end: number }[] = []
  readonly lines: { pc: number; line: number }[] = []
  readonly globals = new Map<string, number>()
  private readonly funcs = new Map<string, LuaFuncMeta>()
  private readonly orderedFuncs: LuaFuncMeta[] = []
  private readonly detectedNs = new Set<string>()
  private readonly unsupportedNs = new Set<string>()
  private readonly bannedHits = new Set<string>()
  private readonly errors: string[] = []
  private readonly warnings: string[] = []

  private flags = 0
  private permMask = KBC_PERM_BITS.ui
  private labelCounter = 0

  // Per-function compilation state
  private currentFunc: LuaFuncMeta | null = null
  private scopeStack: Scope[] = []
  private nextLocalSlot = 0
  private maxLocals = 0
  private loopStack: LoopContext[] = []

  constructor(title: string, description: string, declaredPerms?: readonly string[]) {
    // Both positions are part of the KBC1 ABI, even for identical strings.
    this.strings.push(title, description)
    this.strIndexMap.set(description, 1)
    this.strIndexMap.set(title, 0)
    if (declaredPerms) {
      this.permMask |= addonPermissionsToMask(declaredPerms)
    }
  }

  private addString(val: string): number {
    const existing = this.strIndexMap.get(val)
    if (existing !== undefined) return existing
    const idx = this.strings.length
    this.strings.push(val)
    this.strIndexMap.set(val, idx)
    return idx
  }

  private freshLabel(prefix: string): string {
    return `__L_${prefix}_${this.labelCounter++}`
  }

  private allocGlobal(name: string): number {
    const existing = this.globals.get(name)
    if (existing !== undefined) return existing
    const slot = this.globals.size
    this.globals.set(name, slot)
    return slot
  }

  private lookupLocal(name: string): number | null {
    for (let i = this.scopeStack.length - 1; i >= 0; i--) {
      const slot = this.scopeStack[i].slots.get(name)
      if (slot !== undefined) return slot
    }
    return null
  }

  private allocLocal(name: string): number {
    const slot = this.nextLocalSlot++
    if (this.nextLocalSlot > this.maxLocals) this.maxLocals = this.nextLocalSlot
    // The local count is checked before packing. Slot 255 requires 256 locals.
    const scope = this.scopeStack[this.scopeStack.length - 1]
    scope.slots.set(name, slot)
    this.locals.push({ name, slot, start: this.code.pc, end: -1 })
    return slot
  }

  private pushScope() {
    this.scopeStack.push({ slots: new Map(), base: this.nextLocalSlot, firstSymbol: this.locals.length })
  }

  private popScope() {
    const scope = this.scopeStack.pop()!
    for (let i = scope.firstSymbol; i < this.locals.length; i++) {
      if (this.locals[i].end < 0) this.locals[i].end = this.code.pc
    }
    this.nextLocalSlot = scope.base
  }

  private emitNum(v: number, isFloat: boolean) {
    if (!Number.isFinite(Math.fround(v))) {
      this.errors.push(`Строка ${this.lines.at(-1)?.line ?? 1}: число выходит за пределы float32`)
      this.code.u8(OP.PUSH_NIL)
      return
    }
    if (!isFloat && Number.isInteger(v)) {
      if (v >= -128 && v <= 127) {
        this.code.u8(OP.PUSH_I8)
        this.code.i8(v)
        return
      }
      if (v >= -2147483648 && v <= 2147483647) {
        this.code.u8(OP.PUSH_I32)
        this.code.i32(v)
        return
      }
    }
    this.code.u8(OP.PUSH_F32)
    this.code.f32(v)
  }

  private hookRoleFor(name: string): CompiledFuncInfo['hookRole'] {
    if (name === 'on_mount') return 'mount'
    if (name === 'on_tick') return 'tick'
    if (name === 'on_action') return 'action'
    if (name === 'on_draw') return 'draw'
    if (name === 'on_unmount') return 'unmount'
    return null
  }

  compile(program: LuaStmt[]): {
    strings: string[]
    functions: CompiledFuncInfo[]
    code: Uint8Array
    flags: number
    permMask: number
    globalCount: number
    fnMount: number
    fnTick: number
    fnAction: number
    fnDraw: number
    fnUnmount: number
    initFn: number
    errors: string[]
    warnings: string[]
    detectedNamespaces: string[]
    requiredPermissions: AddonPermission[]
    unsupportedNamespaces: string[]
    bannedHits: string[]
  } {
    const topStmts: LuaStmt[] = []
    for (const st of program) {
      if (st.kind === 'fn_decl') {
        if (this.funcs.has(st.name)) {
          this.errors.push(`Строка ${st.line}: повторное объявление функции '${st.name}', первое на строке ${this.funcs.get(st.name)?.line}`)
          continue
        }
        const hookRole = this.hookRoleFor(st.name)
        const meta: LuaFuncMeta = {
          index: this.orderedFuncs.length,
          name: st.name,
          params: st.params,
          body: st.body,
          isHook: hookRole !== null,
          hookRole,
          line: st.line,
        }
        this.addString(st.name)
        this.funcs.set(st.name, meta)
        this.orderedFuncs.push(meta)
      } else {
        // Reserve module-level globals early so hooks see them regardless of statement order
        if (st.kind === 'local') {
          for (const n of st.names) this.allocGlobal(n)
          topStmts.push(st)
        } else if (st.kind === 'assign') {
          for (const t of st.targets) {
            if (t.kind === 'var') this.allocGlobal(t.name)
          }
          topStmts.push(st)
        } else {
          topStmts.push(st)
        }
      }
    }

    let initMeta: LuaFuncMeta | null = null
    if (topStmts.length > 0 || this.orderedFuncs.length === 0) {
      if (this.funcs.has('__init')) this.errors.push("Имя '__init' занято инициализацией модуля")
      initMeta = {
        index: this.orderedFuncs.length,
        name: '__init',
        params: [],
        body: topStmts,
        isHook: false,
        hookRole: 'init',
        line: 1,
      }
      this.addString('__init')
      this.funcs.set('__init', initMeta)
      this.orderedFuncs.push(initMeta)
    }

    const compiledFuncs: CompiledFuncInfo[] = []
    let fnMount = KBC_ABSENT_FN
    let fnTick = KBC_ABSENT_FN
    let fnAction = KBC_ABSENT_FN
    let fnDraw = KBC_ABSENT_FN
    let fnUnmount = KBC_ABSENT_FN
    let initFn = KBC_ABSENT_FN

    for (const fn of this.orderedFuncs) {
      const entryPc = this.code.pc
      this.compileFunction(fn)
      const codeLen = this.code.pc - entryPc
      const argCount = fn.isHook ? 0 : fn.params.length
      const localCount = Math.max(argCount, this.maxLocals)
      if (localCount > 255) {
        this.errors.push(`Функция '${fn.name}': слишком много локальных слотов (${localCount} > 255)`)
      }
      compiledFuncs.push({
        index: fn.index,
        name: fn.name,
        argCount,
        localCount,
        entryPc,
        codeLen,
        hookRole: fn.hookRole,
      })
      if (fn.hookRole === 'mount') fnMount = fn.index
      else if (fn.hookRole === 'tick') fnTick = fn.index
      else if (fn.hookRole === 'action') fnAction = fn.index
      else if (fn.hookRole === 'draw') fnDraw = fn.index
      else if (fn.hookRole === 'unmount') fnUnmount = fn.index
      else if (fn.hookRole === 'init') initFn = fn.index
    }

    const patchErrors = this.code.resolvePatches()
    this.errors.push(...patchErrors)

    if (
      fnMount === KBC_ABSENT_FN &&
      fnDraw === KBC_ABSENT_FN &&
      fnTick === KBC_ABSENT_FN &&
      fnAction === KBC_ABSENT_FN
    ) {
      this.warnings.push('Не найдены хуки жизненного цикла (on_mount / on_draw / on_tick / on_action)')
    }

    return {
      strings: this.strings,
      functions: compiledFuncs,
      code: new Uint8Array(this.code.bytes),
      flags: this.flags,
      permMask: this.permMask,
      globalCount: this.globals.size,
      fnMount,
      fnTick,
      fnAction,
      fnDraw,
      fnUnmount,
      initFn,
      errors: this.errors,
      warnings: this.warnings,
      detectedNamespaces: Array.from(this.detectedNs).sort(),
      requiredPermissions: permMaskToAddonPermissions(this.permMask),
      unsupportedNamespaces: Array.from(this.unsupportedNs).sort(),
      bannedHits: Array.from(this.bannedHits).sort(),
    }
  }

  private compileFunction(fn: LuaFuncMeta) {
    this.currentFunc = fn
    this.scopeStack = []
    this.nextLocalSlot = 0
    this.maxLocals = 0
    this.loopStack = []
    this.pushScope()

    if (!fn.isHook) {
      for (const p of fn.params) {
        this.allocLocal(p)
      }
    }

    const isTopLevelInit = fn.hookRole === 'init'
    for (const st of fn.body) {
      this.compileStmt(st, isTopLevelInit)
    }

    // Ensure every function exits cleanly with a return value
    if (fn.body.at(-1)?.kind !== 'return') {
      this.code.u8(OP.PUSH_NIL)
      this.code.u8(OP.RET)
    }

    this.popScope()
    this.currentFunc = null
  }

  private isHookAliasParam(name: string): 'ctx' | 'ui' | 'gfx' | 'action' | 'now_ms' | null {
    const fn = this.currentFunc
    if (!fn || !fn.isHook) return null
    if (fn.hookRole === 'draw') {
      if (fn.params[0] === name && name !== 'ui' && name !== 'gfx') return 'ctx'
      if (name === 'ui' || fn.params[1] === name) return 'ui'
      if (name === 'gfx' || fn.params[2] === name) return 'gfx'
    }
    if (fn.hookRole === 'action') {
      if (fn.params[0] === name && name !== 'action') return 'ctx'
      if (name === 'action' || fn.params[1] === name) return 'action'
    }
    if (fn.hookRole === 'tick') {
      if (fn.params[0] === name && fn.params.length >= 2) return 'ctx'
      if (fn.params.length === 1 && fn.params[0] !== 'ctx' && fn.params[0] === name) return 'now_ms'
      if (fn.params[1] === name || name === 'now_ms') return 'now_ms'
    }
    if (fn.hookRole === 'mount' || fn.hookRole === 'unmount') {
      if (fn.params[0] === name) return 'ctx'
    }
    return null
  }

  private compileValues(values: LuaExpr[], count: number) {
    // Evaluate even discarded expressions for their side effects, before any store.
    for (let i = 0; i < values.length; i++) {
      this.compileExpr(values[i])
      if (i >= count) this.code.u8(OP.POP)
    }
    for (let i = values.length; i < count; i++) this.code.u8(OP.PUSH_NIL)
  }

  private compileStmt(st: LuaStmt, isTopLevelInit: boolean) {
    this.lines.push({ pc: this.code.pc, line: st.line })
    switch (st.kind) {
      case 'local': {
        this.compileValues(st.values, st.names.length)
        const slots = st.names.map((name) => isTopLevelInit ? this.allocGlobal(name) : this.allocLocal(name))
        for (let i = slots.length - 1; i >= 0; i--) {
          if (isTopLevelInit) {
            this.code.u8(OP.STORE_G)
            this.code.u16(slots[i])
          } else {
            this.code.u8(OP.STORE_L)
            this.code.u8(slots[i])
          }
        }
        return
      }

      case 'assign': {
        if (st.targets.length === 1 && st.targets[0].kind === 'index') {
          const target = st.targets[0]
          this.compileExpr(target.target)
          this.compileExpr(target.index)
          this.compileValues(st.values, 1)
          this.code.u8(OP.SET_IDX)
          return
        }
        // Multi-assign: evaluate all RHS values, then store right-to-left
        this.compileValues(st.values, st.targets.length)
        for (let i = st.targets.length - 1; i >= 0; i--) {
          const target = st.targets[i]
          if (target.kind === 'var') {
            const localSlot = isTopLevelInit ? null : this.lookupLocal(target.name)
            if (localSlot !== null) {
              this.code.u8(OP.STORE_L)
              this.code.u8(localSlot)
            } else {
              const gSlot = this.globals.get(target.name)
              if (gSlot !== undefined) {
                this.code.u8(OP.STORE_G)
                this.code.u16(gSlot)
              } else if (isTopLevelInit) {
                const newSlot = this.allocGlobal(target.name)
                this.code.u8(OP.STORE_G)
                this.code.u16(newSlot)
              } else {
                this.errors.push(`Строка ${st.line}: неизвестная переменная '${target.name}' (объявите 'local ${target.name}' наверху файла или внутри функции)`)
                this.code.u8(OP.POP)
              }
            }
          } else if (target.kind === 'index') {
            this.errors.push(`Строка ${st.line}: присваивание элементу массива используйте в отдельном операторе 'arr[i] = val'`)
            this.code.u8(OP.POP)
          } else {
            this.errors.push(`Строка ${st.line}: присваивание полям через '.' не поддерживается в KraxVM v1`)
            this.code.u8(OP.POP)
          }
        }
        return
      }

      case 'expr': {
        this.compileExpr(st.expr)
        this.code.u8(OP.POP)
        return
      }

      case 'if': {
        const endLabel = this.freshLabel('if_end')
        for (let i = 0; i < st.branches.length; i++) {
          const br = st.branches[i]
          const nextLabel = this.freshLabel('if_next')
          this.compileExpr(br.cond)
          this.code.emitJump(OP.JZ, nextLabel)
          this.pushScope()
          for (const inner of br.body) this.compileStmt(inner, false)
          this.popScope()
          const hasMore = i < st.branches.length - 1 || st.elseBody !== null
          if (hasMore) this.code.emitJump(OP.JMP, endLabel)
          this.code.defineLabel(nextLabel)
        }
        if (st.elseBody) {
          this.pushScope()
          for (const inner of st.elseBody) this.compileStmt(inner, false)
          this.popScope()
        }
        this.code.defineLabel(endLabel)
        return
      }

      case 'while': {
        const loopStart = this.freshLabel('while_start')
        const loopEnd = this.freshLabel('while_end')
        this.code.defineLabel(loopStart)
        this.compileExpr(st.cond)
        this.code.emitJump(OP.JZ, loopEnd)
        this.loopStack.push({ breakLabel: loopEnd })
        this.pushScope()
        for (const inner of st.body) this.compileStmt(inner, false)
        this.popScope()
        this.loopStack.pop()
        this.code.emitJump(OP.JMP, loopStart)
        this.code.defineLabel(loopEnd)
        return
      }

      case 'repeat': {
        const loopStart = this.freshLabel('rep_start')
        const loopEnd = this.freshLabel('rep_end')
        this.code.defineLabel(loopStart)
        this.loopStack.push({ breakLabel: loopEnd })
        this.pushScope()
        for (const inner of st.body) this.compileStmt(inner, false)
        this.compileExpr(st.cond)
        this.popScope()
        this.loopStack.pop()
        this.code.emitJump(OP.JZ, loopStart)
        this.code.defineLabel(loopEnd)
        return
      }

      case 'for_num':
        return this.compileNumericFor(st)

      case 'do': {
        this.pushScope()
        for (const inner of st.body) this.compileStmt(inner, false)
        this.popScope()
        return
      }

      case 'break': {
        const topLoop = this.loopStack[this.loopStack.length - 1]
        if (!topLoop) {
          this.errors.push(`Строка ${st.line}: 'break' вне цикла`)
          return
        }
        this.code.emitJump(OP.JMP, topLoop.breakLabel)
        return
      }

      case 'return': {
        if (st.values.length > 1) this.errors.push(`Строка ${st.line}: KraxVM поддерживает одно возвращаемое значение`)
        this.compileValues(st.values, 1)
        this.code.u8(OP.RET)
        return
      }

      case 'fn_decl': {
        this.errors.push(`Строка ${st.line}: вложенные объявления функций не поддерживаются в KraxVM v1; объявите '${st.name}' на верхнем уровне`)
        return
      }
    }
  }

  private compileNumericFor(st: Extract<LuaStmt, { kind: 'for_num' }>) {
    const start = numericLiteral(st.start)
    const stop = numericLiteral(st.stop)
    const step = st.step ? numericLiteral(st.step) : { value: 1, isFloat: false }
    if (step?.value === 0) this.errors.push(`Строка ${st.line}: шаг цикла for не может быть нулём`)

    // Evaluate bounds once in the outer scope. Literal steps can be emitted
    // directly at the back-edge, saving a local and the initial store.
    this.compileExpr(st.start)
    this.compileExpr(st.stop)
    if (!step && st.step) this.compileExpr(st.step)
    this.pushScope()
    const visible = this.allocLocal(st.varName)
    const cursor = assignsName(st.body, st.varName) ? this.allocLocal('(for index)') : visible
    const limit = this.allocLocal('(for limit)')
    const local = (op: number, slot: number) => {
      this.code.u8(op)
      this.code.u8(slot)
    }
    const stride = step ? -1 : this.allocLocal('(for step)')
    if (!step) local(OP.STORE_L, stride)
    local(OP.STORE_L, limit)
    local(OP.STORE_L, cursor)

    const head = this.freshLabel('for_head')
    const down = this.freshLabel('for_down')
    const body = this.freshLabel('for_body')
    const end = this.freshLabel('for_end')
    const jumpIfNegative = (label: string) => {
      local(OP.LOAD_L, stride)
      this.emitNum(0, false)
      this.code.u8(OP.LT)
      this.code.emitJump(OP.JNZ, label)
    }
    const checkLimit = (op: number) => {
      local(OP.LOAD_L, cursor)
      local(OP.LOAD_L, limit)
      this.code.u8(op)
      this.code.emitJump(OP.JZ, end)
    }
    if (!step) {
      local(OP.LOAD_L, stride)
      this.code.emitJump(OP.JZ, end)
      jumpIfNegative(down)
    }
    this.code.defineLabel(head)
    checkLimit(step && step.value < 0 ? OP.GE : OP.LE)
    if (!step) {
      this.code.emitJump(OP.JMP, body)
      this.code.defineLabel(down)
      checkLimit(OP.GE)
    }

    this.code.defineLabel(body)
    if (visible !== cursor) {
      local(OP.LOAD_L, cursor)
      local(OP.STORE_L, visible)
    }
    this.loopStack.push({ breakLabel: end })
    this.pushScope()
    for (const inner of st.body) this.compileStmt(inner, false)
    this.popScope()
    this.loopStack.pop()

    // An int32 step can wrap and a float32 step can round back to the
    // current value. Require strict progress unless the bounds prove it.
    const safe = start && stop && step && !start.isFloat && !stop.isFloat && !step.isFloat &&
      stop.value + step.value >= -2147483648 && stop.value + step.value <= 2147483647
    local(OP.LOAD_L, cursor)
    if (!safe) this.code.u8(OP.DUP)
    if (step) this.emitNum(step.value, step.isFloat)
    else local(OP.LOAD_L, stride)
    this.code.u8(OP.ADD)
    if (!safe) this.code.u8(OP.DUP)
    local(OP.STORE_L, cursor)
    if (safe) {
      this.code.emitJump(OP.JMP, head)
    } else if (step) {
      this.code.u8(step.value > 0 ? OP.LT : OP.GT)
      this.code.emitJump(OP.JNZ, head)
    } else {
      const descending = this.freshLabel('for_decrement')
      jumpIfNegative(descending)
      this.code.u8(OP.LT)
      this.code.emitJump(OP.JNZ, head)
      this.code.emitJump(OP.JMP, end)
      this.code.defineLabel(descending)
      this.code.u8(OP.GT)
      this.code.emitJump(OP.JNZ, down)
    }
    this.code.defineLabel(end)
    this.popScope()
  }

  private resolveDottedChain(expr: LuaExpr): string[] | null {
    const parts: string[] = []
    let cur: LuaExpr = expr
    while (cur.kind === 'member' || cur.kind === 'index') {
      if (cur.kind === 'member') {
        parts.unshift(cur.field)
        cur = cur.target
      } else if (cur.index.kind === 'str') {
        parts.unshift(cur.index.value)
        cur = cur.target
      } else {
        return null
      }
    }
    if (cur.kind === 'var') {
      parts.unshift(cur.name)
      return parts
    }
    return null
  }

  private checkSandboxChain(parts: string[], line: number): boolean {
    if (parts.length === 0) return false
    const root = parts[0]
    if (BANNED_GLOBALS.has(root)) {
      const label = parts.length > 1 ? `${root}.*` : root
      this.bannedHits.add(label)
      this.errors.push(`Строка ${line}: запрещённый глобальный вызов '${label}' в песочнице KraxVM`)
      return true
    }
    if (parts.join('.') === 'string.dump') {
      this.bannedHits.add('string.dump')
      this.errors.push(`Строка ${line}: запрещённый вызов 'string.dump' в песочнице KraxVM`)
      return true
    }
    return false
  }

  private compileExpr(expr: LuaExpr) {
    switch (expr.kind) {
      case 'nil':
        this.code.u8(OP.PUSH_NIL)
        return

      case 'bool':
        this.code.u8(expr.value ? OP.PUSH_TRUE : OP.PUSH_FALSE)
        return

      case 'num':
        this.emitNum(expr.value, expr.isFloat)
        return

      case 'str': {
        const idx = this.addString(expr.value)
        this.code.u8(OP.PUSH_STR)
        this.code.u16(idx)
        return
      }

      case 'array': {
        if (expr.items.length > 32) {
          this.errors.push(`Строка ${expr.line}: размер литерала массива превышает 32`)
        }
        for (const item of expr.items) this.compileExpr(item)
        this.code.u8(OP.NEW_ARR)
        this.code.u8(Math.min(32, expr.items.length))
        return
      }

      case 'table': {
        this.errors.push(`Строка ${expr.line}: словари со строковыми ключами поддерживаются только в ui.hero({...}) и ui.card({...}); используйте массивы { ... }`)
        this.code.u8(OP.PUSH_NIL)
        return
      }

      case 'var': {
        if (BANNED_GLOBALS.has(expr.name)) {
          this.bannedHits.add(expr.name)
          this.errors.push(`Строка ${expr.line}: запрещённый глобальный символ '${expr.name}'`)
          this.code.u8(OP.PUSH_NIL)
          return
        }
        const localSlot = this.lookupLocal(expr.name)
        if (localSlot !== null) {
          this.code.u8(OP.LOAD_L)
          this.code.u8(localSlot)
          return
        }
        const gSlot = this.globals.get(expr.name)
        if (gSlot !== undefined) {
          this.code.u8(OP.LOAD_G)
          this.code.u16(gSlot)
          return
        }
        const hookAlias = this.isHookAliasParam(expr.name)
        if (hookAlias === 'now_ms') {
          this.code.u8(OP.SYS)
          this.code.u16(0x0040)
          this.code.u8(0)
          return
        }
        if (hookAlias !== null) {
          this.code.u8(OP.PUSH_NIL)
          return
        }
        this.errors.push(`Строка ${expr.line}: неизвестная переменная '${expr.name}'`)
        this.code.u8(OP.PUSH_NIL)
        return
      }

      case 'index': {
        const chain = this.resolveDottedChain(expr)
        if (chain && this.checkSandboxChain(chain, expr.line)) {
          this.code.u8(OP.PUSH_NIL)
          return
        }
        this.compileExpr(expr.target)
        this.compileExpr(expr.index)
        this.code.u8(OP.GET_IDX)
        return
      }

      case 'member': {
        const chain = this.resolveDottedChain(expr)
        if (chain) {
          if (this.checkSandboxChain(chain, expr.line)) {
            this.code.u8(OP.PUSH_NIL)
            return
          }
          if(chain.length===2 && ['time','percent','running'].includes(chain[1])){
            const slot=this.globals.get('__timer_'+chain[0]+'_'+chain[1])
            if(slot!==undefined){this.code.u8(OP.LOAD_G);this.code.u16(slot);return}
          }
          // math.pi constant
          if ((chain[0] === 'math' && chain[1] === 'pi') || (chain[0] === 'krax' && chain[1] === 'math' && chain[2] === 'pi')) {
            this.code.u8(OP.PUSH_F32)
            this.code.f32(Math.PI)
            return
          }
          // action.kind / action.ch / action.repeat sugar (or custom param name in on_action)
          const isActionAlias =
            chain[0] === 'action' ||
            (chain[0] === 'krax' && chain[1] === 'input') ||
            this.isHookAliasParam(chain[0]) === 'action'
          if (isActionAlias) {
            const prop = chain[chain.length - 1]
            if (prop === 'kind' || prop === 'ch' || prop === 'repeat') {
              const sys = SYSCALL_BY_NAME.get(`input.${prop}`)!
              this.detectedNs.add('input')
              this.code.u8(OP.SYS)
              this.code.u16(sys.id)
              this.code.u8(0)
              return
            }
          }
        }
        this.errors.push(`Строка ${expr.line}: обращение к свойству '${chain ? chain.join('.') : expr.field}' не поддерживается (используйте массивы или вызовы SDK)`)
        this.code.u8(OP.PUSH_NIL)
        return
      }

      case 'unary': {
        if (expr.op === '-' && expr.arg.kind === 'num') {
          const literal = numericLiteral(expr)!
          this.emitNum(literal.value, literal.isFloat)
          return
        }
        this.compileExpr(expr.arg)
        if (expr.op === '-') this.code.u8(OP.NEG)
        else if (expr.op === 'not') this.code.u8(OP.NOT)
        else if (expr.op === '~') this.code.u8(OP.BNOT)
        else if (expr.op === '#') {
          this.code.u8(OP.SYS)
          this.code.u16(0x0050)
          this.code.u8(1)
        }
        return
      }

      case 'binary': {
        if (expr.op === 'and') {
          const endLabel = this.freshLabel('and_end')
          this.compileExpr(expr.left)
          this.code.u8(OP.DUP)
          this.code.emitJump(OP.JZ, endLabel)
          this.code.u8(OP.POP)
          this.compileExpr(expr.right)
          this.code.defineLabel(endLabel)
          return
        }
        if (expr.op === 'or') {
          const endLabel = this.freshLabel('or_end')
          this.compileExpr(expr.left)
          this.code.u8(OP.DUP)
          this.code.emitJump(OP.JNZ, endLabel)
          this.code.u8(OP.POP)
          this.compileExpr(expr.right)
          this.code.defineLabel(endLabel)
          return
        }
        this.compileExpr(expr.left)
        this.compileExpr(expr.right)
        const opMap: Record<string, number> = {
          '+': OP.ADD,
          '-': OP.SUB,
          '*': OP.MUL,
          '/': OP.DIV,
          '//': OP.DIV,
          '%': OP.MOD,
          '==': OP.EQ,
          '~=': OP.NEQ,
          '<': OP.LT,
          '<=': OP.LE,
          '>': OP.GT,
          '>=': OP.GE,
          '..': OP.CONCAT,
          '&': OP.BAND,
          '|': OP.BOR,
          '^': OP.BXOR,
          '<<': OP.SHL,
          '>>': OP.SHR,
        }
        const opcode = opMap[expr.op]
        if (opcode === undefined) {
          this.errors.push(`Строка ${expr.line}: неподдерживаемый оператор '${expr.op}'`)
          return
        }
        this.code.u8(opcode)
        if (expr.op === '//') {
          this.code.u8(OP.SYS)
          this.code.u16(0x004f) // math.floor
          this.code.u8(1)
        }
        return
      }

      case 'call': {
        this.compileCall(expr)
        return
      }
    }
  }

  private compileCall(expr: Extract<LuaExpr, { kind: 'call' }>) {
    const chain = this.resolveDottedChain(expr.callee)
    if (!chain) {
      this.errors.push(`Строка ${expr.line}: динамические вызовы функций не поддерживаются в KraxVM v1`)
      this.code.u8(OP.PUSH_NIL)
      return
    }
    if (this.checkSandboxChain(chain, expr.line)) {
      this.code.u8(OP.PUSH_NIL)
      return
    }

    // Normalize hook parameter aliases (`u.hero` inside `on_draw(ctx, u, g)`)
    let normChain = chain
    if (chain.length >= 2) {
      const alias = this.isHookAliasParam(chain[0])
      if (alias === 'ui') normChain = ['ui', ...chain.slice(1)]
      else if (alias === 'gfx') normChain = ['gfx', ...chain.slice(1)]
    }

    // Record krax.<ns> namespace
    if (normChain[0] === 'krax' && normChain.length >= 2) {
      const ns = normChain[1]
      if (KNOWN_NAMESPACES.has(ns)) this.detectedNs.add(ns)
      else this.unsupportedNs.add(ns)
    } else if (normChain.length >= 2 && KNOWN_NAMESPACES.has(normChain[0])) {
      this.detectedNs.add(normChain[0])
    }

    const dotted = normChain.join('.')

    if (chain.length === 1 && !this.funcs.has(dotted)) {
      const {line,args} = expr
      const num = (value:number):LuaExpr => ({kind:'num',value,isFloat:false,line})
      const call = (name:string, values=args):LuaExpr => {
        const [ns,field] = name.split('.')
        return {kind:'call',callee:{kind:'member',target:{kind:'var',name:ns,line},field,line},args:values,line}
      }
      const alias = new Map([['battery','power.pct'],['save','store.set'],['loadValue','store.get'],
        ['notify','ui.toast'],['pitch','imu.pitch'],['roll','imu.roll'],['card','ui.card'],['footer','ui.footer']])
      if (alias.has(dotted)) return this.compileExpr(call(alias.get(dotted)!))
      if (dotted === 'beep') return this.compileExpr(call('audio.tone',args.length ? args : [num(880),num(100)]))
      if (dotted === 'led') {
        const colors = new Map([['green',[0,200,0]],['red',[200,0,0]],['blue',[0,0,200]],['off',[0,0,0]]])
        const rgb = args[0]?.kind==='str' && args.length===1 ? colors.get(args[0].value) : null
        return this.compileExpr(call('led.set',rgb ? rgb.map(num) : args))
      }
      if (['text','title','progress'].includes(dotted)) {
        if(args.length!==1) this.errors.push('Строка '+line+': '+dotted+' ожидает один аргумент')
        const value = args[0] ?? num(0)
        if (dotted==='progress') return this.compileExpr(call('gfx.bar',[6,88,228,8].map(num).concat(value,num(0x0088ff))))
        return this.compileExpr(call('gfx.text',[call('str.str',[value]),num(8),num(dotted==='title'?6:36),num(2),num(0xffffff)]))
      }
    }

    // Special flag: krax.input.wants_raw_keys(bool)
    if (dotted === 'krax.input.wants_raw_keys' || dotted === 'input.wants_raw_keys') {
      const first = expr.args[0]
      if (!first || (first.kind === 'bool' && first.value) || (first.kind === 'num' && first.value !== 0)) {
        this.flags |= KBC_FLAG_WANTS_RAW_KEYS
      }
      this.code.u8(OP.PUSH_TRUE)
      return
    }

    // Special sugar: ui.hero({ title = ..., subtitle = ... }) and ui.card({ title = ..., body = ... })
    if ((dotted === 'ui.hero' || dotted === 'krax.ui.hero') && expr.args.length === 1 && expr.args[0].kind === 'table') {
      const entries = new Map(expr.args[0].entries.map((e) => [e.key, e.value]))
      const titleExpr = entries.get('title') ?? { kind: 'str' as const, value: '', line: expr.line }
      const subExpr = entries.get('subtitle') ?? entries.get('sub') ?? { kind: 'str' as const, value: '', line: expr.line }
      this.compileExpr(titleExpr)
      this.compileExpr(subExpr)
      const progress = entries.get('progress') ?? entries.get('prog')
      if (progress) this.compileExpr(progress)
      for (const key of entries.keys()) {
        if (!['title','subtitle','sub','progress','prog'].includes(String(key)))
          this.errors.push('Строка ' + expr.line + ': неизвестное поле ui.hero — ' + key)
      }
      this.permMask |= KBC_PERM_BITS.ui
      this.code.u8(OP.SYS)
      this.code.u16(0x0012)
      this.code.u8(progress ? 3 : 2)
      return
    }
    if ((dotted === 'ui.card' || dotted === 'krax.ui.card') && expr.args.length === 1 && expr.args[0].kind === 'table') {
      const entries = new Map(expr.args[0].entries.map((e) => [e.key, e.value]))
      const titleExpr = entries.get('title') ?? { kind: 'str' as const, value: '', line: expr.line }
      const bodyExpr = entries.get('body') ?? entries.get('text') ?? { kind: 'str' as const, value: '', line: expr.line }
      this.compileExpr(titleExpr)
      this.compileExpr(bodyExpr)
      this.permMask |= KBC_PERM_BITS.ui
      this.code.u8(OP.SYS)
      this.code.u16(0x0013)
      this.code.u8(2)
      return
    }

    // Check KraxVM syscalls
    const sys = SYSCALL_BY_NAME.get(dotted)
    if (sys) {
      if (expr.args.length < sys.minArgs || expr.args.length > sys.maxArgs) {
        const range = sys.minArgs === sys.maxArgs ? `${sys.minArgs}` : `${sys.minArgs}..${sys.maxArgs}`
        this.errors.push(`Строка ${expr.line}: '${sys.name}' ожидает ${range} аргументов, передано ${expr.args.length}`)
      }
      for (const a of expr.args) this.compileExpr(a)
      this.permMask |= sys.permBit
      this.code.u8(OP.SYS)
      this.code.u16(sys.id)
      this.code.u8(expr.args.length)
      return
    }

    // Check user-defined function
    const userFn = this.funcs.get(dotted)
    if (userFn) {
      if (expr.args.length !== userFn.params.length) {
        this.errors.push(`Строка ${expr.line}: функция '${userFn.name}' ожидает ${userFn.params.length} аргументов, передано ${expr.args.length}`)
      }
      for (const a of expr.args) this.compileExpr(a)
      this.code.u8(OP.CALL)
      this.code.u16(userFn.index)
      this.code.u8(expr.args.length)
      return
    }

    if (normChain[0] === 'krax' || KNOWN_NAMESPACES.has(normChain[0])) {
      this.errors.push(`Строка ${expr.line}: неизвестный или неподдерживаемый вызов SDK '${dotted}' в KraxVM v1`)
    } else {
      this.errors.push(`Строка ${expr.line}: вызов неизвестной функции '${dotted}'`)
    }
    this.code.u8(OP.PUSH_NIL)
  }
}
