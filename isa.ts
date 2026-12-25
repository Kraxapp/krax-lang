// KraxVM Bytecode ISA v1 â€” shared between browser compiler/disassembler, Worker validator, and KraxFW C++ VM.

import type { AddonPermission } from './types.ts'

export const KBC_MAGIC = 'KBC1'
export const KBC_VERSION = 1
export const KBC_HEADER_BYTES = 32
export const KBC_FUNC_DESC_BYTES = 8
export const MAX_KBC_BYTES = 32768
export const MAX_KBC_GLOBALS = 128
export const MAX_KBC_FUNCS = 64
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
  { bit: KBC_PERM_BITS.ui, kbcName: 'ui', addonPerm: 'ui', label: 'UI Ð¸ ÑÐºÑ€Ð°Ð½' },
  { bit: KBC_PERM_BITS.storage, kbcName: 'storage', addonPerm: 'storage', label: 'Ð¥Ñ€Ð°Ð½Ð¸Ð»Ð¸Ñ‰Ðµ LittleFS' },
  { bit: KBC_PERM_BITS.led, kbcName: 'led', addonPerm: 'hw.led', label: 'RGB LED WS2812' },
  { bit: KBC_PERM_BITS.audio, kbcName: 'audio', addonPerm: 'hw.audio', label: 'Ð”Ð¸Ð½Ð°Ð¼Ð¸Ðº ES8311' },
  { bit: KBC_PERM_BITS.mic, kbcName: 'mic', addonPerm: 'hw.mic', label: 'ÐœÐ¸ÐºÑ€Ð¾Ñ„Ð¾Ð½ ES8311' },
  { bit: KBC_PERM_BITS.ir, kbcName: 'ir', addonPerm: 'hw.ir', label: 'Ð˜Ðš-Ð¿ÐµÑ€ÐµÐ´Ð°Ñ‚Ñ‡Ð¸Ðº' },
  { bit: KBC_PERM_BITS.imu, kbcName: 'imu', addonPerm: 'hw.imu', label: 'IMU BMI270' },
  { bit: KBC_PERM_BITS.power, kbcName: 'power', addonPerm: 'hw.power', label: 'ÐŸÐ¸Ñ‚Ð°Ð½Ð¸Ðµ Ð¸ ÐÐšÐ‘' },
  { bit: KBC_PERM_BITS.bus, kbcName: 'bus', addonPerm: 'hw.bus', label: 'Grove GPIO Ð¸ I2C' },
  { bit: KBC_PERM_BITS.wifi, kbcName: 'wifi', addonPerm: 'radio.wifi', label: 'Wi-Fi ÑÐºÐ°Ð½ÐµÑ€ Ð¸ ÑÑ‚Ð°Ñ‚ÑƒÑ' },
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
  stackEffect: string
  summary: string
}

export const OPCODE_TABLE: ReadonlyArray<OpcodeDef> = [
  { code: OP.NOP, mnemonic: 'NOP', operand: 'none', bytes: 1, stackEffect: '0', summary: 'ÐŸÑƒÑÑ‚Ð°Ñ Ð¾Ð¿ÐµÑ€Ð°Ñ†Ð¸Ñ' },
  { code: OP.HALT, mnemonic: 'HALT', operand: 'none', bytes: 1, stackEffect: '0', summary: 'ÐÐµÐ¼ÐµÐ´Ð»ÐµÐ½Ð½Ñ‹Ð¹ Ð¾ÑÑ‚Ð°Ð½Ð¾Ð² VM' },
  { code: OP.POP, mnemonic: 'POP', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð¡Ð±Ñ€Ð¾ÑÐ¸Ñ‚ÑŒ Ð²ÐµÑ€Ñ…Ð½ÐµÐµ Ð·Ð½Ð°Ñ‡ÐµÐ½Ð¸Ðµ ÑÐ¾ ÑÑ‚ÐµÐºÐ°' },
  { code: OP.DUP, mnemonic: 'DUP', operand: 'none', bytes: 1, stackEffect: '+1', summary: 'Ð”ÑƒÐ±Ð»Ð¸Ñ€Ð¾Ð²Ð°Ñ‚ÑŒ Ð²ÐµÑ€ÑˆÐ¸Ð½Ñƒ ÑÑ‚ÐµÐºÐ°' },
  { code: OP.PUSH_NIL, mnemonic: 'PUSH_NIL', operand: 'none', bytes: 1, stackEffect: '+1', summary: 'ÐŸÐ¾Ð»Ð¾Ð¶Ð¸Ñ‚ÑŒ nil Ð½Ð° ÑÑ‚ÐµÐº' },
  { code: OP.PUSH_TRUE, mnemonic: 'PUSH_TRUE', operand: 'none', bytes: 1, stackEffect: '+1', summary: 'ÐŸÐ¾Ð»Ð¾Ð¶Ð¸Ñ‚ÑŒ true Ð½Ð° ÑÑ‚ÐµÐº' },
  { code: OP.PUSH_FALSE, mnemonic: 'PUSH_FALSE', operand: 'none', bytes: 1, stackEffect: '+1', summary: 'ÐŸÐ¾Ð»Ð¾Ð¶Ð¸Ñ‚ÑŒ false Ð½Ð° ÑÑ‚ÐµÐº' },
  { code: OP.PUSH_I8, mnemonic: 'PUSH_I8', operand: 'i8', bytes: 2, stackEffect: '+1', summary: 'ÐŸÐ¾Ð»Ð¾Ð¶Ð¸Ñ‚ÑŒ 8-Ð±Ð¸Ñ‚Ð½Ð¾Ðµ Ð·Ð½Ð°ÐºÐ¾Ð²Ð¾Ðµ Ñ†ÐµÐ»Ð¾Ðµ (-128..127)' },
  { code: OP.PUSH_I32, mnemonic: 'PUSH_I32', operand: 'i32', bytes: 5, stackEffect: '+1', summary: 'ÐŸÐ¾Ð»Ð¾Ð¶Ð¸Ñ‚ÑŒ 32-Ð±Ð¸Ñ‚Ð½Ð¾Ðµ Ð·Ð½Ð°ÐºÐ¾Ð²Ð¾Ðµ Ñ†ÐµÐ»Ð¾Ðµ (little-endian)' },
  { code: OP.PUSH_F32, mnemonic: 'PUSH_F32', operand: 'f32', bytes: 5, stackEffect: '+1', summary: 'ÐŸÐ¾Ð»Ð¾Ð¶Ð¸Ñ‚ÑŒ IEEE 754 float32 (little-endian)' },
  { code: OP.PUSH_STR, mnemonic: 'PUSH_STR', operand: 'u16', bytes: 3, stackEffect: '+1', summary: 'ÐŸÐ¾Ð»Ð¾Ð¶Ð¸Ñ‚ÑŒ ÑÑ‚Ñ€Ð¾ÐºÑƒ Ð¸Ð· Ð¿ÑƒÐ»Ð° Ð¿Ð¾ Ð¸Ð½Ð´ÐµÐºÑÑƒ u16' },
  { code: OP.LOAD_L, mnemonic: 'LOAD_L', operand: 'u8', bytes: 2, stackEffect: '+1', summary: 'ÐŸÑ€Ð¾Ñ‡Ð¸Ñ‚Ð°Ñ‚ÑŒ Ð»Ð¾ÐºÐ°Ð»ÑŒÐ½ÑƒÑŽ Ð¿ÐµÑ€ÐµÐ¼ÐµÐ½Ð½ÑƒÑŽ (ÑÐ»Ð¾Ñ‚ u8)' },
  { code: OP.STORE_L, mnemonic: 'STORE_L', operand: 'u8', bytes: 2, stackEffect: '-1', summary: 'Ð¡Ð½ÑÑ‚ÑŒ Ð·Ð½Ð°Ñ‡ÐµÐ½Ð¸Ðµ ÑÐ¾ ÑÑ‚ÐµÐºÐ° Ð¸ Ð·Ð°Ð¿Ð¸ÑÐ°Ñ‚ÑŒ Ð² Ð»Ð¾ÐºÐ°Ð»ÑŒÐ½Ñ‹Ð¹ ÑÐ»Ð¾Ñ‚ u8' },
  { code: OP.LOAD_G, mnemonic: 'LOAD_G', operand: 'u16', bytes: 3, stackEffect: '+1', summary: 'ÐŸÑ€Ð¾Ñ‡Ð¸Ñ‚Ð°Ñ‚ÑŒ Ð³Ð»Ð¾Ð±Ð°Ð»ÑŒÐ½ÑƒÑŽ Ð¿ÐµÑ€ÐµÐ¼ÐµÐ½Ð½ÑƒÑŽ (ÑÐ»Ð¾Ñ‚ u16)' },
  { code: OP.STORE_G, mnemonic: 'STORE_G', operand: 'u16', bytes: 3, stackEffect: '-1', summary: 'Ð¡Ð½ÑÑ‚ÑŒ Ð·Ð½Ð°Ñ‡ÐµÐ½Ð¸Ðµ ÑÐ¾ ÑÑ‚ÐµÐºÐ° Ð¸ Ð·Ð°Ð¿Ð¸ÑÐ°Ñ‚ÑŒ Ð² Ð³Ð»Ð¾Ð±Ð°Ð»ÑŒÐ½Ñ‹Ð¹ ÑÐ»Ð¾Ñ‚ u16' },
  { code: OP.NEW_ARR, mnemonic: 'NEW_ARR', operand: 'u8', bytes: 2, stackEffect: '-n+1', summary: 'Ð¡Ð¾Ð·Ð´Ð°Ñ‚ÑŒ Ð¼Ð°ÑÑÐ¸Ð² Ð¸Ð· N Ð²ÐµÑ€Ñ…Ð½Ð¸Ñ… ÑÐ»ÐµÐ¼ÐµÐ½Ñ‚Ð¾Ð² ÑÑ‚ÐµÐºÐ°' },
  { code: OP.GET_IDX, mnemonic: 'GET_IDX', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð¡Ð½ÑÑ‚ÑŒ idx Ð¸ arr, Ð¿Ð¾Ð»Ð¾Ð¶Ð¸Ñ‚ÑŒ arr[idx]' },
  { code: OP.SET_IDX, mnemonic: 'SET_IDX', operand: 'none', bytes: 1, stackEffect: '-3', summary: 'Ð¡Ð½ÑÑ‚ÑŒ val, idx, arr Ð¸ Ð·Ð°Ð¿Ð¸ÑÐ°Ñ‚ÑŒ arr[idx] = val' },
  { code: OP.ADD, mnemonic: 'ADD', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð¡Ð»Ð¾Ð¶ÐµÐ½Ð¸Ðµ a + b' },
  { code: OP.SUB, mnemonic: 'SUB', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð’Ñ‹Ñ‡Ð¸Ñ‚Ð°Ð½Ð¸Ðµ a - b' },
  { code: OP.MUL, mnemonic: 'MUL', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð£Ð¼Ð½Ð¾Ð¶ÐµÐ½Ð¸Ðµ a * b' },
  { code: OP.DIV, mnemonic: 'DIV', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð”ÐµÐ»ÐµÐ½Ð¸Ðµ a / b' },
  { code: OP.MOD, mnemonic: 'MOD', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'ÐžÑÑ‚Ð°Ñ‚Ð¾Ðº a % b' },
  { code: OP.NEG, mnemonic: 'NEG', operand: 'none', bytes: 1, stackEffect: '0', summary: 'Ð£Ð½Ð°Ñ€Ð½Ñ‹Ð¹ Ð¼Ð¸Ð½ÑƒÑ -a' },
  { code: OP.EQ, mnemonic: 'EQ', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð Ð°Ð²ÐµÐ½ÑÑ‚Ð²Ð¾ a == b' },
  { code: OP.NEQ, mnemonic: 'NEQ', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'ÐÐµÑ€Ð°Ð²ÐµÐ½ÑÑ‚Ð²Ð¾ a ~= b' },
  { code: OP.LT, mnemonic: 'LT', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'ÐœÐµÐ½ÑŒÑˆÐµ a < b' },
  { code: OP.LE, mnemonic: 'LE', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'ÐœÐµÐ½ÑŒÑˆÐµ Ð¸Ð»Ð¸ Ñ€Ð°Ð²Ð½Ð¾ a <= b' },
  { code: OP.GT, mnemonic: 'GT', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð‘Ð¾Ð»ÑŒÑˆÐµ a > b' },
  { code: OP.GE, mnemonic: 'GE', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð‘Ð¾Ð»ÑŒÑˆÐµ Ð¸Ð»Ð¸ Ñ€Ð°Ð²Ð½Ð¾ a >= b' },
  { code: OP.NOT, mnemonic: 'NOT', operand: 'none', bytes: 1, stackEffect: '0', summary: 'Ð›Ð¾Ð³Ð¸Ñ‡ÐµÑÐºÐ¾Ðµ Ð¾Ñ‚Ñ€Ð¸Ñ†Ð°Ð½Ð¸Ðµ not a' },
  { code: OP.CONCAT, mnemonic: 'CONCAT', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'ÐšÐ¾Ð½ÐºÐ°Ñ‚ÐµÐ½Ð°Ñ†Ð¸Ñ ÑÑ‚Ñ€Ð¾Ðº a .. b' },
  { code: OP.BAND, mnemonic: 'BAND', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'ÐŸÐ¾Ð±Ð¸Ñ‚Ð¾Ð²Ð¾Ðµ Ð˜ a & b' },
  { code: OP.BOR, mnemonic: 'BOR', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'ÐŸÐ¾Ð±Ð¸Ñ‚Ð¾Ð²Ð¾Ðµ Ð˜Ð›Ð˜ a | b' },
  { code: OP.BXOR, mnemonic: 'BXOR', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'ÐŸÐ¾Ð±Ð¸Ñ‚Ð¾Ð²Ð¾Ðµ XOR a ^ b' },
  { code: OP.BNOT, mnemonic: 'BNOT', operand: 'none', bytes: 1, stackEffect: '0', summary: 'ÐŸÐ¾Ð±Ð¸Ñ‚Ð¾Ð²Ð¾Ðµ ÐÐ• ~a' },
  { code: OP.SHL, mnemonic: 'SHL', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð¡Ð´Ð²Ð¸Ð³ Ð²Ð»ÐµÐ²Ð¾ a << b' },
  { code: OP.SHR, mnemonic: 'SHR', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð¡Ð´Ð²Ð¸Ð³ Ð²Ð¿Ñ€Ð°Ð²Ð¾ a >> b' },
  { code: OP.JMP, mnemonic: 'JMP', operand: 'rel16', bytes: 3, stackEffect: '0', summary: 'Ð‘ÐµÐ·ÑƒÑÐ»Ð¾Ð²Ð½Ñ‹Ð¹ Ð¾Ñ‚Ð½Ð¾ÑÐ¸Ñ‚ÐµÐ»ÑŒÐ½Ñ‹Ð¹ Ð¿ÐµÑ€ÐµÑ…Ð¾Ð´ (next_pc + i16)' },
  { code: OP.JZ, mnemonic: 'JZ', operand: 'rel16', bytes: 3, stackEffect: '-1', summary: 'ÐŸÐµÑ€ÐµÑ…Ð¾Ð´, ÐµÑÐ»Ð¸ Ð²ÐµÑ€ÑˆÐ¸Ð½Ð° ÑÑ‚ÐµÐºÐ° false/nil/0' },
  { code: OP.JNZ, mnemonic: 'JNZ', operand: 'rel16', bytes: 3, stackEffect: '-1', summary: 'ÐŸÐµÑ€ÐµÑ…Ð¾Ð´, ÐµÑÐ»Ð¸ Ð²ÐµÑ€ÑˆÐ¸Ð½Ð° ÑÑ‚ÐµÐºÐ° Ð¸ÑÑ‚Ð¸Ð½Ð½Ð°' },
  { code: OP.CALL, mnemonic: 'CALL', operand: 'call', bytes: 4, stackEffect: '-argc+1', summary: 'Ð’Ñ‹Ð·Ð¾Ð² Ñ„ÑƒÐ½ÐºÑ†Ð¸Ð¸ KraxVM Ð¿Ð¾ Ð¸Ð½Ð´ÐµÐºÑÑƒ u16 Ñ argc Ð°Ñ€Ð³ÑƒÐ¼ÐµÐ½Ñ‚Ð°Ð¼Ð¸' },
  { code: OP.RET, mnemonic: 'RET', operand: 'none', bytes: 1, stackEffect: '-1', summary: 'Ð’Ð¾Ð·Ð²Ñ€Ð°Ñ‚ Ð·Ð½Ð°Ñ‡ÐµÐ½Ð¸Ñ Ð¸Ð· Ñ„ÑƒÐ½ÐºÑ†Ð¸Ð¸' },
  { code: OP.SYS, mnemonic: 'SYS', operand: 'sys', bytes: 4, stackEffect: '-argc+1', summary: 'Ð¡Ð¸ÑÑ‚ÐµÐ¼Ð½Ñ‹Ð¹ Ð²Ñ‹Ð·Ð¾Ð² Ð¶ÐµÐ»ÐµÐ·Ð°/SDK (u16 sysId, u8 argc)' },
]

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
  { id: 0x0001, name: 'gfx.clear', namespace: 'gfx', minArgs: 0, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.clear(color?)', returns: 'nil', description: 'ÐžÑ‡Ð¸Ñ‰Ð°ÐµÑ‚ ÑÐºÑ€Ð°Ð½ Ð·Ð°Ð´Ð°Ð½Ð½Ñ‹Ð¼ RGB565/24-bit Ñ†Ð²ÐµÑ‚Ð¾Ð¼ (Ð¿Ð¾ ÑƒÐ¼Ð¾Ð»Ñ‡Ð°Ð½Ð¸ÑŽ #050505)' },
  { id: 0x0002, name: 'gfx.fill_rect', namespace: 'gfx', minArgs: 5, maxArgs: 5, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.fill_rect(x, y, w, h, color)', returns: 'nil', description: 'Ð—Ð°Ð»Ð¸Ñ‚Ñ‹Ð¹ Ð¿Ñ€ÑÐ¼Ð¾ÑƒÐ³Ð¾Ð»ÑŒÐ½Ð¸Ðº' },
  { id: 0x0003, name: 'gfx.draw_rect', aliases: ['gfx.rect'], namespace: 'gfx', minArgs: 5, maxArgs: 5, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.draw_rect(x, y, w, h, color)', returns: 'nil', description: 'ÐšÐ¾Ð½Ñ‚ÑƒÑ€ Ð¿Ñ€ÑÐ¼Ð¾ÑƒÐ³Ð¾Ð»ÑŒÐ½Ð¸ÐºÐ°' },
  { id: 0x0004, name: 'gfx.fill_round', aliases: ['gfx.fill_round_rect'], namespace: 'gfx', minArgs: 6, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.fill_round(x, y, w, h, r, color)', returns: 'nil', description: 'Ð—Ð°Ð»Ð¸Ñ‚Ñ‹Ð¹ Ð¿Ñ€ÑÐ¼Ð¾ÑƒÐ³Ð¾Ð»ÑŒÐ½Ð¸Ðº ÑÐ¾ ÑÐºÑ€ÑƒÐ³Ð»Ñ‘Ð½Ð½Ñ‹Ð¼Ð¸ ÑƒÐ³Ð»Ð°Ð¼Ð¸' },
  { id: 0x0005, name: 'gfx.draw_round', aliases: ['gfx.round_rect'], namespace: 'gfx', minArgs: 6, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.draw_round(x, y, w, h, r, color)', returns: 'nil', description: 'ÐšÐ¾Ð½Ñ‚ÑƒÑ€ ÑÐºÑ€ÑƒÐ³Ð»Ñ‘Ð½Ð½Ð¾Ð³Ð¾ Ð¿Ñ€ÑÐ¼Ð¾ÑƒÐ³Ð¾Ð»ÑŒÐ½Ð¸ÐºÐ°' },
  { id: 0x0006, name: 'gfx.fill_circle', namespace: 'gfx', minArgs: 4, maxArgs: 4, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.fill_circle(cx, cy, r, color)', returns: 'nil', description: 'Ð—Ð°Ð»Ð¸Ñ‚Ñ‹Ð¹ ÐºÑ€ÑƒÐ³' },
  { id: 0x0007, name: 'gfx.draw_circle', aliases: ['gfx.circle'], namespace: 'gfx', minArgs: 4, maxArgs: 4, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.draw_circle(cx, cy, r, color)', returns: 'nil', description: 'ÐšÐ¾Ð½Ñ‚ÑƒÑ€ Ð¾ÐºÑ€ÑƒÐ¶Ð½Ð¾ÑÑ‚Ð¸' },
  { id: 0x0008, name: 'gfx.line', namespace: 'gfx', minArgs: 5, maxArgs: 5, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.line(x1, y1, x2, y2, color)', returns: 'nil', description: 'ÐžÑ‚Ñ€ÐµÐ·Ð¾Ðº Ð¼ÐµÐ¶Ð´Ñƒ Ð´Ð²ÑƒÐ¼Ñ Ñ‚Ð¾Ñ‡ÐºÐ°Ð¼Ð¸' },
  { id: 0x0009, name: 'gfx.pixel', namespace: 'gfx', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.pixel(x, y, color)', returns: 'nil', description: 'ÐŸÐ¸ÐºÑÐµÐ»ÑŒ Ð½Ð° ÑÐºÑ€Ð°Ð½Ðµ 240Ã—135' },
  { id: 0x000a, name: 'gfx.text', namespace: 'gfx', minArgs: 3, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.text(str, x, y, size?, color?, align?)', returns: 'nil', description: 'Ð’Ñ‹Ð²Ð¾Ð´ Ñ‚ÐµÐºÑÑ‚Ð° (Ñ€Ð¾Ð»ÑŒ 0..5 Ð¸Ð»Ð¸ "micro"|"sm"|"md"|"mono"|"lg"|"xl", Ñ†Ð²ÐµÑ‚, "left"|"center"|"right")' },
  { id: 0x000b, name: 'gfx.bar', namespace: 'gfx', minArgs: 6, maxArgs: 7, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.bar(x, y, w, h, pct, color, bg?)', returns: 'nil', description: 'ÐŸÐ¾Ð»Ð¾ÑÐ° Ð¿Ñ€Ð¾Ð³Ñ€ÐµÑÑÐ° 0..100%' },
  { id: 0x000c, name: 'gfx.qr', namespace: 'gfx', minArgs: 4, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.qr(payload, x, y, size, dark?, light?)', returns: 'nil', description: 'Ð ÐµÐ½Ð´ÐµÑ€Ð¸Ð½Ð³ QR-ÐºÐ¾Ð´Ð° Ð½Ð° ÑÐºÑ€Ð°Ð½Ðµ' },
  { id: 0x000d, name: 'gfx.rgb565', namespace: 'gfx', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'gfx.rgb565(r, g, b)', returns: 'int', description: 'Ð£Ð¿Ð°ÐºÐ¾Ð²Ð°Ñ‚ÑŒ RGB888 Ð² 16-Ð±Ð¸Ñ‚Ð½Ñ‹Ð¹ Ñ†Ð²ÐµÑ‚ RGB565' },

  // UI (0x0010..0x0017)
  { id: 0x0010, name: 'ui.toast', namespace: 'ui', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.toast(msg, tone?)', returns: 'nil', description: 'Ð’ÑÐ¿Ð»Ñ‹Ð²Ð°ÑŽÑ‰ÐµÐµ ÑƒÐ²ÐµÐ´Ð¾Ð¼Ð»ÐµÐ½Ð¸Ðµ ("info"|"ok"|"warn"|"err")' },
  { id: 0x0011, name: 'ui.invalidate', namespace: 'ui', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.invalidate()', returns: 'nil', description: 'Ð—Ð°Ð¿Ñ€Ð¾ÑÐ¸Ñ‚ÑŒ Ð¿ÐµÑ€ÐµÑ€Ð¸ÑÐ¾Ð²ÐºÑƒ ÑÐºÑ€Ð°Ð½Ð° (on_draw)' },
  { id: 0x0012, name: 'ui.hero', namespace: 'ui', minArgs: 1, maxArgs: 4, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.hero(title, subtitle?, prog?)', returns: 'nil', description: 'ÐšÑ€ÑƒÐ¿Ð½Ñ‹Ð¹ Ñ†ÐµÐ½Ñ‚Ñ€Ð°Ð»ÑŒÐ½Ñ‹Ð¹ Ð·Ð°Ð³Ð¾Ð»Ð¾Ð²Ð¾Ðº, Ð¿Ð¾Ð´Ð·Ð°Ð³Ð¾Ð»Ð¾Ð²Ð¾Ðº Ð¸ Ð¿Ð¾Ð»Ð¾ÑÐ° Ð¿Ñ€Ð¾Ð³Ñ€ÐµÑÑÐ° (Ð¸Ð»Ð¸ { title=..., subtitle=... })' },
  { id: 0x0013, name: 'ui.card', namespace: 'ui', minArgs: 1, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.card(title, body?, x?, y?, w?, h?)', returns: 'nil', description: 'ÐšÐ°Ñ€Ñ‚Ð¾Ñ‡ÐºÐ° Ñ Ð·Ð°Ð³Ð¾Ð»Ð¾Ð²ÐºÐ¾Ð¼ Ð¸ Ñ‚ÐµÐºÑÑ‚Ð¾Ð¼' },
  { id: 0x0014, name: 'ui.footer', namespace: 'ui', minArgs: 1, maxArgs: 6, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.footer(hint_or_pairs...)', returns: 'nil', description: 'ÐÐ¸Ð¶Ð½ÑÑ ÑÑ‚Ñ€Ð¾ÐºÐ° Ð¿Ð¾Ð´ÑÐºÐ°Ð·Ð¾Ðº ÐºÐ»Ð°Ð²Ð¸Ñˆ (ÑÑ‚Ñ€Ð¾ÐºÐ° Ð¸Ð»Ð¸ Ð¿Ð°Ñ€Ñ‹ "ÐšÐ»Ð°Ð²Ð¸ÑˆÐ°", "Ð”ÐµÐ¹ÑÑ‚Ð²Ð¸Ðµ")' },
  { id: 0x0015, name: 'ui.theme', namespace: 'ui', minArgs: 0, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.theme(token?)', returns: 'int', description: 'Ð˜Ð½Ð´ÐµÐºÑ Ð°ÐºÑ‚Ð¸Ð²Ð½Ð¾Ð¹ Ñ‚ÐµÐ¼Ñ‹ (0..11) Ð¸Ð»Ð¸ RGB565-Ñ†Ð²ÐµÑ‚ Ñ‚Ð¾ÐºÐµÐ½Ð° ("bg"|"surface"|"accent"|"text"|...)' },
  { id: 0x0016, name: 'ui.width', namespace: 'ui', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.width()', returns: 'int', description: 'Ð¨Ð¸Ñ€Ð¸Ð½Ð° ÑÐºÑ€Ð°Ð½Ð° Ð² Ð¿Ð¸ÐºÑÐµÐ»ÑÑ… (240)' },
  { id: 0x0017, name: 'ui.height', namespace: 'ui', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'ui.height()', returns: 'int', description: 'Ð’Ñ‹ÑÐ¾Ñ‚Ð° Ñ€Ð°Ð±Ð¾Ñ‡ÐµÐ¹ Ð¾Ð±Ð»Ð°ÑÑ‚Ð¸ (106 Ð¿Ð¸ÐºÑÐµÐ»ÐµÐ¹ Ð² ÑÑ‚Ð°Ð½Ð´Ð°Ñ€Ñ‚Ð½Ð¾Ð¼ Ð¿Ñ€Ð¾Ñ„Ð¸Ð»Ðµ, Ð²ÐµÑÑŒ ÑÐºÑ€Ð°Ð½ 135)' },

  // Input (0x001A..0x001D)
  { id: 0x001a, name: 'input.kind', namespace: 'input', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'input.kind()', returns: 'str', description: 'Ð¢ÐµÐºÑƒÑ‰ÐµÐµ Ð´ÐµÐ¹ÑÑ‚Ð²Ð¸Ðµ ("up"|"down"|"left"|"right"|"select"|"back"|"action"|"shortcut"|"delete"|"char"|"none")' },
  { id: 0x001b, name: 'input.ch', namespace: 'input', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'input.ch()', returns: 'str', description: 'Ð¡Ð¸Ð¼Ð²Ð¾Ð» Ð½Ð°Ð¶Ð°Ñ‚Ð¾Ð¹ ÐºÐ»Ð°Ð²Ð¸ÑˆÐ¸' },
  { id: 0x001c, name: 'input.repeat', namespace: 'input', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'input.repeat()', returns: 'bool', description: 'true, ÐµÑÐ»Ð¸ ÐºÐ»Ð°Ð²Ð¸ÑˆÐ° ÑƒÐ´ÐµÑ€Ð¶Ð¸Ð²Ð°ÐµÑ‚ÑÑ (Ð°Ð²Ñ‚Ð¾Ð¿Ð¾Ð²Ñ‚Ð¾Ñ€)' },
  { id: 0x001d, name: 'input.g0', aliases: ['input.g0_pressed'], namespace: 'input', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'input.g0()', returns: 'bool', description: 'Ð¡Ð¾ÑÑ‚Ð¾ÑÐ½Ð¸Ðµ Ð±Ð¾ÐºÐ¾Ð²Ð¾Ð¹ ÐºÐ½Ð¾Ð¿ÐºÐ¸ G0' },

  // LED WS2812 (0x0020..0x0022)
  { id: 0x0020, name: 'led.set', namespace: 'led', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.led, addonPerm: 'hw.led', signature: 'led.set(r, g, b)', returns: 'nil', description: 'Ð£ÑÑ‚Ð°Ð½Ð¾Ð²Ð¸Ñ‚ÑŒ Ñ†Ð²ÐµÑ‚ WS2812 (GPIO21), 0..255' },
  { id: 0x0021, name: 'led.hsv', namespace: 'led', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.led, addonPerm: 'hw.led', signature: 'led.hsv(h, s, v)', returns: 'nil', description: 'Ð¦Ð²ÐµÑ‚ Ð² HSV (h: 0..359, s/v: 0..255 Ð¸Ð»Ð¸ 0..1)' },
  { id: 0x0022, name: 'led.off', namespace: 'led', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.led, addonPerm: 'hw.led', signature: 'led.off()', returns: 'nil', description: 'Ð’Ñ‹ÐºÐ»ÑŽÑ‡Ð¸Ñ‚ÑŒ ÑÐ²ÐµÑ‚Ð¾Ð´Ð¸Ð¾Ð´ WS2812' },

  // Audio & Mic ES8311 (0x0024..0x0028)
  { id: 0x0024, name: 'audio.tone', namespace: 'audio', minArgs: 1, maxArgs: 3, permBit: KBC_PERM_BITS.audio, addonPerm: 'hw.audio', signature: 'audio.tone(hz, ms?, volume?)', returns: 'bool', description: 'Ð’Ð¾ÑÐ¿Ñ€Ð¾Ð¸Ð·Ð²ÐµÑÑ‚Ð¸ Ñ‚Ð¾Ð½ Ð·Ð°Ð´Ð°Ð½Ð½Ð¾Ð¹ Ñ‡Ð°ÑÑ‚Ð¾Ñ‚Ñ‹ Ð½Ð° Ð´Ð¸Ð½Ð°Ð¼Ð¸ÐºÐµ ES8311' },
  { id: 0x0025, name: 'audio.stop', namespace: 'audio', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.audio, addonPerm: 'hw.audio', signature: 'audio.stop()', returns: 'nil', description: 'ÐžÑÑ‚Ð°Ð½Ð¾Ð²Ð¸Ñ‚ÑŒ Ð²Ð¾ÑÐ¿Ñ€Ð¾Ð¸Ð·Ð²ÐµÐ´ÐµÐ½Ð¸Ðµ Ð·Ð²ÑƒÐºÐ°' },
  { id: 0x0026, name: 'mic.start', namespace: 'mic', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.mic, addonPerm: 'hw.mic', signature: 'mic.start()', returns: 'nil', description: 'Ð—Ð°Ð¿ÑƒÑÑ‚Ð¸Ñ‚ÑŒ Ð·Ð°Ñ…Ð²Ð°Ñ‚ Ð¼Ð¸ÐºÑ€Ð¾Ñ„Ð¾Ð½Ð° ES8311' },
  { id: 0x0027, name: 'mic.level', aliases: ['mic.level_db'], namespace: 'mic', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.mic, addonPerm: 'hw.mic', signature: 'mic.level()', returns: 'float', description: 'Ð¢ÐµÐºÑƒÑ‰Ð¸Ð¹ ÑƒÑ€Ð¾Ð²ÐµÐ½ÑŒ ÑÐ¸Ð³Ð½Ð°Ð»Ð° Ð¼Ð¸ÐºÑ€Ð¾Ñ„Ð¾Ð½Ð° (RMS / dB)' },
  { id: 0x0028, name: 'mic.stop', namespace: 'mic', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.mic, addonPerm: 'hw.mic', signature: 'mic.stop()', returns: 'nil', description: 'ÐžÑÑ‚Ð°Ð½Ð¾Ð²Ð¸Ñ‚ÑŒ Ð·Ð°Ñ…Ð²Ð°Ñ‚ Ð¼Ð¸ÐºÑ€Ð¾Ñ„Ð¾Ð½Ð°' },

  // IR TX (0x002A..0x002C)
  { id: 0x002a, name: 'ir.nec', aliases: ['ir.send_nec'], namespace: 'ir', minArgs: 2, maxArgs: 3, permBit: KBC_PERM_BITS.ir, addonPerm: 'hw.ir', signature: 'ir.nec(addr, cmd, repeat?)', returns: 'nil', description: 'ÐžÑ‚Ð¿Ñ€Ð°Ð²Ð¸Ñ‚ÑŒ Ð˜Ðš-ÐºÐ¾Ð¼Ð°Ð½Ð´Ñƒ NEC Ñ‡ÐµÑ€ÐµÐ· GPIO44' },
  { id: 0x002b, name: 'ir.samsung', aliases: ['ir.send_samsung'], namespace: 'ir', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.ir, addonPerm: 'hw.ir', signature: 'ir.samsung(addr, cmd)', returns: 'nil', description: 'ÐžÑ‚Ð¿Ñ€Ð°Ð²Ð¸Ñ‚ÑŒ Ð˜Ðš-ÐºÐ¾Ð¼Ð°Ð½Ð´Ñƒ Samsung' },
  { id: 0x002c, name: 'ir.sony', aliases: ['ir.send_sony'], namespace: 'ir', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.ir, addonPerm: 'hw.ir', signature: 'ir.sony(data, bits?)', returns: 'nil', description: 'ÐžÑ‚Ð¿Ñ€Ð°Ð²Ð¸Ñ‚ÑŒ Ð˜Ðš-ÐºÐ¾Ð¼Ð°Ð½Ð´Ñƒ Sony SIRC (12 Ð¸Ð»Ð¸ 15 Ð±Ð¸Ñ‚; data = (addr << 7) | cmd)' },

  // IMU BMI270 (0x0030..0x0038)
  { id: 0x0030, name: 'imu.ok', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.ok()', returns: 'bool', description: 'ÐŸÑ€Ð¾Ð²ÐµÑ€ÐºÐ° Ð¸Ð½Ð¸Ñ†Ð¸Ð°Ð»Ð¸Ð·Ð°Ñ†Ð¸Ð¸ BMI270 (0x69)' },
  { id: 0x0031, name: 'imu.ax', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.ax()', returns: 'float', description: 'Ð£ÑÐºÐ¾Ñ€ÐµÐ½Ð¸Ðµ Ð¿Ð¾ Ð¾ÑÐ¸ X (g)' },
  { id: 0x0032, name: 'imu.ay', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.ay()', returns: 'float', description: 'Ð£ÑÐºÐ¾Ñ€ÐµÐ½Ð¸Ðµ Ð¿Ð¾ Ð¾ÑÐ¸ Y (g)' },
  { id: 0x0033, name: 'imu.az', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.az()', returns: 'float', description: 'Ð£ÑÐºÐ¾Ñ€ÐµÐ½Ð¸Ðµ Ð¿Ð¾ Ð¾ÑÐ¸ Z (g)' },
  { id: 0x0034, name: 'imu.pitch', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.pitch()', returns: 'float', description: 'Ð£Ð³Ð¾Ð» Ñ‚Ð°Ð½Ð³Ð°Ð¶Ð° pitch Ð² Ð³Ñ€Ð°Ð´ÑƒÑÐ°Ñ…' },
  { id: 0x0035, name: 'imu.roll', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.roll()', returns: 'float', description: 'Ð£Ð³Ð¾Ð» ÐºÑ€ÐµÐ½Ð° roll Ð² Ð³Ñ€Ð°Ð´ÑƒÑÐ°Ñ…' },
  { id: 0x0036, name: 'imu.gx', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.gx()', returns: 'float', description: 'Ð£Ð³Ð»Ð¾Ð²Ð°Ñ ÑÐºÐ¾Ñ€Ð¾ÑÑ‚ÑŒ X (Â°/Ñ)' },
  { id: 0x0037, name: 'imu.gy', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.gy()', returns: 'float', description: 'Ð£Ð³Ð»Ð¾Ð²Ð°Ñ ÑÐºÐ¾Ñ€Ð¾ÑÑ‚ÑŒ Y (Â°/Ñ)' },
  { id: 0x0038, name: 'imu.gz', namespace: 'imu', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.imu, addonPerm: 'hw.imu', signature: 'imu.gz()', returns: 'float', description: 'Ð£Ð³Ð»Ð¾Ð²Ð°Ñ ÑÐºÐ¾Ñ€Ð¾ÑÑ‚ÑŒ Z (Â°/Ñ)' },

  // Power (0x003A..0x003D)
  { id: 0x003a, name: 'power.pct', aliases: ['power.battery_pct'], namespace: 'power', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.power, addonPerm: 'hw.power', signature: 'power.pct()', returns: 'int', description: 'Ð£Ñ€Ð¾Ð²ÐµÐ½ÑŒ Ð·Ð°Ñ€ÑÐ´Ð° Ð±Ð°Ñ‚Ð°Ñ€ÐµÐ¸ (0..100%)' },
  { id: 0x003b, name: 'power.mv', aliases: ['power.voltage_mv'], namespace: 'power', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.power, addonPerm: 'hw.power', signature: 'power.mv()', returns: 'int', description: 'ÐÐ°Ð¿Ñ€ÑÐ¶ÐµÐ½Ð¸Ðµ Ð±Ð°Ñ‚Ð°Ñ€ÐµÐ¸ Ð² Ð¼Ð¸Ð»Ð»Ð¸Ð²Ð¾Ð»ÑŒÑ‚Ð°Ñ…' },
  { id: 0x003c, name: 'power.charging', namespace: 'power', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.power, addonPerm: 'hw.power', signature: 'power.charging()', returns: 'bool', description: 'Ð˜Ð´Ñ‘Ñ‚ Ð»Ð¸ Ð·Ð°Ñ€ÑÐ´ÐºÐ° Ð¿Ð¾ USB-C' },
  { id: 0x003d, name: 'power.keep_awake', namespace: 'power', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.power, addonPerm: 'hw.power', signature: 'power.keep_awake(enable)', returns: 'nil', description: 'Ð—Ð°Ð¿Ñ€ÐµÑ‚Ð¸Ñ‚ÑŒ Ð°Ð²Ñ‚Ð¾ÑÐ¾Ð½ ÑÐºÑ€Ð°Ð½Ð° Ð¸ Ð¿Ð»Ð°Ñ‚Ñ‹' },

  // Sys & Store (0x0040..0x0045)
  { id: 0x0040, name: 'sys.millis', aliases: ['sys.uptime'], namespace: 'sys', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'sys.millis()', returns: 'int', description: 'Ð’Ñ€ÐµÐ¼Ñ Ñ Ð¼Ð¾Ð¼ÐµÐ½Ñ‚Ð° Ð·Ð°Ð¿ÑƒÑÐºÐ° Ð¿Ð»Ð°Ñ‚Ñ‹ (Ð¼Ñ)' },
  { id: 0x0041, name: 'sys.heap_free', namespace: 'sys', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'sys.heap_free()', returns: 'int', description: 'Ð¡Ð²Ð¾Ð±Ð¾Ð´Ð½Ð°Ñ Ð¾Ð¿ÐµÑ€Ð°Ñ‚Ð¸Ð²Ð½Ð°Ñ Ð¿Ð°Ð¼ÑÑ‚ÑŒ SRAM Ð² Ð±Ð°Ð¹Ñ‚Ð°Ñ…' },
  { id: 0x0042, name: 'sys.fw', aliases: ['sys.fw_version'], namespace: 'sys', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'sys.fw()', returns: 'str', description: 'Ð¡Ñ‚Ñ€Ð¾ÐºÐ° Ð²ÐµÑ€ÑÐ¸Ð¸ Ð¿Ñ€Ð¾ÑˆÐ¸Ð²ÐºÐ¸ KraxFW' },
  { id: 0x0043, name: 'sys.exit', namespace: 'sys', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'sys.exit()', returns: 'nil', description: 'Ð—Ð°Ð²ÐµÑ€ÑˆÐ¸Ñ‚ÑŒ Ð°Ð´Ð´Ð¾Ð½ Ð¸ Ð²ÐµÑ€Ð½ÑƒÑ‚ÑŒÑÑ Ð² Ð»Ð°ÑƒÐ½Ñ‡ÐµÑ€' },
  { id: 0x0044, name: 'store.get', namespace: 'store', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.storage, addonPerm: 'storage', signature: 'store.get(key, default?)', returns: 'any', description: 'ÐŸÑ€Ð¾Ñ‡Ð¸Ñ‚Ð°Ñ‚ÑŒ Ð·Ð½Ð°Ñ‡ÐµÐ½Ð¸Ðµ ÐºÐ»ÑŽÑ‡Ð° Ð°Ð´Ð´Ð¾Ð½Ð° Ð² LittleFS' },
  { id: 0x0045, name: 'store.set', namespace: 'store', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.storage, addonPerm: 'storage', signature: 'store.set(key, val)', returns: 'bool', description: 'Ð¡Ð¾Ñ…Ñ€Ð°Ð½Ð¸Ñ‚ÑŒ Ð·Ð½Ð°Ñ‡ÐµÐ½Ð¸Ðµ ÐºÐ»ÑŽÑ‡Ð° Ð°Ð´Ð´Ð¾Ð½Ð° Ð² LittleFS' },

  // Math & Str (0x0048..0x0053)
  { id: 0x0048, name: 'math.sin', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.sin(rad)', returns: 'float', description: 'Ð¡Ð¸Ð½ÑƒÑ ÑƒÐ³Ð»Ð° Ð² Ñ€Ð°Ð´Ð¸Ð°Ð½Ð°Ñ…' },
  { id: 0x0049, name: 'math.cos', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.cos(rad)', returns: 'float', description: 'ÐšÐ¾ÑÐ¸Ð½ÑƒÑ ÑƒÐ³Ð»Ð° Ð² Ñ€Ð°Ð´Ð¸Ð°Ð½Ð°Ñ…' },
  { id: 0x004a, name: 'math.sqrt', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.sqrt(x)', returns: 'float', description: 'ÐšÐ²Ð°Ð´Ñ€Ð°Ñ‚Ð½Ñ‹Ð¹ ÐºÐ¾Ñ€ÐµÐ½ÑŒ' },
  { id: 0x004b, name: 'math.abs', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.abs(x)', returns: 'num', description: 'ÐœÐ¾Ð´ÑƒÐ»ÑŒ Ñ‡Ð¸ÑÐ»Ð°' },
  { id: 0x004c, name: 'math.min', namespace: 'math', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.min(a, b)', returns: 'num', description: 'ÐœÐ¸Ð½Ð¸Ð¼ÑƒÐ¼ Ð¸Ð· Ð´Ð²ÑƒÑ… Ñ‡Ð¸ÑÐµÐ»' },
  { id: 0x004d, name: 'math.max', namespace: 'math', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.max(a, b)', returns: 'num', description: 'ÐœÐ°ÐºÑÐ¸Ð¼ÑƒÐ¼ Ð¸Ð· Ð´Ð²ÑƒÑ… Ñ‡Ð¸ÑÐµÐ»' },
  { id: 0x004e, name: 'math.rand', aliases: ['math.random'], namespace: 'math', minArgs: 0, maxArgs: 2, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.rand(min?, max?)', returns: 'int|float', description: 'ÐÐ¿Ð¿Ð°Ñ€Ð°Ñ‚Ð½Ñ‹Ð¹ Ð“Ð¡Ð§ ESP32-S3' },
  { id: 0x004f, name: 'math.floor', namespace: 'math', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'math.floor(x)', returns: 'int', description: 'ÐžÐºÑ€ÑƒÐ³Ð»ÐµÐ½Ð¸Ðµ Ð²Ð½Ð¸Ð·' },
  { id: 0x0050, name: 'str.len', aliases: ['string.len'], namespace: 'str', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'str.len(s_or_arr)', returns: 'int', description: 'Ð”Ð»Ð¸Ð½Ð° ÑÑ‚Ñ€Ð¾ÐºÐ¸ Ð¸Ð»Ð¸ Ð¼Ð°ÑÑÐ¸Ð²Ð°' },
  { id: 0x0051, name: 'str.sub', aliases: ['string.sub'], namespace: 'str', minArgs: 2, maxArgs: 3, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'str.sub(s, start, len?)', returns: 'str', description: 'ÐŸÐ¾Ð´ÑÑ‚Ñ€Ð¾ÐºÐ° (0-based Ð¿Ð¾ ÑÐ¸Ð¼Ð²Ð¾Ð»Ð°Ð¼ UTF-8, Ð´Ð»Ð¸Ð½Ð° len?)' },
  { id: 0x0052, name: 'str.num', aliases: ['tonumber'], namespace: 'str', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'str.num(val)', returns: 'num', description: 'ÐŸÑ€ÐµÐ¾Ð±Ñ€Ð°Ð·Ð¾Ð²Ð°Ñ‚ÑŒ ÑÑ‚Ñ€Ð¾ÐºÑƒ Ð² Ñ‡Ð¸ÑÐ»Ð¾' },
  { id: 0x0053, name: 'str.str', aliases: ['tostring'], namespace: 'str', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.ui, addonPerm: 'ui', signature: 'str.str(val)', returns: 'str', description: 'ÐŸÑ€ÐµÐ¾Ð±Ñ€Ð°Ð·Ð¾Ð²Ð°Ñ‚ÑŒ Ð·Ð½Ð°Ñ‡ÐµÐ½Ð¸Ðµ Ð² ÑÑ‚Ñ€Ð¾ÐºÑƒ' },

  // Grove GPIO & I2C (0x0058..0x005E)
  { id: 0x0058, name: 'gpio.mode', namespace: 'gpio', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'gpio.mode(pin, mode)', returns: 'nil', description: 'Ð ÐµÐ¶Ð¸Ð¼ Ð¿Ð¸Ð½Ð° Grove G1/G2 (0=IN, 1=OUT, 2=INPUT_PULLUP)' },
  { id: 0x0059, name: 'gpio.read', namespace: 'gpio', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'gpio.read(pin)', returns: 'int', description: 'Ð¦Ð¸Ñ„Ñ€Ð¾Ð²Ð¾Ðµ Ñ‡Ñ‚ÐµÐ½Ð¸Ðµ Ð¿Ð¸Ð½Ð° (0/1)' },
  { id: 0x005a, name: 'gpio.write', namespace: 'gpio', minArgs: 2, maxArgs: 2, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'gpio.write(pin, val)', returns: 'nil', description: 'Ð¦Ð¸Ñ„Ñ€Ð¾Ð²Ð°Ñ Ð·Ð°Ð¿Ð¸ÑÑŒ Ð¿Ð¸Ð½Ð° (0/1)' },
  { id: 0x005b, name: 'gpio.adc', namespace: 'gpio', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'gpio.adc(pin)', returns: 'int', description: 'ÐÐ¦ÐŸ Ð¿Ð¸Ð½Ð° Grove Ð² Ð¼Ð’ (0..3300)' },
  { id: 0x005c, name: 'i2c.probe', namespace: 'i2c', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'i2c.probe(addr)', returns: 'bool', description: 'ÐŸÑ€Ð¾Ð²ÐµÑ€ÐºÐ° Ð¾Ñ‚ÐºÐ»Ð¸ÐºÐ° I2C-ÑƒÑÑ‚Ñ€Ð¾Ð¹ÑÑ‚Ð²Ð° Ð¿Ð¾ 7-Ð±Ð¸Ñ‚Ð½Ð¾Ð¼Ñƒ Ð°Ð´Ñ€ÐµÑÑƒ' },
  { id: 0x005d, name: 'i2c.read', namespace: 'i2c', minArgs: 2, maxArgs: 3, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'i2c.read(addr, reg, len?)', returns: 'int|arr', description: 'Ð§Ñ‚ÐµÐ½Ð¸Ðµ Ñ€ÐµÐ³Ð¸ÑÑ‚Ñ€Ð° Ð¿Ð¾ I2C' },
  { id: 0x005e, name: 'i2c.write', namespace: 'i2c', minArgs: 3, maxArgs: 3, permBit: KBC_PERM_BITS.bus, addonPerm: 'hw.bus', signature: 'i2c.write(addr, reg, val)', returns: 'bool', description: 'Ð—Ð°Ð¿Ð¸ÑÑŒ Ð±Ð°Ð¹Ñ‚Ð° Ð² Ñ€ÐµÐ³Ð¸ÑÑ‚Ñ€ Ð¿Ð¾ I2C' },

  // Radio & HID (0x0060..0x006D)
  { id: 0x0060, name: 'wifi.connected', namespace: 'wifi', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.connected()', returns: 'bool', description: 'ÐŸÐ¾Ð´ÐºÐ»ÑŽÑ‡ÐµÐ½Ð° Ð»Ð¸ Ð¿Ð»Ð°Ñ‚Ð° Ðº Wi-Fi STA' },
  { id: 0x0061, name: 'wifi.rssi', namespace: 'wifi', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.rssi()', returns: 'int', description: 'RSSI Ð°ÐºÑ‚Ð¸Ð²Ð½Ð¾Ð³Ð¾ Wi-Fi Ð¿Ð¾Ð´ÐºÐ»ÑŽÑ‡ÐµÐ½Ð¸Ñ (dBm)' },
  { id: 0x0062, name: 'wifi.ip', namespace: 'wifi', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.ip()', returns: 'str', description: 'Ð¢ÐµÐºÑƒÑ‰Ð¸Ð¹ IPv4 Ð°Ð´Ñ€ÐµÑ' },
  { id: 0x0063, name: 'wifi.scan', namespace: 'wifi', minArgs: 0, maxArgs: 1, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.scan(async?)', returns: 'int', description: 'Ð¡Ð¸Ð½Ñ…Ñ€Ð¾Ð½Ð½Ð¾Ðµ (Ð¸Ð»Ð¸ async=true) ÑÐºÐ°Ð½Ð¸Ñ€Ð¾Ð²Ð°Ð½Ð¸Ðµ Wi-Fi, Ð²Ð¾Ð·Ð²Ñ€Ð°Ñ‰Ð°ÐµÑ‚ Ñ‡Ð¸ÑÐ»Ð¾ ÑÐµÑ‚ÐµÐ¹ (-1 Ð² Ð¿Ñ€Ð¾Ñ†ÐµÑÑÐµ)' },
  { id: 0x0064, name: 'wifi.ssid', namespace: 'wifi', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.ssid(index)', returns: 'str', description: 'SSID Ð½Ð°Ð¹Ð´ÐµÐ½Ð½Ð¾Ð¹ ÑÐµÑ‚Ð¸ Ð¿Ð¾ Ð¸Ð½Ð´ÐµÐºÑÑƒ' },
  { id: 0x0065, name: 'wifi.ap_rssi', namespace: 'wifi', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.wifi, addonPerm: 'radio.wifi', signature: 'wifi.ap_rssi(index)', returns: 'int', description: 'RSSI Ð½Ð°Ð¹Ð´ÐµÐ½Ð½Ð¾Ð¹ ÑÐµÑ‚Ð¸ Ð¿Ð¾ Ð¸Ð½Ð´ÐµÐºÑÑƒ' },
  { id: 0x0068, name: 'ble.adv', namespace: 'ble', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.ble, addonPerm: 'radio.ble', signature: 'ble.adv(name, payload?)', returns: 'nil', description: 'Ð—Ð°Ð¿ÑƒÑÑ‚Ð¸Ñ‚ÑŒ BLE advertising-Ð¼Ð°ÑÑ‡Ð¾Ðº' },
  { id: 0x0069, name: 'ble.stop', namespace: 'ble', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.ble, addonPerm: 'radio.ble', signature: 'ble.stop()', returns: 'nil', description: 'ÐžÑÑ‚Ð°Ð½Ð¾Ð²Ð¸Ñ‚ÑŒ BLE Ñ€ÐµÐºÐ»Ð°Ð¼Ñƒ' },
  { id: 0x006a, name: 'hid.ready', aliases: ['hid.connected'], namespace: 'hid', minArgs: 0, maxArgs: 0, permBit: KBC_PERM_BITS.hid, addonPerm: 'hid', signature: 'hid.ready()', returns: 'bool', description: 'Ð“Ð¾Ñ‚Ð¾Ð² Ð»Ð¸ USB/BLE HID Ð¸Ð½Ñ‚ÐµÑ€Ñ„ÐµÐ¹Ñ' },
  { id: 0x006b, name: 'hid.type', namespace: 'hid', minArgs: 1, maxArgs: 1, permBit: KBC_PERM_BITS.hid, addonPerm: 'hid', signature: 'hid.type(text)', returns: 'nil', description: 'ÐÐ°Ð¿ÐµÑ‡Ð°Ñ‚Ð°Ñ‚ÑŒ ÑÑ‚Ñ€Ð¾ÐºÑƒ ÐºÐ°Ðº USB/BLE ÐºÐ»Ð°Ð²Ð¸Ð°Ñ‚ÑƒÑ€Ð°' },
  { id: 0x006c, name: 'hid.key', aliases: ['hid.press'], namespace: 'hid', minArgs: 1, maxArgs: 2, permBit: KBC_PERM_BITS.hid, addonPerm: 'hid', signature: 'hid.key(keycode, mods?)', returns: 'nil', description: 'ÐÐ°Ð¶Ð°Ñ‚ÑŒ ÐºÐ»Ð°Ð²Ð¸ÑˆÑƒ HID (Ð¾Ð¿Ñ†Ð¸Ð¾Ð½Ð°Ð»ÑŒÐ½Ð¾ Ñ Ð¼Ð¾Ð´Ð¸Ñ„Ð¸ÐºÐ°Ñ‚Ð¾Ñ€Ð°Ð¼Ð¸)' },
  { id: 0x006d, name: 'hid.mouse', namespace: 'hid', minArgs: 2, maxArgs: 4, permBit: KBC_PERM_BITS.hid, addonPerm: 'hid', signature: 'hid.mouse(dx, dy, wheel?, buttons?)', returns: 'nil', description: 'ÐŸÐµÑ€ÐµÐ¼ÐµÑÑ‚Ð¸Ñ‚ÑŒ Ð¼Ñ‹ÑˆÑŒ / Ð½Ð°Ð¶Ð°Ñ‚ÑŒ ÐºÐ½Ð¾Ð¿ÐºÐ¸' },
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
