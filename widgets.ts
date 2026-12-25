// Helpers are included only when referenced. A user function with the same name wins.
export const widgets = {
  menu: {
    signature: 'menu(items, selected)',
    help: 'Меню. Задайте навигацию в when up и when down, а подтверждение в when select. Передайте массив и индекс с нуля.',
    source: `function menu(items, selected)
      local first = math.max(0, selected - 3)
      for i = 0, 3 do
        local n = first + i
        if items[n] == nil then break end
        local y = 4 + i * 25
        if n == selected then gfx.fill_rect(4,y,232,23,0x0088ff) end
        gfx.text(items[n],10,y+4,1,0xffffff)
      end
    end`,
  },
  list: {
    signature: 'list(items, offset)',
    help: 'Показывает четыре строки списка с указанного индекса. Первый элемент имеет индекс 0.',
    source: `function list(items, offset)
      for i = 0, 3 do
        if items[offset+i] == nil then break end
        gfx.text(items[offset+i],8,6+i*25,1,0xffffff)
      end
    end`,
  },
  button: {
    signature: 'button(label, selected)',
    help: 'Кнопка внизу экрана. Передайте true для выделения. Действие задайте через when select.',
    source: `function button(label, selected)
      local color = 0x242424
      if selected then color = 0x0088ff end
      gfx.fill_rect(6,76,228,27,color)
      gfx.text(label,14,82,1,0xffffff)
    end`,
  },
  graph: {
    signature: 'graph(values)',
    help: 'Линейный график от 2 до 32 значений в диапазоне 0–100.',
    source: `function graph(values)
      local count = 0
      while count < 32 and values[count] ~= nil do count += 1 end
      if count < 2 then return end
      local dx = 226 / (count-1)
      for i = 1, count-1 do
        local y1 = 98-math.min(100, math.max(0,values[i-1]))*0.8
        local y2 = 98-math.min(100, math.max(0,values[i]))*0.8
        gfx.line(6+(i-1)*dx,y1,6+i*dx,y2,0x0088ff)
      end
    end`,
  },
  animate: {
    signature: 'animate(period_ms)',
    help: 'Плавное повторение от 0 до 100 и обратно. Укажите длительность цикла в миллисекундах.',
    source: `function animate(period_ms)
      local phase = (sys.millis() % period_ms) / period_ms
      return 100 - math.abs(phase*200 - 100)
    end`,
  },
}
