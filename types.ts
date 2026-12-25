export type AddonPermission =
  | 'ui'
  | 'storage'
  | 'hw.led'
  | 'hw.audio'
  | 'hw.mic'
  | 'hw.ir'
  | 'hw.imu'
  | 'hw.power'
  | 'hw.bus'
  | 'hw.sd'
  | 'radio.wifi'
  | 'radio.ble'
  | 'net'
  | 'hid'
  | 'cloud'

export type KraxSourceMode = 'lua' | 'kasm'

export interface CompileOptions {
  name?: string
  slug?: string
  description?: string
  mode?: 'auto' | KraxSourceMode
  permissions?: readonly string[]
}

export interface CompiledFuncInfo {
  index: number
  name: string
  argCount: number
  localCount: number
  entryPc: number
  codeLen: number
  hookRole: 'mount' | 'tick' | 'action' | 'draw' | 'unmount' | 'init' | null
}

export interface KbcHeaderInfo {
  version: number
  flags: number
  wantsRawKeys: boolean
  permMask: number
  permissions: AddonPermission[]
  globalCount: number
  strCount: number
  strPoolBytes: number
  funcCount: number
  fnMount: number
  fnTick: number
  fnAction: number
  fnDraw: number
  fnUnmount: number
  initFn: number
  codeBytes: number
  totalBytes: number
  crc32: number
  crc32Hex: string
}

export interface CompileResult {
  debug?: {locals:{name:string;slot:number;start:number;end:number}[];lines:{pc:number;line:number}[]; globals:Record<string,number>}
  ok: boolean
  mode: KraxSourceMode
  name: string
  slug: string
  description: string
  errors: string[]
  warnings: string[]
  detectedNamespaces: string[]
  requiredPermissions: AddonPermission[]
  unsupportedNamespaces: string[]
  bannedHits: string[]
  bytecode: Uint8Array | null
  header: KbcHeaderInfo | null
  strings: string[]
  functions: CompiledFuncInfo[]
}

export interface DisassembledInstruction {
  pc: number
  bytes: number[]
  bytesHex: string
  mnemonic: string
  operands: string
  text: string
  comment: string | null
}

export interface DisassemblyResult {
  ok: boolean
  errors: string[]
  header: KbcHeaderInfo | null
  strings: string[]
  functions: CompiledFuncInfo[]
  instructions: DisassembledInstruction[]
  text: string
}

export interface PackInput {
  flags: number
  permMask: number
  globalCount: number
  strings: string[]
  functions: CompiledFuncInfo[]
  fnMount: number
  fnTick: number
  fnAction: number
  fnDraw: number
  fnUnmount: number
  initFn: number
  code: Uint8Array
}
