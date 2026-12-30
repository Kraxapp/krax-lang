import {
  KBC_ABSENT_FN, MAX_KBC_FUNCS, MAX_KBC_GLOBALS, MAX_KBC_STACK, VM_LIMITS, OP, OPCODE_BY_CODE, SYSCALL_BY_ID,
} from './isa.ts'
import type { CompiledFuncInfo } from './types.ts'

interface CodeLayout {
  code: Uint8Array
  functions: CompiledFuncInfo[]
  globalCount: number
  strCount: number
  permMask: number
  hooks: number[]
}

// The format has already been checked. Follow reachable branch edges once,
// without recursion. Each instruction in a function must have an unambiguous
// input height. An empty RET returns nil and does not require an operand.
function validateStack(code: Uint8Array, data: DataView, fn: CompiledFuncInfo): string | null {
  const end = fn.entryPc + fn.codeLen
  const heights = new Uint8Array(fn.codeLen).fill(255)
  const pending = [fn.entryPc, 0]
  while (pending.length) {
    let depth = pending.pop()!
    let pc = pending.pop()!
    while (pc < end) {
      const op = code[pc]
      if (op === OP.HALT || op === OP.RET) break
      const off = pc - fn.entryPc
      const def = OPCODE_BY_CODE.get(op)!
      const error = (text: string) => `${fn.name} +${off} (${def.mnemonic}): ${text}`
      if (heights[off] !== 255) {
        if (heights[off] !== depth) return error(`разная глубина стека на входе (${heights[off]} и ${depth})`)
        break
      }
      heights[off] = depth
      const count = def.inputs === 'n' ? code[pc + 1] : def.inputs === 'argc' ? code[pc + 3] : def.inputs
      if (count > depth) return error(`нужно значений в стеке: ${count}, доступно: ${depth}`)
      depth += def.outputs - count
      if (depth > MAX_KBC_STACK) return error(`переполнение стека (лимит ${MAX_KBC_STACK})`)
      pc += def.bytes
      if (def.operand === 'rel16') {
        if (op !== OP.JMP) pending.push(pc, depth)
        pc += data.getInt16(pc - 2, true)
      }
    }
  }
  return null
}

// Check the final instruction stream, including raw .hex/.db bytes. A jump to
// the function end is an implicit return. Jumping inside an operand is invalid.
export function validateCode(layout: CodeLayout): string | null {
  const { code, functions, globalCount, strCount, hooks, permMask } = layout
  if (!Number.isInteger(globalCount) || globalCount < 0 || globalCount > MAX_KBC_GLOBALS) {
    return `Число глобальных переменных вне диапазона 0..${MAX_KBC_GLOBALS}`
  }
  if (functions.length < 1 || functions.length > MAX_KBC_FUNCS) return 'Неверное число функций KBC1'
  if (hooks.some(i => i !== KBC_ABSENT_FN && (!Number.isInteger(i) || i < 0 || i >= functions.length))) {
    return 'Неверный индекс обработчика KBC1'
  }
  const starts = new Uint8Array(code.length + 1)
  const data = new DataView(code.buffer, code.byteOffset, code.byteLength)
  let cursor = 0
  for (const fn of functions) {
    const end = fn.entryPc + fn.codeLen
    if (fn.entryPc !== cursor || !Number.isInteger(end) || end < cursor || end > code.length) {
      return `Неверные границы функции '${fn.name}'`
    }
    if (!Number.isInteger(fn.localCount) || !Number.isInteger(fn.argCount) ||
        fn.localCount > 255 || fn.argCount < 0 || fn.argCount > fn.localCount) {
      return `Функция '${fn.name}': требуется от ${fn.argCount} до 255 локальных слотов`
    }
    const targets: number[] = []
    while (cursor < end) {
      const pc = cursor
      starts[pc] = 1
      const op = code[pc]
      const def = OPCODE_BY_CODE.get(op)
      const error = (msg: string) => `${fn.name} +${pc - fn.entryPc}: ${msg}`
      if (!def) return error(`неизвестный опкод 0x${op.toString(16)}`)
      cursor += def.bytes
      if (cursor > end) return error(`усечённая инструкция ${def.mnemonic}`)
      const operand = def.bytes > 2 ? data.getUint16(pc + 1, true) : code[pc + 1]
      switch (op) {
        case OP.LOAD_G:
        case OP.STORE_G:
          if (operand >= globalCount) return error('неизвестная глобальная переменная')
          break
        case OP.LOAD_L:
        case OP.STORE_L:
          if (operand >= fn.localCount) return error('неизвестная локальная переменная')
          break
        case OP.PUSH_STR:
          if (operand >= strCount) return error('неверный индекс строки')
          break
        case OP.NEW_ARR:
          if (operand > VM_LIMITS.arrayLength) return error(`массив больше ${VM_LIMITS.arrayLength} элементов`)
          break
        case OP.JMP:
        case OP.JZ:
        case OP.JNZ: {
          const target = cursor + data.getInt16(pc + 1, true)
          if (target < fn.entryPc || target > end) return error('переход за пределы функции')
          targets.push(target)
          break
        }
        case OP.CALL:
          if (!functions[operand]) return error('неизвестная функция в CALL')
          if (code[pc + 3] > MAX_KBC_STACK) return error('слишком много аргументов для стека VM')
          break
        case OP.SYS: {
          const sys = SYSCALL_BY_ID.get(operand)
          if (!sys) return error('неизвестный системный вызов')
          const argc = code[pc + 3]
          if (argc < sys.minArgs || argc > sys.maxArgs) {
            return error(`${sys.name} принимает ${sys.minArgs}..${sys.maxArgs} аргументов, передано ${argc}`)
          }
          if (!(permMask & sys.permBit)) return error(`для ${sys.name} нужно разрешение ${sys.addonPerm}`)
          break
        }
      }
    }
    if (targets.some(target => target !== end && !starts[target])) {
      return `Функция '${fn.name}': переход в середину инструкции`
    }
    const stackError = validateStack(code, data, fn)
    if (stackError) return stackError
  }
  return cursor === code.length ? null : 'Есть байты за пределами последней функции'
}
