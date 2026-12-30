import { utf8Enc } from './preview-memory.ts'

// The board uses one QR symbol (v1–4, ECC L) and a 96-byte C buffer.
// The encoder selects one mode for the whole payload. Version 4 fits
// 78 bytes, or up to the buffer limit in alphanumeric/numeric mode.
export function supportsQrPayload(text: string): boolean {
  if (!text || text.length > 95) return false
  return /^[A-Z0-9 $%*+./:-]+$/.test(text) || utf8Enc.encode(text).length <= 78
}

export const ledOff = '#242424'
export const rgb = (r: number, g: number, b: number) => r || g || b ? `rgb(${r},${g},${b})` : ledOff

export function hsv(hue: number, saturation: number, value: number, fractional: boolean) {
  const scale = fractional && saturation <= 1 && value <= 1 ? 1 :
    (saturation > 100 || value > 100 ? 255 : 100)
  const norm = (v: number) => Math.fround(Math.max(0, Math.min(1, v / scale))) || 0
  const h = Math.fround(((Math.fround(hue) % 360 + 360) % 360) / 60) || 0
  const v = norm(value)
  const c = Math.fround(v * norm(saturation))
  const x = Math.fround(c * (1 - Math.abs(h % 2 - 1)))
  const m = Math.fround(v - c)
  const byte = (channel: number) => Math.round(Math.fround(Math.fround(channel + m) * 255))
  const high = byte(c), middle = byte(x), low = byte(0)
  switch (Math.floor(h)) {
    case 0: return rgb(high, middle, low)
    case 1: return rgb(middle, high, low)
    case 2: return rgb(low, high, middle)
    case 3: return rgb(low, middle, high)
    case 4: return rgb(middle, low, high)
    default: return rgb(high, low, middle)
  }
}
