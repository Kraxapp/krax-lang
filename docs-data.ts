import { KBC_BIT_TO_ADDON_PERM, OPCODE_TABLE, SYSCALL_TABLE } from './isa.ts'

export interface LifecycleHookDoc {
  name: string
  signature: string
  headerField: string
  whenCalled: string
  notes: string
  example: string
}

export const LIFECYCLE_HOOK_DOCS: ReadonlyArray<LifecycleHookDoc> = [
  {
    name: '__init (верхний уровень)',
    signature: 'top-level local/assign',
    headerField: 'initFn (26..27)',
    whenCalled: 'Однократно при загрузке .kbc в KraxVM перед on_mount.',
    notes: 'Все глобальные переменные (`local count = 0`, массивы `{ 10, 20 }`) инициализируются здесь.',
    example: `local count = 0\nlocal notes = { 262, 294, 330, 392 }`,
  },
  {
    name: 'on_mount',
    signature: 'function on_mount(ctx)',
    headerField: 'fnMount (16..17)',
    whenCalled: 'Один раз сразу после открытия аддона на экране.',
    notes: 'Включайте датчики, читайте сохранённые ключи `store.get`, выставляйте `input.wants_raw_keys(true)` при необходимости.',
    example: `function on_mount(ctx)\n  local saved = store.get("best", 0)\n  ui.toast("Старт! Рекорд: " .. tostring(saved), "info")\nend`,
  },
  {
    name: 'on_tick',
    signature: 'function on_tick(ctx, now_ms)',
    headerField: 'fnTick (18..19)',
    whenCalled: 'Примерно каждые 33 мс, частота зависит от нагрузки.',
    notes: 'Неблокирующий цикл: опрос BMI270/микрофона, анимации, таймеры. `now_ms` автоматически читает `sys.millis()`. Вызовите `ui.invalidate()` при изменении кадра.',
    example: `function on_tick(ctx, now_ms)\n  local phase = (now_ms % 2000) / 2000\n  led.hsv(math.floor(phase * 360), 255, 180)\nend`,
  },
  {
    name: 'on_action',
    signature: 'function on_action(ctx, action)',
    headerField: 'fnAction (20..21)',
    whenCalled: 'При нажатии навигации или клавиш клавиатуры Cardputer-Adv.',
    notes: '`action.kind` (`"up"|"down"|"left"|"right"|"select"|"back"|"action"|"char"`), `action.ch` (символ), `action.repeat` (удержание) компилируются в `input.*` syscalls.',
    example: `function on_action(ctx, action)\n  if action.kind == "right" then count = count + 1\n  elseif action.kind == "left" then count = math.max(0, count - 1) end\n  ui.invalidate()\nend`,
  },
  {
    name: 'on_draw',
    signature: 'function on_draw(ctx, ui, gfx)',
    headerField: 'fnDraw (22..23)',
    whenCalled: 'При открытии, после обработки ввода и на каждом тике. Рабочая область стандартного профиля 240×106.',
    notes: 'Сначала очистите фон (`gfx.clear(0x050505)`), затем рисуйте примитивы `gfx.*` и виджеты `ui.*`.',
    example: `function on_draw(ctx, ui, gfx)\n  gfx.clear(0x050505)\n  ui.hero(tostring(count), "KraxVM .kbc")\n  ui.footer("←/→ · Esc выход")\nend`,
  },
  {
    name: 'on_unmount',
    signature: 'function on_unmount(ctx)',
    headerField: 'fnUnmount (24..25)',
    whenCalled: 'При выходе (Esc / `sys.exit()` / смене модуля).',
    notes: 'Остановите динамик (`audio.stop()`), микрофон (`mic.stop()`), BLE (`ble.stop()`) и погасите светодиод (`led.off()`). KraxVM также принудительно освобождает ресурсы.',
    example: `function on_unmount(ctx)\n  led.off()\n  audio.stop()\nend`,
  },
]

export interface LanguageConstructDoc {
  title: string
  syntax: string
  details: string
  example: string
}

export const KRAXLUA_LANGUAGE_DOCS: ReadonlyArray<LanguageConstructDoc> = [
  {
    title: 'Метаданные и режим сборки',
    syntax: '-- @name / -- @slug / -- @description',
    details: 'Заголовочные комментарии записываются в пул строк `str[0]` (название) и `str[1]` (описание) внутри `.kbc` заголовка и отображаются в лаунчере на Cardputer.',
    example: `-- @name: Цифровой уровень\n-- @slug: imu-level\n-- @description: BMI270 + OLED индикатор`,
  },
  {
    title: 'Типы данных и литералы',
    syntax: 'nil · true/false · int (dec/0xHEX) · float · string · array { ... }',
    details: 'Числа -128..127 упаковываются в 2-байтный `PUSH_I8`, 32-битные целые — в `PUSH_I32`, дробные — в `PUSH_F32`. Строки дедуплицируются в UTF-8 пуле. Одномерные массивы создаются литералом `{ 10, 20, 30 }` (до 32 элементов) и индексируются `arr[i]`.',
    example: `local color = 0x0088ff\nlocal gain = 0.75\nlocal freqs = { 262, 294, 330 }\nlocal f = freqs[1]`,
  },
  {
    title: 'Локальные и глобальные переменные',
    syntax: 'local x = expr · x = expr',
    details: 'Объявления `local` на верхнем уровне файла становятся глобальными слотами VM (`LOAD_G`/`STORE_G`, лимит 128). Объявления `local` внутри функций и блоков используют быстрые локальные слоты фрейма (`LOAD_L`/`STORE_L`, до 255).',
    example: `local score = 0\nlocal function add_pts(delta)\n  local next_val = score + delta\n  score = next_val\n  return score\nend`,
  },
  {
    title: 'Условия, циклы и управление потоком',
    syntax: 'if / elseif / else · for i = a, b[, step] · while · repeat / until · break · return',
    details: 'Полный рекурсивно-спускаемый парсер: поддерживается вложенность областей видимости, `break` для выхода из `for`/`while`/`repeat`, ранний `return` и короткое замыкание логических `and` / `or`.',
    example: `for i = 1, 5 do\n  if i == 3 then break end\n  gfx.fill_circle(i * 30, 64, 6, 0x0088ff)\nend`,
  },
  {
    title: 'Операторы (арифметика, логика, биты, строки)',
    syntax: '+ - * / % == ~= < <= > >= and or not .. & | ^ << >> | унарные - # ~',
    details: 'Конкатенация `..` автоматически склеивает строки (`tostring` преобразует числа). Побитовые `& | ^ << >>` и унарный `~` отображаются 1:1 в байткод-опкоды `BAND/BOR/BXOR/SHL/SHR/BNOT`. `#s` возвращает длину строки или массива через `str.len`.',
    example: `local rgb565 = ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)\nlocal label = "HEX: " .. tostring(rgb565)`,
  },
  {
    title: 'Короткие пространства имён и сахар',
    syntax: 'ui.* / krax.ui.* · action.kind / action.ch / action.repeat',
    details: 'Разрешены как полные имена `krax.led.set(...)`, так и короткие `led.set(...)`. Для `ui.hero({ title = ..., subtitle = ... })` и `ui.card({ title = ..., body = ... })` поддерживается табличный сахар. Внутри `on_action` поля `action.kind`, `action.ch`, `action.repeat` превращаются в `SYS input.*`.',
    example: `if action.kind == "char" and action.ch == " " then\n  audio.tone(440, 80)\nend`,
  },
  {
    title: 'Ограничения песочницы и памяти ESP32-S3',
    syntax: 'KBC1 <= 32 КБ · без os/io/debug/require',
    details: 'У Cardputer-Adv нет PSRAM (512 КБ SRAM). `KraxVM` выполняет байткод напрямую с ограниченным стеком и без сборки мусора: запрещены `os.*`, `io.*`, `debug.*`, `_G`, `load*`, `require`, `dofile`.',
    example: `-- Используйте store.get / store.set вместо io.*\nstore.set("theme", "dark")`,
  },
]

export interface KbcHeaderFieldDoc {
  offset: string
  type: string
  field: string
  description: string
}

export const KBC_HEADER_LAYOUT: ReadonlyArray<KbcHeaderFieldDoc> = [
  { offset: '0..3', type: 'char[4]', field: 'magic', description: 'Сигнатура `"KBC1"` (0x4B 0x42 0x43 0x31)' },
  { offset: '4', type: 'uint8', field: 'version', description: 'Версия формата = 1' },
  { offset: '5', type: 'uint8', field: 'flags', description: 'Битовые флаги (`0x01` = `wantsRawKeys` — передавать сырые клавиши)' },
  { offset: '6..7', type: 'uint16 LE', field: 'permMask', description: 'Битовая маска аппаратных разрешений (`0x0001..0x0800`)' },
  { offset: '8..9', type: 'uint16 LE', field: 'globalCount', description: 'Число глобальных слотов (`0..128`)' },
  { offset: '10..11', type: 'uint16 LE', field: 'strCount', description: 'Число строк в пуле (`str[0]` = название, `str[1]` = описание)' },
  { offset: '12..13', type: 'uint16 LE', field: 'strPoolBytes', description: 'Длина секции UTF-8 строк (NUL-terminated)' },
  { offset: '14..15', type: 'uint16 LE', field: 'funcCount', description: 'Число дескрипторов функций (`1..64`)' },
  { offset: '16..17', type: 'uint16 LE', field: 'fnMount', description: 'Индекс `on_mount` (`0xFFFF` если нет)' },
  { offset: '18..19', type: 'uint16 LE', field: 'fnTick', description: 'Индекс `on_tick` (`0xFFFF` если нет)' },
  { offset: '20..21', type: 'uint16 LE', field: 'fnAction', description: 'Индекс `on_action` (`0xFFFF` если нет)' },
  { offset: '22..23', type: 'uint16 LE', field: 'fnDraw', description: 'Индекс `on_draw` (`0xFFFF` если нет)' },
  { offset: '24..25', type: 'uint16 LE', field: 'fnUnmount', description: 'Индекс `on_unmount` (`0xFFFF` если нет)' },
  { offset: '26..27', type: 'uint16 LE', field: 'initFn', description: 'Индекс функции инициализации `__init` (`0xFFFF` если нет)' },
  { offset: '28..31', type: 'uint32 LE', field: 'codeBytes', description: 'Размер секции байткода в байтах (итоговый `.kbc` <= 32 768 Б)' },
]

export const KBC_SECTION_LAYOUT: ReadonlyArray<{ order: number; name: string; size: string; details: string }> = [
  { order: 1, name: 'Header', size: '32 B', details: 'Заголовок KBC1 (little-endian)' },
  { order: 2, name: 'strOffsets[strCount]', size: '2 * strCount B', details: 'uint16 смещения начала каждой строки внутри `strPool`' },
  { order: 3, name: 'KbcFuncDesc[funcCount]', size: '8 * funcCount B', details: '`uint16 nameStrIdx, uint8 argCount, uint8 localCount, uint16 entryPc, uint16 codeLen`' },
  { order: 4, name: 'strPool[strPoolBytes]', size: 'strPoolBytes B', details: 'UTF-8 строки с завершающим `0x00`' },
  { order: 5, name: 'code[codeBytes]', size: 'codeBytes B', details: 'Плотный поток инструкций `0x00..0x2B`' },
]

export const KBC_PERMISSION_DOCS = KBC_BIT_TO_ADDON_PERM

export const KRAXVM_OPCODES = OPCODE_TABLE
export const KRAXVM_SYSCALLS = SYSCALL_TABLE

export interface KasmDirectiveDoc {
  directive: string
  syntax: string
  description: string
  example: string
}

export const KASM_DIRECTIVE_DOCS: ReadonlyArray<KasmDirectiveDoc> = [
  {
    directive: '@mode kasm / метаданные',
    syntax: '@mode kasm · ; @name: ... · ; @slug: ... · ; @description: ...',
    description: 'Переключает ассемблер (можно также использовать `.name "..."` и `.desc "..."`).',
    example: `@mode kasm\n; @name: Raw ASM Blink\n; @slug: raw-asm-blink`,
  },
  {
    directive: '.fn',
    syntax: '.fn <name> [argCount] [localCount]',
    description: 'Открывает функцию. Имена `on_mount`, `on_tick`, `on_action`, `on_draw`, `on_unmount`, `__init` автоматически привязываются к хукам заголовка `KBC1`.',
    example: `.fn on_draw 0 1\n  PUSH_I32 0x050505\n  SYS gfx.clear 1\n  POP\n  PUSH_NIL\n  RET`,
  },
  {
    directive: '.perm / .flags',
    syntax: '.perm led audio imu · .flags raw_keys',
    description: 'Добавляет биты разрешений (`ui`, `storage`, `led`, `audio`, `mic`, `ir`, `imu`, `power`, `bus`, `wifi`, `ble`, `hid` или маску `0x0044`) и флаги (`raw_keys` = 0x01). Вызовы `SYS` также автоматически выставляют нужный бит.',
    example: `.perm ui led\n.flags raw_keys`,
  },
  {
    directive: '.str / .global',
    syntax: '.str msg "Hello" · .global counter',
    description: 'Регистрирует именованную строку в `strPool` (или можно писать строку прямо в `PUSH_STR "Hello"`) и именует глобальный слот `0..127` для `LOAD_G` / `STORE_G`.',
    example: `.global tick_cnt\n.str title "KraxASM"\nPUSH_STR title`,
  },
  {
    directive: 'Метки и переходы',
    syntax: 'loop: ... JMP loop / JZ done / JNZ loop',
    description: 'Смещение i16 отсчитывается от следующей инструкции. На входе в одну команду по разным ветвям глубина стека должна совпадать. Максимум 128 значений на все вызовы.',
    example: `  LOAD_L 0\n  JZ skip\n  SYS led.off 0\n  POP\nskip:\n  PUSH_NIL\n  RET`,
  },
  {
    directive: '.hex / .db (сырой байткод)',
    syntax: '.hex 07 00 02 · .db 0x04, 0x2a',
    description: 'Вставляет байты в секцию кода. Ассемблер проверяет границы инструкций, переходы и глубину стека, в том числе для этих вставок.',
    example: `.perm ui led\n.fn on_mount\n  ; PUSH_I8 0, PUSH_I8 120, PUSH_I32 255, SYS led.set(0x0020) 3, POP\n  .hex 07 00 07 78 08 ff 00 00 00 2b 20 00 03 02\n  PUSH_NIL\n  RET`,
  },
]

export interface UsbProtocolCommandDoc {
  op: string
  direction: 'Host -> Cardputer' | 'Host <-> Cardputer'
  payload: string
  response: string
  description: string
}

export const USB_PROTOCOL_V2_DOCS: ReadonlyArray<UsbProtocolCommandDoc> = [
  {
    op: 'hello',
    direction: 'Host <-> Cardputer',
    payload: '{"v":1,"op":"hello"}',
    response: '{"v":1,"ok":true,"op":"hello","hw_uid":"…","board":"cardputer-adv","fw_version":"0.2.3","supports_usb_ota":true,"supports_kbc":true,"supports_offsets":true,"supports_target":true,"image_format":1,"max_chunk":1024,"transfer":"idle","boot_ok":true,"ota_slot":"app0","boot_slot":"app0","ota_state":"valid","elf_sha256":"…"}',
    description: 'USB CDC, 115200 бод. Одна строка JSON на команду, поле v равно 1. Перед записью проверьте плату и состояние transfer. Если supports_target включён, передавайте hw_uid в поле target каждой команды. Ответы в примерах сокращены.',
  },
  {
    op: 'addon_list',
    direction: 'Host <-> Cardputer',
    payload: '{"v":1,"op":"addon_list","offset":0}',
    response: '{"v":1,"ok":true,"op":"addon_list","offset":0,"total":1,"has_more":false,"addons":[{"slug":"clock","ext":"kbc","size":412,"crc32":"9a4f12c0"}]}',
    description: 'Список установленных файлов .kbc в LittleFS. Пока has_more включён, запрашивайте следующую страницу со смещением, равным числу уже полученных файлов.',
  },
  {
    op: 'addon_begin / addon_chunk / addon_commit',
    direction: 'Host -> Cardputer',
    payload: '{"v":1,"op":"addon_begin","slug":"clock","size":412,"ext":"kbc"}\n{"v":1,"op":"addon_chunk","offset":0,"data":"…"}\n{"v":1,"op":"addon_commit","slug":"clock","crc32":"9a4f12c0"}',
    response: '{"v":1,"ok":true,"op":"addon_commit","slug":"clock","ext":"kbc","bytes":412,"crc32":"9a4f12c0"}',
    description: 'Сначала скомпилируйте исходник в KBC1. Передавайте блоки до max_chunk байт в Base64. При supports_offsets укажите offset в байтах до кодирования. Сверяйте накопленный размер bytes после каждого блока. Для замены файла нужны верный размер, CRC32 и корректный байткод. Для отмены отправьте addon_abort.',
  },
  {
    op: 'addon_run / addon_del',
    direction: 'Host -> Cardputer',
    payload: '{"v":1,"op":"addon_run","slug":"clock"}',
    response: '{"v":1,"ok":true,"op":"addon_run","slug":"clock"}',
    description: 'Запросить запуск аддона на Cardputer. Для удаления сначала остановите аддон, затем отправьте addon_del с тем же slug.',
  },
  {
    op: 'ota_begin / ota_chunk / ota_commit',
    direction: 'Host -> Cardputer',
    payload: '{"v":1,"op":"ota_begin","size":1468960,"sha256":"…","fw_version":"0.2.3","elf_sha256":"…"}\n{"v":1,"op":"ota_chunk","offset":0,"data":"…"}\n{"v":1,"op":"ota_commit"}',
    response: '{"v":1,"ok":true,"op":"ota_commit","bytes":1468960,"sha256":"…","boot_slot":"app1","rebooting":true}',
    description: 'Проверьте размер и SHA-256 файла firmware.bin. При image_format 1 передайте также версию и SHA-256 ELF из образа и дождитесь bound=true. Отправьте все блоки по правилам addon_chunk. До подтверждения можно отправить ota_abort. После перезагрузки повторите hello. Сверьте hw_uid, версию, ELF, оба слота, boot_ok и ota_state. Один ответ ota_commit ещё не подтверждает запуск.',
  },
  {
    op: 'wifi_set / wifi_list / wifi_del / mode_set',
    direction: 'Host <-> Cardputer',
    payload: '{"v":1,"op":"wifi_list"}',
    response: '{"v":1,"ok":true,"op":"wifi_list","ssids":[]}',
    description: 'Управление сохранёнными сетями Wi-Fi и режимом работы радиомодуля прямо по кабелю USB-C.',
  },
]

export interface PlaygroundPreset {
  id: string
  label: string
  mode: 'lua' | 'kasm'
  description: string
  code: string
}

export const PLAYGROUND_PRESETS: ReadonlyArray<PlaygroundPreset> = [
  {
    id:'lua-first', label:'Первый аддон за семь строк', mode:'lua',
    description:'Нажмите Enter или пробел, чтобы увеличить число на экране.',
    code:'count = 0\nwhen select\n  count += 1\nend\ndraw\n  text(count)\nend',
  },
  {
    id:'lua-timer', label:'Таймер на минуту', mode:'lua',description:'Enter запускает или останавливает отсчёт. В конце загорится LED и прозвучит сигнал.',
    code:`timer = countdown(60)

when select
  timer.toggle()
end

when timer.done
  beep()
  led("green")
end

draw
  title("Таймер")
  text(timer.time)
  progress(timer.percent)
end`,
  },
  {
    id:'lua-menu', label:'Меню со стрелками', mode:'lua',
    description:'Вверх и вниз выбирают пункт. Enter подтверждает выбор.',
    code:`local items = {"Первый", "Второй", "Третий", "Четвёртый", "Пятый"}
selected = 0

when down
  selected = math.min(4, selected + 1)
end
when up
  selected = math.max(0, selected - 1)
end
when select
  notify(items[selected])
end

draw
  menu(items, selected)
end`,
  },
  {
    id: 'lua-led-imu',
    label: 'KraxLua: IMU + RGB LED',
    mode: 'lua',
    description: 'Наклон платы BMI270 двигает точку по экрану и меняет оттенок WS2812',
    code: `-- @name: IMU Tilt Dot
-- @slug: imu-tilt-dot
-- @description: Наклон BMI270 управляет точкой и WS2812

local pitch = 0
local roll = 0

function on_mount(ctx)
  ui.toast("BMI270 активен", "info")
end

function on_tick(ctx, now_ms)
  pitch = imu.pitch()
  roll = imu.roll()
  local hue = math.floor(math.abs(roll * 4 + now_ms * 0.05) % 360)
  led.hsv(hue, 240, 120)
  ui.invalidate()
end

function on_draw(ctx, ui, gfx)
  gfx.clear(0x050505)
  local cx = ui.width() // 2
  local cy = ui.height() // 2 - 6
  gfx.draw_circle(cx, cy, 34, 0x262626)
  local dx = math.max(-28, math.min(28, math.floor(roll * 0.9)))
  local dy = math.max(-28, math.min(28, math.floor(pitch * 0.9)))
  local col = (math.abs(dx) < 3 and math.abs(dy) < 3) and 0x30d158 or 0x0088ff
  gfx.fill_circle(cx + dx, cy + dy, 6, col)
  gfx.text("P:" .. tostring(math.floor(pitch)) .. " R:" .. tostring(math.floor(roll)), 8, 8, "sm", 0xffffff, "left")
  ui.footer("BMI270 · Esc выход")
end

function on_unmount(ctx)
  led.off()
end`,
  },
  {
    id: 'lua-counter',
    label: 'KraxLua: Счётчик с Store',
    mode: 'lua',
    description: 'Сохраняет счётчик в LittleFS через store.set и управляется стрелками',
    code: `-- @name: Pocket Counter
-- @slug: pocket-counter
-- @description: Счётчик с сохранением в LittleFS

local count = 0

function on_mount(ctx)
  count = tonumber(store.get("count", 0))
end

function on_action(ctx, action)
  if action.kind == "right" or action.kind == "select" then
    count = count + 1
    audio.tone(880, 35)
  elseif action.kind == "left" then
    count = math.max(0, count - 1)
    audio.tone(440, 35)
  end
  store.set("count", count)
  ui.invalidate()
end

function on_draw(ctx, ui, gfx)
  gfx.clear(0x050505)
  ui.hero(tostring(count), "Сохранено в LittleFS")
  ui.footer("←/→ ±1 · Esc выход")
end

function on_unmount(ctx)
  audio.stop()
end`,
  },
  {
    id: 'kasm-rainbow',
    label: 'KraxASM: Радуга + Экран',
    mode: 'kasm',
    description: 'Чистый ассемблер KraxVM: рисует экран и крутит HSV на светодиоде',
    code: `@mode kasm
; @name: KraxASM Rainbow
; @slug: kasm-rainbow
; @description: Прямой байткод KraxVM без Lua

.perm ui led
.str title "KraxASM"
.str sub "Нативный байткод KBC1"
.str hint "Esc выход"

.fn on_tick 0 1
  SYS sys.millis 0
  PUSH_I8 20
  DIV
  PUSH_I32 360
  MOD
  PUSH_I8 127
  PUSH_I8 100
  SYS led.hsv 3
  POP
  PUSH_NIL
  RET

.fn on_draw 0 0
  PUSH_I32 0x050505
  SYS gfx.clear 1
  POP
  PUSH_STR title
  PUSH_STR sub
  SYS ui.hero 2
  POP
  PUSH_STR hint
  SYS ui.footer 1
  POP
  PUSH_NIL
  RET

.fn on_unmount 0 0
  SYS led.off 0
  POP
  PUSH_NIL
  RET`,
  },
  {
    id: 'kasm-raw-hex',
    label: 'KraxASM + .hex: Сырые опкоды',
    mode: 'kasm',
    description: 'Комбинация мнемоник и сырых .hex-опкодов (0x07 PUSH_I8, 0x2B SYS)',
    code: `@mode kasm
; @name: Hex Blink
; @slug: hex-blink
; @description: Прямые байты опкодов через .hex

.perm ui led
.str msg "HEX BYTECODE"

.fn on_mount 0 0
  ; PUSH_I8 0, PUSH_I8 127, PUSH_I32 255, SYS 0x0020 (led.set) 3, POP
  .hex 07 00 07 7f 08 ff 00 00 00 2b 20 00 03 02
  PUSH_NIL
  RET

.fn on_draw 0 0
  PUSH_I32 0x050505
  SYS gfx.clear 1
  POP
  PUSH_STR msg
  PUSH_I8 120
  PUSH_I8 56
  PUSH_STR "md"
  PUSH_I32 0x0088ff
  PUSH_STR "center"
  SYS gfx.text 6
  POP
  PUSH_NIL
  RET

.fn on_unmount 0 0
  ; SYS led.off (0x0022) 0, POP, PUSH_NIL, RET
  .hex 2b 22 00 00 02 04 2a`,
  },
]
