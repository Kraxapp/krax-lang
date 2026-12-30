// KraxVM Bytecode ISA v1 — shared between browser compiler/disassembler, Worker validator, and KraxFW C++ VM.

import type { AddonPermission } from './types.ts'

export const KBC_MAGIC = 'KBC1'
export const KBC_VERSION = 1
export const KBC_HEADER_BYTES = 32
export const KBC_FUNC_DESC_BYTES = 8
export const MAX_KBC_BYTES = 32768
export const MAX_KBC_GLOBALS = 128
export const MAX_KBC_FUNCS = 64
export const VM_LIMITS = {
  stack: 128,
  frames: 16,
  locals: 256,
  stringBytes: 2048,
  strings: 64,
  arrays: 16,
  arrayLength: 32,
  instructions: 48000,
  drawCommands: 128,
  drawTextBytes: 768,
  drawQrCodes: 2,
} as const
export const MAX_KBC_STACK = VM_LIMITS.stack
export const KBC_ABSENT_FN = 0xffff

export const KBC_FLAG_WANTS_RAW_KEYS = 0x01

// KBC1 16-bit permission mask (header offset 6..7, little-endian)
export const KBC_PERM_BITS = {
  ui: 0x0001,
  storage: 0x0002,
  led: 0x0004,
  audio: 0x0008,
  mic: 0x0010,
  ir: 0x0020,
  imu: 0x0040,
  power: 0x0080,
  bus: 0x0100,
  wifi: 0x0200,
  ble: 0x0400,
  hid: 0x0800,
} as const

export type KbcPermKey = keyof typeof KBC_PERM_BITS

export const PERM_TO_KBC_BIT: Partial<Record<AddonPermission, number>> = {
  ui: KBC_PERM_BITS.ui,
  storage: KBC_PERM_BITS.storage,
  'hw.led': KBC_PERM_BITS.led,
  'hw.audio': KBC_PERM_BITS.audio,
  'hw.mic': KBC_PERM_BITS.mic,
  'hw.ir': KBC_PERM_BITS.ir,
  'hw.imu': KBC_PERM_BITS.imu,
  'hw.power': KBC_PERM_BITS.power,
  'hw.bus': KBC_PERM_BITS.bus,
  'radio.wifi': KBC_PERM_BITS.wifi,
  'radio.ble': KBC_PERM_BITS.ble,
  hid: KBC_PERM_BITS.hid,
}

export const KBC_BIT_TO_ADDON_PERM: ReadonlyArray<{ bit: number; kbcName: KbcPermKey; addonPerm: AddonPermission; label: string }> = [
  { bit: KBC_PERM_BITS.ui, kbcName: 'ui', addonPerm: 'ui', label: 'UI и экран' },
  { bit: KBC_PERM_BITS.storage, kbcName: 'storage', addonPerm: 'storage', label: 'Хранилище LittleFS' },
  { bit: KBC_PERM_BITS.led, kbcName: 'led', addonPerm: 'hw.led', label: 'RGB LED WS2812' },
  { bit: KBC_PERM_BITS.audio, kbcName: 'audio', addonPerm: 'hw.audio', label: 'Динамик ES8311' },
  { bit: KBC_PERM_BITS.mic, kbcName: 'mic', addonPerm: 'hw.mic', label: 'Микрофон ES8311' },
  { bit: KBC_PERM_BITS.ir, kbcName: 'ir', addonPerm: 'hw.ir', label: 'ИК-передатчик' },
  { bit: KBC_PERM_BITS.imu, kbcName: 'imu', addonPerm: 'hw.imu', label: 'IMU BMI270' },
  { bit: KBC_PERM_BITS.power, kbcName: 'power', addonPerm: 'hw.power', label: 'Питание и АКБ' },
  { bit: KBC_PERM_BITS.bus, kbcName: 'bus', addonPerm: 'hw.bus', label: 'Grove GPIO и I2C' },
  { bit: KBC_PERM_BITS.wifi, kbcName: 'wifi', addonPerm: 'radio.wifi', label: 'Wi-Fi сканер и статус' },
  { bit: KBC_PERM_BITS.ble, kbcName: 'ble', addonPerm: 'radio.ble', label: 'Bluetooth LE' },
  { bit: KBC_PERM_BITS.hid, kbcName: 'hid', addonPerm: 'hid', label: 'USB/BLE HID' },
]

export function permMaskToAddonPermissions(mask: number): AddonPermission[] {
  const out: AddonPermission[] = []
  for (const entry of KBC_BIT_TO_ADDON_PERM) {
    if ((mask & entry.bit) !== 0) out.push(entry.addonPerm)
  }
  return out.length > 0 ? out : ['ui']
}

export function addonPermissionsToMask(perms: readonly string[]): number {
  let mask = 0
  for (const p of perms) {
    const bit = PERM_TO_KBC_BIT[p as AddonPermission]
    if (bit) mask |= bit
    else if (p in KBC_PERM_BITS) mask |= KBC_PERM_BITS[p as KbcPermKey]
  }
  return mask
}

// Bytecode Opcodes (0x00..0x2B)
export const OP = {
  NOP: 0x00,
  HALT: 0x01,
  POP: 0x02,
  DUP: 0x03,
  PUSH_NIL: 0x04,
  PUSH_TRUE: 0x05,
  PUSH_FALSE: 0x06,
  PUSH_I8: 0x07,
  PUSH_I32: 0x08,
  PUSH_F32: 0x09,
  PUSH_STR: 0x0a,
  LOAD_L: 0x0b,
  STORE_L: 0x0c,
  LOAD_G: 0x0d,
  STORE_G: 0x0e,
  NEW_ARR: 0x0f,
  GET_IDX: 0x10,
  SET_IDX: 0x11,
  ADD: 0x12,
  SUB: 0x13,
  MUL: 0x14,
  DIV: 0x15,
  MOD: 0x16,
  NEG: 0x17,
  EQ: 0x18,
  NEQ: 0x19,
  LT: 0x1a,
  LE: 0x1b,
  GT: 0x1c,
  GE: 0x1d,
  NOT: 0x1e,
  CONCAT: 0x1f,
  BAND: 0x20,
  BOR: 0x21,
  BXOR: 0x22,
  BNOT: 0x23,
  SHL: 0x24,
  SHR: 0x25,
  JMP: 0x26,
  JZ: 0x27,
  JNZ: 0x28,
  CALL: 0x29,
  RET: 0x2a,
  SYS: 0x2b,
} as const

export type OpcodeValue = (typeof OP)[keyof typeof OP]
export type OpcodeMnemonic = keyof typeof OP

export type OperandShape = 'none' | 'i8' | 'u8' | 'i32' | 'f32' | 'u16' | 'rel16' | 'call' | 'sys'

export interface OpcodeDef {
  code: OpcodeValue
  mnemonic: OpcodeMnemonic
  operand: OperandShape
  bytes: number
  inputs: number | 'n' | 'argc'
  outputs: number
  stackEffect: string
  summary: string
}

const opcodeDefinitions: ReadonlyArray<Omit<OpcodeDef, 'stackEffect'>> = [
  { code: OP.NOP, mnemonic: 'NOP', operand: 'none', bytes: 1, inputs: 0, outputs: 0, summary: 'Пустая операция' },
  { code: OP.HALT, mnemonic: 'HALT', operand: 'none', bytes: 1, inputs: 0, outputs: 0, summary: 'Немедленный останов VM' },
  { code: OP.POP, mnemonic: 'POP', operand: 'none', bytes: 1, inputs: 1, outputs: 0, summary: 'Сбросить верхнее значение со стека' },
  { code: OP.DUP, mnemonic: 'DUP', operand: 'none', bytes: 1, inputs: 1, outputs: 2, summary: 'Дублировать вершину стека' },
  { code: OP.PUSH_NIL, mnemonic: 'PUSH_NIL', operand: 'none', bytes: 1, inputs: 0, outputs: 1, summary: 'Положить nil на стек' },
  { code: OP.PUSH_TRUE, mnemonic: 'PUSH_TRUE', operand: 'none', bytes: 1, inputs: 0, outputs: 1, summary: 'Положить true на стек' },
  { code: OP.PUSH_FALSE, mnemonic: 'PUSH_FALSE', operand: 'none', bytes: 1, inputs: 0, outputs: 1, summary: 'Положить false на стек' },
  { code: OP.PUSH_I8, mnemonic: 'PUSH_I8', operand: 'i8', bytes: 2, inputs: 0, outputs: 1, summary: 'Положить 8-битное знаковое целое (-128..127)' },
  { code: OP.PUSH_I32, mnemonic: 'PUSH_I32', operand: 'i32', bytes: 5, inputs: 0, outputs: 1, summary: 'Положить 32-битное знаковое целое (little-endian)' },
  { code: OP.PUSH_F32, mnemonic: 'PUSH_F32', operand: 'f32', bytes: 5, inputs: 0, outputs: 1, summary: 'Положить IEEE 754 float32 (little-endian)' },
  { code: OP.PUSH_STR, mnemonic: 'PUSH_STR', operand: 'u16', bytes: 3, inputs: 0, outputs: 1, summary: 'Положить строку из пула по индексу u16' },
  { code: OP.LOAD_L, mnemonic: 'LOAD_L', operand: 'u8', bytes: 2, inputs: 0, outputs: 1, summary: 'Прочитать локальную переменную (слот u8)' },
  { code: OP.STORE_L, mnemonic: 'STORE_L', operand: 'u8', bytes: 2, inputs: 1, outputs: 0, summary: 'Снять значение со стека и записать в локальный слот u8' },
  { code: OP.LOAD_G, mnemonic: 'LOAD_G', operand: 'u16', bytes: 3, inputs: 0, outputs: 1, summary: 'Прочитать глобальную переменную (слот u16)' },
  { code: OP.STORE_G, mnemonic: 'STORE_G', operand: 'u16', bytes: 3, inputs: 1, outputs: 0, summary: 'Снять значение со стека и записать в глобальный слот u16' },
  { code: OP.NEW_ARR, mnemonic: 'NEW_ARR', operand: 'u8', bytes: 2, inputs: 'n', outputs: 1, summary: 'Создать массив из N верхних элементов стека' },
  { code: OP.GET_IDX, mnemonic: 'GET_IDX', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Снять idx и arr, положить arr[idx]' },
  { code: OP.SET_IDX, mnemonic: 'SET_IDX', operand: 'none', bytes: 1, inputs: 3, outputs: 0, summary: 'Снять val, idx, arr и записать arr[idx] = val' },
  { code: OP.ADD, mnemonic: 'ADD', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Сложение a + b' },
  { code: OP.SUB, mnemonic: 'SUB', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Вычитание a - b' },
  { code: OP.MUL, mnemonic: 'MUL', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Умножение a * b' },
  { code: OP.DIV, mnemonic: 'DIV', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Деление a / b' },
  { code: OP.MOD, mnemonic: 'MOD', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Остаток a % b' },
  { code: OP.NEG, mnemonic: 'NEG', operand: 'none', bytes: 1, inputs: 1, outputs: 1, summary: 'Унарный минус -a' },
  { code: OP.EQ, mnemonic: 'EQ', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Равенство a == b' },
  { code: OP.NEQ, mnemonic: 'NEQ', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Неравенство a ~= b' },
  { code: OP.LT, mnemonic: 'LT', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Меньше a < b' },
  { code: OP.LE, mnemonic: 'LE', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Меньше или равно a <= b' },
  { code: OP.GT, mnemonic: 'GT', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Больше a > b' },
  { code: OP.GE, mnemonic: 'GE', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Больше или равно a >= b' },
  { code: OP.NOT, mnemonic: 'NOT', operand: 'none', bytes: 1, inputs: 1, outputs: 1, summary: 'Логическое отрицание not a' },
  { code: OP.CONCAT, mnemonic: 'CONCAT', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Конкатенация строк a .. b' },
  { code: OP.BAND, mnemonic: 'BAND', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Побитовое И a & b' },
  { code: OP.BOR, mnemonic: 'BOR', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Побитовое ИЛИ a | b' },
  { code: OP.BXOR, mnemonic: 'BXOR', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Побитовое XOR a ^ b' },
  { code: OP.BNOT, mnemonic: 'BNOT', operand: 'none', bytes: 1, inputs: 1, outputs: 1, summary: 'Побитовое НЕ ~a' },
  { code: OP.SHL, mnemonic: 'SHL', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Сдвиг влево a << b' },
  { code: OP.SHR, mnemonic: 'SHR', operand: 'none', bytes: 1, inputs: 2, outputs: 1, summary: 'Логический сдвиг вправо a >> b с заполнением нулями' },
  { code: OP.JMP, mnemonic: 'JMP', operand: 'rel16', bytes: 3, inputs: 0, outputs: 0, summary: 'Безусловный относительный переход (next_pc + i16)' },
  { code: OP.JZ, mnemonic: 'JZ', operand: 'rel16', bytes: 3, inputs: 1, outputs: 0, summary: 'Переход, если вершина стека false/nil/0' },
  { code: OP.JNZ, mnemonic: 'JNZ', operand: 'rel16', bytes: 3, inputs: 1, outputs: 0, summary: 'Переход, если вершина стека истинна' },
  { code: OP.CALL, mnemonic: 'CALL', operand: 'call', bytes: 4, inputs: 'argc', outputs: 1, summary: 'Вызов функции KraxVM по индексу u16 с argc аргументами' },
  { code: OP.RET, mnemonic: 'RET', operand: 'none', bytes: 1, inputs: 0, outputs: 0, summary: 'Вернуть верхнее значение или nil, если стек пуст' },
  { code: OP.SYS, mnemonic: 'SYS', operand: 'sys', bytes: 4, inputs: 'argc', outputs: 1, summary: 'Системный вызов железа/SDK (u16 sysId, u8 argc)' },
]

export const OPCODE_TABLE: ReadonlyArray<OpcodeDef> = opcodeDefinitions.map(def => {
  const { code, inputs, outputs } = def
  const effect = typeof inputs === 'number' ? outputs - inputs : 0
  const stackEffect = code === OP.RET ? '0 / -1' : typeof inputs === 'string'
    ? '-' + inputs + '+' + outputs : (effect > 0 ? '+' : '') + effect
  return { ...def, stackEffect }
})

export const OPCODE_BY_CODE = new Map<number, OpcodeDef>(OPCODE_TABLE.map((o) => [o.code, o]))
export const OPCODE_BY_NAME = new Map<string, OpcodeDef>(OPCODE_TABLE.map((o) => [o.mnemonic, o]))

export interface SyscallDef {
  id: number
  name: string
  aliases?: string[]
  namespace: string
  minArgs: number
  maxArgs: number
  permBit: number
  addonPerm: AddonPermission
  signature: string
  returns: string
  description: string
}

export const SYSCALL_TABLE: ReadonlyArray<SyscallDef> = [
  // GFX (0x0001..0x000D)
  { id: 0x0001, name: 'gfx.clear', namespace: 'gfx', minArgs: 0, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.clear(color?)', returns: 'nil', description: 'Очищает экран заданным RGB565/24-bit цветом (по умолчанию #050505)' },
  { id: 0x0002, name: 'gfx.fill_rect', namespace: 'gfx', minArgs: 5, maxArgs: 5, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.fill_rect(x, y, w, h, color)', returns: 'nil', description: 'Залитый прямоугольник' },
  { id: 0x0003, name: 'gfx.draw_rect', aliases: ['gfx.rect'], namespace: 'gfx', minArgs: 5, maxArgs: 5, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.draw_rect(x, y, w, h, color)', returns: 'nil', description: 'Контур прямоугольника' },
  { id: 0x0004, name: 'gfx.fill_round', aliases: ['gfx.fill_round_rect'], namespace: 'gfx', minArgs: 6, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.fill_round(x, y, w, h, r, color)', returns: 'nil', description: 'Залитый прямоугольник со скруглёнными углами' },
  { id: 0x0005, name: 'gfx.draw_round', aliases: ['gfx.round_rect'], namespace: 'gfx', minArgs: 6, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.draw_round(x, y, w, h, r, color)', returns: 'nil', description: 'Контур скруглённого прямоугольника' },
  { id: 0x0006, name: 'gfx.fill_circle', namespace: 'gfx', minArgs: 4, maxArgs: 4, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.fill_circle(cx, cy, r, color)', returns: 'nil', description: 'Залитый круг' },
  { id: 0x0007, name: 'gfx.draw_circle', aliases: ['gfx.circle'], namespace: 'gfx', minArgs: 4, maxArgs: 4, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.draw_circle(cx, cy, r, color)', returns: 'nil', description: 'Контур окружности' },
  { id: 0x0008, name: 'gfx.line', namespace: 'gfx', minArgs: 5, maxArgs: 5, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.line(x1, y1, x2, y2, color)', returns: 'nil', description: 'Отрезок между двумя точками' },
  { id: 0x0009, name: 'gfx.pixel', namespace: 'gfx', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.pixel(x, y, color)', returns: 'nil', description: 'Пиксель на экране 240×135' },
  { id: 0x000a, name: 'gfx.text', namespace: 'gfx', minArgs: 3, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.text(str, x, y, size?, color?, align?)', returns: 'nil', description: 'Вывод текста (роль 0..5 или "micro"|"sm"|"md"|"mono"|"lg"|"xl", цвет, "left"|"center"|"right")' },
  { id: 0x000b, name: 'gfx.bar', namespace: 'gfx', minArgs: 6, maxArgs: 7, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.bar(x, y, w, h, pct, color, bg?)', returns: 'nil', description: 'Полоса прогресса 0..100%' },
  { id: 0x000c, name: 'gfx.qr', namespace: 'gfx', minArgs: 4, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.qr(payload, x, y, size, dark?, light?)', returns: 'bool', description: 'Создаёт QR-код до версии 4. В кадре помещаются два разных кода. Возвращает false для пустой или слишком длинной строки. Лимит 78 байт UTF-8 или 95 знаков в режиме QR Alphanumeric' },
  { id: 0x000d, name: 'gfx.rgb565', namespace: 'gfx', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.rgb565(r, g, b)', returns: 'int', description: 'Упаковать RGB888 в 16-битный цвет RGB565' },

  // UI (0x0010..0x0017)
  { id: 0x0010, name: 'ui.toast', namespace: 'ui', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.toast(msg, tone?)', returns: 'nil', description: 'Всплывающее уведомление ("info"|"ok"|"warn"|"err")' },
  { id: 0x0011, name: 'ui.invalidate', namespace: 'ui', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.invalidate()', returns: 'nil', description: 'Запросить перерисовку экрана (on_draw)' },
  { id: 0x0012, name: 'ui.hero', namespace: 'ui', minArgs: 1, maxArgs: 4, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.hero(title, subtitle?, prog?)', returns: 'nil', description: 'Крупный центральный заголовок, подзаголовок и полоса прогресса (или { title=..., subtitle=... })' },
  { id: 0x0013, name: 'ui.card', namespace: 'ui', minArgs: 1, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.card(title, body?, x?, y?, w?, h?)', returns: 'nil', description: 'Карточка с заголовком и текстом' },
  { id: 0x0014, name: 'ui.footer', namespace: 'ui', minArgs: 1, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.footer(hint_or_pairs...)', returns: 'nil', description: 'Нижняя строка подсказок клавиш (строка или пары "Клавиша", "Действие")' },
  { id: 0x0015, name: 'ui.theme', namespace: 'ui', minArgs: 0, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.theme(token?)', returns: 'int', description: 'Индекс активной темы (0..11) или RGB565-цвет токена ("bg"|"surface"|"accent"|"text"|...)' },
  { id: 0x0016, name: 'ui.width', namespace: 'ui', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.width()', returns: 'int', description: 'Ширина экрана в пикселях (240)' },
  { id: 0x0017, name: 'ui.height', namespace: 'ui', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.height()', returns: 'int', description: 'Высота рабочей области (106 пикселей в стандартном профиле, весь экран 135)' },

  // Input (0x001A..0x001D)
  { id: 0x001a, name: 'input.kind', namespace: 'input', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'input.kind()', returns: 'str', description: 'Текущее действие ("up"|"down"|"left"|"right"|"select"|"back"|"action"|"shortcut"|"delete"|"char"|"none")' },
  { id: 0x001b, name: 'input.ch', namespace: 'input', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'input.ch()', returns: 'str', description: 'Символ нажатой клавиши' },
  { id: 0x001c, name: 'input.repeat', namespace: 'input', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'input.repeat()', returns: 'bool', description: 'true, если клавиша удерживается (автоповтор)' },
  { id: 0x001d, name: 'input.g0', aliases: ['input.g0_pressed'], namespace: 'input', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'input.g0()', returns: 'bool', description: 'Состояние боковой кнопки G0' },

  // LED WS2812 (0x0020..0x0022)
  { id: 0x0020, name: 'led.set', namespace: 'led', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.led, addonPerm: 'hw.led', signature: 'led.set(r, g, b)', returns: 'nil', description: 'Установить цвет WS2812 (GPIO21), 0..255' },
  { id: 0x0021, name: 'led.hsv', namespace: 'led', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.led, addonPerm: 'hw.led', signature: 'led.hsv(h, s, v)', returns: 'nil', description: 'Цвет в HSV. h в градусах, s и v в процентах. Для дробных значений до единицы шкала 0…1, для значений выше 100 шкала 0…255' },
  { id: 0x0022, name: 'led.off', namespace: 'led', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.led, addonPerm: 'hw.led', signature: 'led.off()', returns: 'nil', description: 'Выключить светодиод WS2812' },

  // Audio & Mic ES8311 (0x0024..0x0028)
  { id: 0x0024, name: 'audio.tone', namespace: 'audio', minArgs: 1, maxArgs: 3, permBit: KBC_PERM_BITS.audio, addonPerm: 'hw.audio', signature: 'audio.tone(hz, ms?, volume?)', returns: 'bool', description: 'Добавить сигнал длительностью 10…500 мс в очередь из четырёх сигналов. Возвращает false при заполнении очереди или ошибке динамика' },
  { id: 0x0025, name: 'audio.stop', namespace: 'audio', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.audio, addonPerm: 'hw.audio', signature: 'audio.stop()', returns: 'nil', description: 'Остановить воспроизведение звука' },
  { id: 0x0026, name: 'mic.start', namespace: 'mic', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.mic, addonPerm: 'hw.mic', signature: 'mic.start()', returns: 'nil', description: 'Запустить захват микрофона ES8311' },
  { id: 0x0027, name: 'mic.level', aliases: ['mic.level_db'], namespace: 'mic', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.mic, addonPerm: 'hw.mic', signature: 'mic.level()', returns: 'float', description: 'Текущий уровень сигнала микрофона (RMS / dB)' },
  { id: 0x0028, name: 'mic.stop', namespace: 'mic', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.mic, addonPerm: 'hw.mic', signature: 'mic.stop()', returns: 'nil', description: 'Остановить захват микрофона' },

  // IR TX (0x002A..0x002C)
  { id: 0x002a, name: 'ir.nec', aliases: ['ir.send_nec'], namespace: 'ir', minArgs: 2, maxArgs: 3, permBit: KBC_PERM_BITS.ir, addonPerm: 'hw.ir', signature: 'ir.nec(addr, cmd, repeat?)', returns: 'nil', description: 'Отправить ИК-команду NEC через GPIO44' },
  { id: 0x002b, name: 'ir.samsung', aliases: ['ir.send_samsung'], namespace: 'ir', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.ir, addonPerm: 'hw.ir', signature: 'ir.samsung(addr, cmd)', returns: 'nil', description: 'Отправить ИК-команду Samsung' },
  { id: 0x002c, name: 'ir.sony', aliases: ['ir.send_sony'], namespace: 'ir', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.ir, addonPerm: 'hw.ir', signature: 'ir.sony(data, bits?)', returns: 'nil', description: 'Отправить ИК-команду Sony SIRC (12 или 15 бит; data = (addr << 7) | cmd)' },

  // IMU BMI270 (0x0030..0x0038)
  { id: 0x0030, name: 'imu.ok', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.ok()', returns: 'bool', description: 'Проверка инициализации BMI270 (0x69)' },
  { id: 0x0031, name: 'imu.ax', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.ax()', returns: 'float', description: 'Ускорение по оси X (g)' },
  { id: 0x0032, name: 'imu.ay', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.ay()', returns: 'float', description: 'Ускорение по оси Y (g)' },
  { id: 0x0033, name: 'imu.az', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.az()', returns: 'float', description: 'Ускорение по оси Z (g)' },
  { id: 0x0034, name: 'imu.pitch', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.pitch()', returns: 'float', description: 'Угол тангажа pitch в градусах' },
  { id: 0x0035, name: 'imu.roll', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.roll()', returns: 'float', description: 'Угол крена roll в градусах' },
  { id: 0x0036, name: 'imu.gx', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.gx()', returns: 'float', description: 'Угловая скорость X (°/с)' },
  { id: 0x0037, name: 'imu.gy', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.gy()', returns: 'float', description: 'Угловая скорость Y (°/с)' },
  { id: 0x0038, name: 'imu.gz', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.gz()', returns: 'float', description: 'Угловая скорость Z (°/с)' },

  // Power (0x003A..0x003D)
  { id: 0x003a, name: 'power.pct', aliases: ['power.battery_pct'], namespace: 'power', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.power, addonPerm: 'hw.power', signature: 'power.pct()', returns: 'int', description: 'Уровень заряда батареи (0..100%)' },
  { id: 0x003b, name: 'power.mv', aliases: ['power.voltage_mv'], namespace: 'power', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.power, addonPerm: 'hw.power', signature: 'power.mv()', returns: 'int', description: 'Напряжение батареи в милливольтах' },
  { id: 0x003c, name: 'power.charging', namespace: 'power', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.power, addonPerm: 'hw.power', signature: 'power.charging()', returns: 'bool', description: 'Идёт ли зарядка по USB-C' },
  { id: 0x003d, name: 'power.keep_awake', namespace: 'power', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.power, addonPerm: 'hw.power', signature: 'power.keep_awake(enable)', returns: 'bool', description: 'Включает или снимает запрет автосна. Возвращает новое состояние запрета' },

  // Sys & Store (0x0040..0x0045)
  { id: 0x0040, name: 'sys.millis', aliases: ['sys.uptime'], namespace: 'sys', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'sys.millis()', returns: 'int', description: 'Время с момента запуска платы (мс)' },
  { id: 0x0041, name: 'sys.heap_free', namespace: 'sys', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'sys.heap_free()', returns: 'int', description: 'Свободная оперативная память SRAM в байтах' },
  { id: 0x0042, name: 'sys.fw', aliases: ['sys.fw_version'], namespace: 'sys', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'sys.fw()', returns: 'str', description: 'Строка версии прошивки KraxFW' },
  { id: 0x0043, name: 'sys.exit', namespace: 'sys', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'sys.exit()', returns: 'nil', description: 'Завершить аддон и вернуться в лаунчер' },
  { id: 0x0044, name: 'store.get', namespace: 'store', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.storage, addonPerm: 'storage', signature: 'store.get(key, default?)', returns: 'any', description: 'Прочитать значение ключа аддона в LittleFS' },
  { id: 0x0045, name: 'store.set', namespace: 'store', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.storage, addonPerm: 'storage', signature: 'store.set(key, val)', returns: 'bool', description: 'Сохранить значение ключа аддона в LittleFS' },

  // Math & Str (0x0048..0x0053)
  { id: 0x0048, name: 'math.sin', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.sin(rad)', returns: 'float', description: 'Синус угла в радианах' },
  { id: 0x0049, name: 'math.cos', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.cos(rad)', returns: 'float', description: 'Косинус угла в радианах' },
  { id: 0x004a, name: 'math.sqrt', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.sqrt(x)', returns: 'float', description: 'Квадратный корень' },
  { id: 0x004b, name: 'math.abs', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.abs(x)', returns: 'num', description: 'Модуль числа' },
  { id: 0x004c, name: 'math.min', namespace: 'math', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.min(a, b)', returns: 'num', description: 'Минимум из двух чисел' },
  { id: 0x004d, name: 'math.max', namespace: 'math', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.max(a, b)', returns: 'num', description: 'Максимум из двух чисел' },
  { id: 0x004e, name: 'math.rand', aliases: ['math.random'], namespace: 'math', minArgs: 0, maxArgs: 2, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.rand(min?, max?)', returns: 'int|float', description: 'Аппаратный ГСЧ ESP32-S3' },
  { id: 0x004f, name: 'math.floor', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.floor(x)', returns: 'int', description: 'Округление вниз' },
  { id: 0x0050, name: 'str.len', aliases: ['string.len'], namespace: 'str', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'str.len(s_or_arr)', returns: 'int', description: 'Длина строки в байтах UTF-8 или число элементов массива' },
  { id: 0x0051, name: 'str.sub', aliases: ['string.sub'], namespace: 'str', minArgs: 2, maxArgs: 3, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'str.sub(s, start, len?)', returns: 'str', description: 'Подстрока (0-based по символам UTF-8, длина len?)' },
  { id: 0x0052, name: 'str.num', aliases: ['tonumber'], namespace: 'str', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'str.num(val)', returns: 'num', description: 'Преобразовать строку в число' },
  { id: 0x0053, name: 'str.str', aliases: ['tostring'], namespace: 'str', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'str.str(val)', returns: 'str', description: 'Преобразовать значение в строку' },

  // Grove GPIO & I2C (0x0058..0x005E)
  { id: 0x0058, name: 'gpio.mode', namespace: 'gpio', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'gpio.mode(pin, mode)', returns: 'nil', description: 'Режим пина Grove G1/G2 (0=IN, 1=OUT, 2=INPUT_PULLUP)' },
  { id: 0x0059, name: 'gpio.read', namespace: 'gpio', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'gpio.read(pin)', returns: 'int', description: 'Цифровое чтение пина (0/1)' },
  { id: 0x005a, name: 'gpio.write', namespace: 'gpio', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'gpio.write(pin, val)', returns: 'nil', description: 'Цифровая запись пина (0/1)' },
  { id: 0x005b, name: 'gpio.adc', namespace: 'gpio', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'gpio.adc(pin)', returns: 'int', description: 'АЦП пина Grove в мВ (0..3300)' },
  { id: 0x005c, name: 'i2c.probe', namespace: 'i2c', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'i2c.probe(addr)', returns: 'bool', description: 'Проверка отклика I2C-устройства по 7-битному адресу' },
  { id: 0x005d, name: 'i2c.read', namespace: 'i2c', minArgs: 2, maxArgs: 3, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'i2c.read(addr, reg, len?)', returns: 'int|arr', description: 'Чтение регистра по I2C' },
  { id: 0x005e, name: 'i2c.write', namespace: 'i2c', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'i2c.write(addr, reg, val)', returns: 'bool', description: 'Запись байта в регистр по I2C' },

  // Radio & HID (0x0060..0x006D)
  { id: 0x0060, name: 'wifi.connected', namespace: 'wifi', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.connected()', returns: 'bool', description: 'Подключена ли плата к Wi-Fi STA' },
  { id: 0x0061, name: 'wifi.rssi', namespace: 'wifi', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.rssi()', returns: 'int', description: 'RSSI активного Wi-Fi подключения (dBm)' },
  { id: 0x0062, name: 'wifi.ip', namespace: 'wifi', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.ip()', returns: 'str', description: 'Текущий IPv4 адрес' },
  { id: 0x0063, name: 'wifi.scan', namespace: 'wifi', minArgs: 0, maxArgs: 1, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.scan(async?)', returns: 'int', description: 'Синхронное (или async=true) сканирование Wi-Fi, возвращает число сетей (-1 в процессе)' },
  { id: 0x0064, name: 'wifi.ssid', namespace: 'wifi', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.ssid(index)', returns: 'str', description: 'SSID найденной сети по индексу' },
  { id: 0x0065, name: 'wifi.ap_rssi', namespace: 'wifi', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.ap_rssi(index)', returns: 'int', description: 'RSSI найденной сети по индексу' },
  { id: 0x0068, name: 'ble.adv', namespace: 'ble', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.ble, addonPerm: 'radio.ble', signature: 'ble.adv(name, payload?)', returns: 'nil', description: 'Запустить BLE advertising-маячок' },
  { id: 0x0069, name: 'ble.stop', namespace: 'ble', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ble, addonPerm: 'radio.ble', signature: 'ble.stop()', returns: 'nil', description: 'Остановить BLE рекламу' },
  { id: 0x006a, name: 'hid.ready', aliases: ['hid.connected'], namespace: 'hid', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.hid, addonPerm: 'hid', signature: 'hid.ready()', returns: 'bool', description: 'Готов ли USB/BLE HID интерфейс' },
  { id: 0x006b, name: 'hid.type', namespace: 'hid', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.hid, addonPerm: 'hid', signature: 'hid.type(text)', returns: 'nil', description: 'Напечатать строку как USB/BLE клавиатура' },
  { id: 0x006c, name: 'hid.key', aliases: ['hid.press'], namespace: 'hid', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.hid, addonPerm: 'hid', signature: 'hid.key(keycode, mods?)', returns: 'nil', description: 'Нажать клавишу HID (опционально с модификаторами)' },
  { id: 0x006d, name: 'hid.mouse', namespace: 'hid', minArgs: 2, maxArgs: 4, permBit: KBC_PERM_BITS.hid, addonPerm: 'hid', signature: 'hid.mouse(dx, dy, wheel?, buttons?)', returns: 'nil', description: 'Переместить мышь / нажать кнопки' },
]

export const SYSCALL_BY_ID = new Map<number, SyscallDef>(SYSCALL_TABLE.map((s) => [s.id, s]))
export const SYSCALL_BY_NAME = new Map<string, SyscallDef>()
for (const s of SYSCALL_TABLE) {
  SYSCALL_BY_NAME.set(s.name, s)
  SYSCALL_BY_NAME.set(`krax.${s.name}`, s)
  if (s.aliases) {
    for (const a of s.aliases) {
      SYSCALL_BY_NAME.set(a, s)
      if (a.includes('.')) SYSCALL_BY_NAME.set(`krax.${a}`, s)
    }
  }
}

export const KNOWN_NAMESPACES = new Set([
  'gfx', 'ui', 'input', 'led', 'audio', 'mic', 'ir', 'imu',
  'power', 'sys', 'store', 'math', 'str', 'string', 'gpio', 'i2c',
  'wifi', 'ble', 'hid',
])

export const BANNED_GLOBALS = new Set([
  'os', 'io', 'debug', '_G', 'getfenv', 'setfenv',
  'loadfile', 'loadstring', 'load', 'dofile', 'package', 'require',
])

export const LIFECYCLE_HOOKS = ['on_mount', 'on_tick', 'on_action', 'on_draw', 'on_unmount'] as const
export type LifecycleHook = (typeof LIFECYCLE_HOOKS)[number]

// Standard IEEE 802.3 CRC32 (matches ESP32 rom/crc / zlib / WebSerial sync)
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    tbl[i] = c >>> 0
  }
  return tbl
})()

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

export function crc32Hex(bytes: Uint8Array): string {
  return crc32(bytes).toString(16).padStart(8, '0')
}
