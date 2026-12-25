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

export class LuaCompiler {
  private readonly code = new CodeBuffer()
  private readonly strings: string[] = []
  private readonly strIndexMap = new Map<string, number>()
  readonly locals:{name:string;slot:number;start:number;end:number}[]=[]
  readonly lines: {pc:number;line:number}[] = []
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
  private scopeStack: Array<Map<string, number>> = []
  private nextLocalSlot = 0
  private maxLocals = 0
  private loopStack: LoopContext[] = []

  constructor(title: string, description: string, declaredPerms?: readonly string[]) {
    this.addString(title)
    this.addString(description)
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
      const slot = this.scopeStack[i].get(name)
      if (slot !== undefined) return slot
    }
    return null
  }

  private allocLocal(name: string): number {
    const slot = this.nextLocalSlot++
    if (this.nextLocalSlot > this.maxLocals) this.maxLocals = this.nextLocalSlot
    if (slot > 255) {
      this.errors.push(`ÐŸÑ€ÐµÐ²Ñ‹ÑˆÐµÐ½ Ð»Ð¸Ð¼Ð¸Ñ‚ Ð»Ð¾ÐºÐ°Ð»ÑŒÐ½Ñ‹Ñ… Ð¿ÐµÑ€ÐµÐ¼ÐµÐ½Ð½Ñ‹Ñ… Ñ„ÑƒÐ½ÐºÑ†Ð¸Ð¸ (255)`)
      return 255
    }
    this.scopeStack[this.scopeStack.length - 1].set(name, slot)
    this.locals.push({name,slot,start:this.code.pc,end:-1})
    return slot
  }

  private pushScope() {
    this.scopeStack.push(new Map())
  }

  private popScope() {
    const popped = this.scopeStack.pop()
    if(popped){
      for(const entry of this.locals){
        if(entry.end===-1 && popped.get(entry.name)===entry.slot)entry.end=this.code.pc
      }
      this.nextLocalSlot -= popped.size
    }
  }

  private emitNum(v: number, isFloat: boolean) {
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
          this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${st.line}: Ð¿Ð¾Ð²Ñ‚Ð¾Ñ€Ð½Ð¾Ðµ Ð¾Ð±ÑŠÑÐ²Ð»ÐµÐ½Ð¸Ðµ Ñ„ÑƒÐ½ÐºÑ†Ð¸Ð¸ '${st.name}', Ð¿ÐµÑ€Ð²Ð¾Ðµ Ð½Ð° ÑÑ‚Ñ€Ð¾ÐºÐµ ${this.funcs.get(st.name)?.line}`)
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
          if (st.values.length > 0) topStmts.push(st)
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
        this.errors.push(`Ð¤ÑƒÐ½ÐºÑ†Ð¸Ñ '${fn.name}': ÑÐ»Ð¸ÑˆÐºÐ¾Ð¼ Ð¼Ð½Ð¾Ð³Ð¾ Ð»Ð¾ÐºÐ°Ð»ÑŒÐ½Ñ‹Ñ… ÑÐ»Ð¾Ñ‚Ð¾Ð² (${localCount} > 255)`)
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
      this.warnings.push('ÐÐµ Ð½Ð°Ð¹Ð´ÐµÐ½Ñ‹ Ñ…ÑƒÐºÐ¸ Ð¶Ð¸Ð·Ð½ÐµÐ½Ð½Ð¾Ð³Ð¾ Ñ†Ð¸ÐºÐ»Ð° (on_mount / on_draw / on_tick / on_action)')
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

  private compileStmt(st: LuaStmt, isTopLevelInit: boolean) {
    this.lines.push({pc:this.code.pc,line:st.line})
    switch (st.kind) {
      case 'local': {
        if (isTopLevelInit) {
          for (let i = 0; i < st.names.length; i++) {
            const slot = this.allocGlobal(st.names[i])
            if (i < st.values.length) {
              this.compileExpr(st.values[i])
            } else {
              this.code.u8(OP.PUSH_NIL)
            }
            this.code.u8(OP.STORE_G)
            this.code.u16(slot)
          }
        } else {
          // Evaluate RHS first so `local x = x + 1` reads outer x cleanly
          const slots: number[] = []
          for (let i = 0; i < st.names.length; i++) {
            if (i < st.values.length) this.compileExpr(st.values[i])
            else this.code.u8(OP.PUSH_NIL)
          }
          for (const name of st.names) slots.push(this.allocLocal(name))
          for (let i = st.names.length - 1; i >= 0; i--) {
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
          if (st.values.length > 0) this.compileExpr(st.values[0])
          else this.code.u8(OP.PUSH_NIL)
          this.code.u8(OP.SET_IDX)
          return
        }
        // Multi-assign: evaluate all RHS values, then store right-to-left
        for (let i = 0; i < st.targets.length; i++) {
          if (i < st.values.length) this.compileExpr(st.values[i])
          else this.code.u8(OP.PUSH_NIL)
        }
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
                this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${st.line}: Ð½ÐµÐ¸Ð·Ð²ÐµÑÑ‚Ð½Ð°Ñ Ð¿ÐµÑ€ÐµÐ¼ÐµÐ½Ð½Ð°Ñ '${target.name}' (Ð¾Ð±ÑŠÑÐ²Ð¸Ñ‚Ðµ 'local ${target.name}' Ð½Ð°Ð²ÐµÑ€Ñ…Ñƒ Ñ„Ð°Ð¹Ð»Ð° Ð¸Ð»Ð¸ Ð²Ð½ÑƒÑ‚Ñ€Ð¸ Ñ„ÑƒÐ½ÐºÑ†Ð¸Ð¸)`)
                this.code.u8(OP.POP)
              }
            }
          } else if (target.kind === 'index') {
            this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${st.line}: Ð¿Ñ€Ð¸ÑÐ²Ð°Ð¸Ð²Ð°Ð½Ð¸Ðµ ÑÐ»ÐµÐ¼ÐµÐ½Ñ‚Ñƒ Ð¼Ð°ÑÑÐ¸Ð²Ð° Ð¸ÑÐ¿Ð¾Ð»ÑŒÐ·ÑƒÐ¹Ñ‚Ðµ Ð² Ð¾Ñ‚Ð´ÐµÐ»ÑŒÐ½Ð¾Ð¼ Ð¾Ð¿ÐµÑ€Ð°Ñ‚Ð¾Ñ€Ðµ 'arr[i] = val'`)
            this.code.u8(OP.POP)
          } else {
            this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${st.line}: Ð¿Ñ€Ð¸ÑÐ²Ð°Ð¸Ð²Ð°Ð½Ð¸Ðµ Ð¿Ð¾Ð»ÑÐ¼ Ñ‡ÐµÑ€ÐµÐ· '.' Ð½Ðµ Ð¿Ð¾Ð´Ð´ÐµÑ€Ð¶Ð¸Ð²Ð°ÐµÑ‚ÑÑ Ð² KraxVM v1`)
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

      case 'for_num': {
        this.pushScope()
        const varSlot = this.allocLocal(st.varName)
        const stopSlot = this.allocLocal(`__for_stop_${this.labelCounter}`)
        const stepSlot = this.allocLocal(`__for_step_${this.labelCounter}`)

        this.compileExpr(st.start)
        this.code.u8(OP.STORE_L)
        this.code.u8(varSlot)

        this.compileExpr(st.stop)
        this.code.u8(OP.STORE_L)
        this.code.u8(stopSlot)

        let constStep: number | null = null
        if (!st.step) {
          constStep = 1
          this.emitNum(1, false)
        } else {
          if (st.step.kind === 'num') constStep = st.step.value
          else if (st.step.kind === 'unary' && st.step.op === '-' && st.step.arg.kind === 'num') {
            constStep = -st.step.arg.value
          }
          this.compileExpr(st.step)
        }
        this.code.u8(OP.STORE_L)
        this.code.u8(stepSlot)

        const loopHead = this.freshLabel('for_head')
        const loopBody = this.freshLabel('for_body')
        const loopEnd = this.freshLabel('for_end')
        this.code.defineLabel(loopHead)

        if (constStep !== null) {
          this.code.u8(OP.LOAD_L)
          this.code.u8(varSlot)
          this.code.u8(OP.LOAD_L)
          this.code.u8(stopSlot)
          this.code.u8(constStep >= 0 ? OP.LE : OP.GE)
          this.code.emitJump(OP.JZ, loopEnd)
        } else {
          const negCheck = this.freshLabel('for_neg')
          this.code.u8(OP.LOAD_L)
          this.code.u8(stepSlot)
          this.emitNum(0, false)
          this.code.u8(OP.GE)
          this.code.emitJump(OP.JZ, negCheck)
          this.code.u8(OP.LOAD_L)
          this.code.u8(varSlot)
          this.code.u8(OP.LOAD_L)
          this.code.u8(stopSlot)
          this.code.u8(OP.LE)
          this.code.emitJump(OP.JZ, loopEnd)
          this.code.emitJump(OP.JMP, loopBody)
          this.code.defineLabel(negCheck)
          this.code.u8(OP.LOAD_L)
          this.code.u8(varSlot)
          this.code.u8(OP.LOAD_L)
          this.code.u8(stopSlot)
          this.code.u8(OP.GE)
          this.code.emitJump(OP.JZ, loopEnd)
        }

        this.code.defineLabel(loopBody)
        this.loopStack.push({ breakLabel: loopEnd })
        this.pushScope()
        for (const inner of st.body) this.compileStmt(inner, false)
        this.popScope()
        this.loopStack.pop()

        this.code.u8(OP.LOAD_L)
        this.code.u8(varSlot)
        this.code.u8(OP.LOAD_L)
        this.code.u8(stepSlot)
        this.code.u8(OP.ADD)
        this.code.u8(OP.STORE_L)
        this.code.u8(varSlot)
        this.code.emitJump(OP.JMP, loopHead)
        this.code.defineLabel(loopEnd)
        this.popScope()
        return
      }

      case 'do': {
        this.pushScope()
        for (const inner of st.body) this.compileStmt(inner, false)
        this.popScope()
        return
      }

      case 'break': {
        const topLoop = this.loopStack[this.loopStack.length - 1]
        if (!topLoop) {
          this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${st.line}: 'break' Ð²Ð½Ðµ Ñ†Ð¸ÐºÐ»Ð°`)
          return
        }
        this.code.emitJump(OP.JMP, topLoop.breakLabel)
        return
      }

      case 'return': {
        if (st.values.length > 0) this.compileExpr(st.values[0])
        else this.code.u8(OP.PUSH_NIL)
        this.code.u8(OP.RET)
        return
      }

      case 'fn_decl': {
        this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${st.line}: Ð²Ð»Ð¾Ð¶ÐµÐ½Ð½Ñ‹Ðµ Ð¾Ð±ÑŠÑÐ²Ð»ÐµÐ½Ð¸Ñ Ñ„ÑƒÐ½ÐºÑ†Ð¸Ð¹ Ð½Ðµ Ð¿Ð¾Ð´Ð´ÐµÑ€Ð¶Ð¸Ð²Ð°ÑŽÑ‚ÑÑ Ð² KraxVM v1; Ð¾Ð±ÑŠÑÐ²Ð¸Ñ‚Ðµ '${st.name}' Ð½Ð° Ð²ÐµÑ€Ñ…Ð½ÐµÐ¼ ÑƒÑ€Ð¾Ð²Ð½Ðµ`)
        return
      }
    }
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
      this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${line}: Ð·Ð°Ð¿Ñ€ÐµÑ‰Ñ‘Ð½Ð½Ñ‹Ð¹ Ð³Ð»Ð¾Ð±Ð°Ð»ÑŒÐ½Ñ‹Ð¹ Ð²Ñ‹Ð·Ð¾Ð² '${label}' Ð² Ð¿ÐµÑÐ¾Ñ‡Ð½Ð¸Ñ†Ðµ KraxVM`)
      return true
    }
    if (parts.join('.') === 'string.dump') {
      this.bannedHits.add('string.dump')
      this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${line}: Ð·Ð°Ð¿Ñ€ÐµÑ‰Ñ‘Ð½Ð½Ñ‹Ð¹ Ð²Ñ‹Ð·Ð¾Ð² 'string.dump' Ð² Ð¿ÐµÑÐ¾Ñ‡Ð½Ð¸Ñ†Ðµ KraxVM`)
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
          this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ñ€Ð°Ð·Ð¼ÐµÑ€ Ð»Ð¸Ñ‚ÐµÑ€Ð°Ð»Ð° Ð¼Ð°ÑÑÐ¸Ð²Ð° Ð¿Ñ€ÐµÐ²Ñ‹ÑˆÐ°ÐµÑ‚ 32`)
        }
        for (const item of expr.items) this.compileExpr(item)
        this.code.u8(OP.NEW_ARR)
        this.code.u8(Math.min(32, expr.items.length))
        return
      }

      case 'table': {
        this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: ÑÐ»Ð¾Ð²Ð°Ñ€Ð¸ ÑÐ¾ ÑÑ‚Ñ€Ð¾ÐºÐ¾Ð²Ñ‹Ð¼Ð¸ ÐºÐ»ÑŽÑ‡Ð°Ð¼Ð¸ Ð¿Ð¾Ð´Ð´ÐµÑ€Ð¶Ð¸Ð²Ð°ÑŽÑ‚ÑÑ Ñ‚Ð¾Ð»ÑŒÐºÐ¾ Ð² ui.hero({...}) Ð¸ ui.card({...}); Ð¸ÑÐ¿Ð¾Ð»ÑŒÐ·ÑƒÐ¹Ñ‚Ðµ Ð¼Ð°ÑÑÐ¸Ð²Ñ‹ { ... }`)
        this.code.u8(OP.PUSH_NIL)
        return
      }

      case 'var': {
        if (BANNED_GLOBALS.has(expr.name)) {
          this.bannedHits.add(expr.name)
          this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ð·Ð°Ð¿Ñ€ÐµÑ‰Ñ‘Ð½Ð½Ñ‹Ð¹ Ð³Ð»Ð¾Ð±Ð°Ð»ÑŒÐ½Ñ‹Ð¹ ÑÐ¸Ð¼Ð²Ð¾Ð» '${expr.name}'`)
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
        this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ð½ÐµÐ¸Ð·Ð²ÐµÑÑ‚Ð½Ð°Ñ Ð¿ÐµÑ€ÐµÐ¼ÐµÐ½Ð½Ð°Ñ '${expr.name}'`)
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
        this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ð¾Ð±Ñ€Ð°Ñ‰ÐµÐ½Ð¸Ðµ Ðº ÑÐ²Ð¾Ð¹ÑÑ‚Ð²Ñƒ '${chain ? chain.join('.') : expr.field}' Ð½Ðµ Ð¿Ð¾Ð´Ð´ÐµÑ€Ð¶Ð¸Ð²Ð°ÐµÑ‚ÑÑ (Ð¸ÑÐ¿Ð¾Ð»ÑŒÐ·ÑƒÐ¹Ñ‚Ðµ Ð¼Ð°ÑÑÐ¸Ð²Ñ‹ Ð¸Ð»Ð¸ Ð²Ñ‹Ð·Ð¾Ð²Ñ‹ SDK)`)
        this.code.u8(OP.PUSH_NIL)
        return
      }

      case 'unary': {
        if (expr.op === '-' && expr.arg.kind === 'num') {
          this.emitNum(-expr.arg.value, expr.arg.isFloat)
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
          this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ð½ÐµÐ¿Ð¾Ð´Ð´ÐµÑ€Ð¶Ð¸Ð²Ð°ÐµÐ¼Ñ‹Ð¹ Ð¾Ð¿ÐµÑ€Ð°Ñ‚Ð¾Ñ€ '${expr.op}'`)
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
      this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ð´Ð¸Ð½Ð°Ð¼Ð¸Ñ‡ÐµÑÐºÐ¸Ðµ Ð²Ñ‹Ð·Ð¾Ð²Ñ‹ Ñ„ÑƒÐ½ÐºÑ†Ð¸Ð¹ Ð½Ðµ Ð¿Ð¾Ð´Ð´ÐµÑ€Ð¶Ð¸Ð²Ð°ÑŽÑ‚ÑÑ Ð² KraxVM v1`)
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
        if(args.length!==1) this.errors.push('Ð¡Ñ‚Ñ€Ð¾ÐºÐ° '+line+': '+dotted+' Ð¾Ð¶Ð¸Ð´Ð°ÐµÑ‚ Ð¾Ð´Ð¸Ð½ Ð°Ñ€Ð³ÑƒÐ¼ÐµÐ½Ñ‚')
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
          this.errors.push('Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ' + expr.line + ': Ð½ÐµÐ¸Ð·Ð²ÐµÑÑ‚Ð½Ð¾Ðµ Ð¿Ð¾Ð»Ðµ ui.hero â€” ' + key)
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
        this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: '${sys.name}' Ð¾Ð¶Ð¸Ð´Ð°ÐµÑ‚ ${range} Ð°Ñ€Ð³ÑƒÐ¼ÐµÐ½Ñ‚Ð¾Ð², Ð¿ÐµÑ€ÐµÐ´Ð°Ð½Ð¾ ${expr.args.length}`)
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
        this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ñ„ÑƒÐ½ÐºÑ†Ð¸Ñ '${userFn.name}' Ð¾Ð¶Ð¸Ð´Ð°ÐµÑ‚ ${userFn.params.length} Ð°Ñ€Ð³ÑƒÐ¼ÐµÐ½Ñ‚Ð¾Ð², Ð¿ÐµÑ€ÐµÐ´Ð°Ð½Ð¾ ${expr.args.length}`)
      }
      for (const a of expr.args) this.compileExpr(a)
      this.code.u8(OP.CALL)
      this.code.u16(userFn.index)
      this.code.u8(expr.args.length)
      return
    }

    if (normChain[0] === 'krax' || KNOWN_NAMESPACES.has(normChain[0])) {
      this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ð½ÐµÐ¸Ð·Ð²ÐµÑÑ‚Ð½Ñ‹Ð¹ Ð¸Ð»Ð¸ Ð½ÐµÐ¿Ð¾Ð´Ð´ÐµÑ€Ð¶Ð¸Ð²Ð°ÐµÐ¼Ñ‹Ð¹ Ð²Ñ‹Ð·Ð¾Ð² SDK '${dotted}' Ð² KraxVM v1`)
    } else {
      this.errors.push(`Ð¡Ñ‚Ñ€Ð¾ÐºÐ° ${expr.line}: Ð²Ñ‹Ð·Ð¾Ð² Ð½ÐµÐ¸Ð·Ð²ÐµÑÑ‚Ð½Ð¾Ð¹ Ñ„ÑƒÐ½ÐºÑ†Ð¸Ð¸ '${dotted}'`)
    }
    this.code.u8(OP.PUSH_NIL)
  }
}
