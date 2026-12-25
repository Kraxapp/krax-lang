import { widgets } from './widgets.ts'
import {
  KRAXLUA_LANGUAGE_DOCS,
  KRAXVM_SYSCALLS,
  LIFECYCLE_HOOK_DOCS,
  PLAYGROUND_PRESETS,
} from './docs-data.ts'

export const edition = 'KBC1 / KraxLua 1'
function article(id: string, title: string, body: string, keywords = '', example = '') {
  return {
    id,
    title,
    body,
    keywords,
    example,
    edition,
    url: 'https://krax.app/docs?topic=' + encodeURIComponent(id),
  }
}
export const topics = [
  ...Object.entries(widgets).map(([name, w]) => article(name, w.signature, w.help)),
  ...[
    ['card(title, body?)', 'Карточка с заголовком и описанием · ui'],
    ['footer(label)', 'Подсказка в нижней части экрана · ui'],
    ['title(label)', 'Заголовок вверху экрана'],
    ['text(value)', 'Текст или число под заголовком'],
    ['progress(percent)', 'Индикатор от 0 до 100'],
    ['battery()', 'Заряд батареи, % · hw.power'],
    ['beep(hz?, ms?)', 'Сигнал динамика · hw.audio'],
    ['led(color)', 'Светодиод green, red, blue, off или три канала RGB · hw.led'],
    ['notify(message)', 'Всплывающее уведомление'],
    ['save(key, value)', 'Сохранение значения в LittleFS · storage'],
    ['loadValue(key, fallback)', 'Чтение сохранённой строки. Для чисел используйте tonumber · storage'],
    ['pitch()', 'Наклон вперёд и назад в градусах · hw.imu'],
    ['roll()', 'Боковой наклон в градусах · hw.imu'],
    [
      'countdown(seconds)',
      'Таймер на 1–86400 секунд. timer.toggle() меняет состояние, timer.time и timer.percent показывают остаток и прогресс. Для завершения используйте when timer.done.',
    ],
  ].map(([signature, help]) => article(signature.split('(')[0], signature, help)),
  article(
    'when',
    'when select',
    'Обрабатывает Enter и пробел. Доступны up, down, left, right, action, back, char. Завершите блок словом end.',
    'событие',
    'when select\n  beep()\nend',
  ),
  article(
    'draw',
    'draw',
    'Блок отрисовки. Можно сочетать с обычными функциями. Доступны title, text, progress, card и footer.',
    'экран',
    'draw\n  title("Батарея")\n  text(battery())\n  progress(battery())\nend',
  ),
  ...LIFECYCLE_HOOK_DOCS.map((h) =>
    article(
      h.name.split(' ')[0],
      h.signature,
      h.whenCalled + ' ' + h.notes,
      h.name === 'on_action' ? 'enter ввод кнопка клавиша пробел нажатие обработать select' : '',
      h.example,
    ),
  ),
  ...PLAYGROUND_PRESETS.map((p) =>
    article(
      p.id,
      p.label,
      p.description,
      p.id === 'lua-counter'
        ? 'счетчик сохранить число запомнить после закрытия сохранение counter store'
        : '',
      p.code,
    ),
  ),
  ...KRAXLUA_LANGUAGE_DOCS.map((l, i) =>
    article('language-' + i, l.title, l.syntax + ' — ' + l.details, '', l.example),
  ),
  ...KRAXVM_SYSCALLS.map((s) =>
    article(
      s.name,
      s.signature,
      s.description + ' · ' + s.returns + ' · ' + s.addonPerm,
      [s.namespace, ...(s.aliases ?? []), '0x' + s.id.toString(16).padStart(4, '0')].join(' '),
    ),
  ),
]
const normalize = (s: string) => s.toLowerCase().replaceAll('ё', 'е').trim()
export function searchDocs(query: string) {
  const q = normalize(query)
  const words = q
    .split(/[^а-яa-z0-9._]+/)
    .filter((w) => w.length > 1 && !['как', 'что', 'для', 'мне', 'это', 'the', 'to', 'how'].includes(w))
    .slice(0, 12)
  if (!q) return []
  return topics
    .map((t) => {
      const title = normalize(t.title),
        keys = normalize(t.keywords).split(' '),
        body = normalize(t.body)
      const score =
        t.id === q
          ? 10000
          : words.reduce(
              (n, w) => n + (keys.includes(w) ? 20 : title.includes(w) ? 10 : body.includes(w) ? 2 : 0),
              0,
            )
      return { t, score }
    })
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map((x) => x.t)
}
export function markdown(t: (typeof topics)[number]) {
  return ['# ' + t.title, edition, t.body, t.example ? '~~~\n' + t.example + '\n~~~' : '', t.url]
    .filter(Boolean)
    .join('\n\n')
}
