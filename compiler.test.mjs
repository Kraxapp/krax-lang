import assert from 'node:assert/strict'
import test from 'node:test'
import { compileAddonToKbc as build, disassembleKbc } from './compiler.ts'
import { PLAYGROUND_PRESETS } from './docs-data.ts'
import { OP, OPCODE_TABLE, SYSCALL_TABLE } from './isa.ts'
import { Preview } from './preview.ts'

function compile(source, opts) {
  const result = build(source, opts)
  assert.deepEqual(result.errors, [])
  assert.ok(result.ok && result.bytecode && result.header)
  const dis = disassembleKbc(result.bytecode)
  assert.deepEqual(dis.errors, [])
  assert.deepEqual(dis.header, result.header)
  assert.deepEqual(dis.strings, result.strings)
  return result
}

function run(source) {
  const vm = new Preview(compile(source))
  vm.run('mount')
  return vm
}

test('every preset builds, disassembles and executes a frame', () => {
  for (const preset of PLAYGROUND_PRESETS) {
    const vm = run(preset.code)
    vm.run('tick')
    assert.ok(vm.commands.length > 0, preset.id)
  }
  assert.ok(OPCODE_TABLE.every((op, i) => op.code === i && op.bytes >= 1))
  assert.equal(new Set(SYSCALL_TABLE.map(s => s.id)).size, SYSCALL_TABLE.length)
  assert.ok(SYSCALL_TABLE.every(s => s.minArgs <= s.maxArgs && s.maxArgs < 15))
})

test('localized diagnostics and metadata never use text inside a quoted string', () => {
  assert.match(build('a = missing').errors[0], /Строка 1: неизвестная переменная 'missing'/)
  const b = compile('x = "-- @name: Wrong"\n-- @slug: test-slug')
  assert.equal(b.name, 'KraxLua Addon')
  assert.equal(b.slug, 'test-slug')
  assert.deepEqual(compile('x=1', { name: 'Пуск', description: 'Пуск' }).strings.slice(0, 2), ['Пуск', 'Пуск'])
  for (const source of ['x="a\\0b"', 'x=1e999', 'for i=0,3,0 do end', 'function f() return 1,2 end']) {
    assert.equal(build(source).bytecode, null, source)
  }
  assert.doesNotThrow(() => build('x=1' + '+1'.repeat(8000)))
})

test('loop bounds and multiple assignment read the original values and evaluate discarded calls', () => {
  const vm = run('i=3\ns=0\nfor i=i,i+1,i-2 do s+=i end\nlocal i,b=2,i\n' +
    'function inc() s+=1 end\nlocal a=10,inc()\nstep=0\nfor k=1,5,step do s=99 end')
  assert.deepEqual(vm.globals, [2, 8, 3, 10, 0])
  const blocks = 'do local a=1 local a=a+1 end\n'.repeat(260)
  const b = compile('function on_mount()\n' + blocks + 'end')
  assert.equal(b.functions[0].localCount, 2)
  assert.ok(b.debug.locals.every(l => l.end > l.start))
})

test('hex literals use a full KBC1 word including the sign bit', () => {
  const vm = run('a=0xFFFFFFFF\nb=0x80000000 & 255\nc=0x80000000 >> 31\nd=-0x80000000\ne=-0xffffffff')
  assert.deepEqual(vm.globals, [-1, 0, 1, -2147483648, 1])
  assert.match(build('a=0x100000000').errors[0], /32 бит/)
})

test('numeric for stops on overflow or a lost float32 increment and owns its cursor', () => {
  for (const [bounds, count] of [
    ['2147483647,2147483647', 1], ['-2147483648,-2147483648,-1', 1],
    ['16777216.0,16777218,1.0', 1], ['2147483645,2147483647,2', 2],
    ['lo+1,lo,-stride', 2], ['hi-1,hi,stride', 2], ['4,1,-stride', 4], ['1,4,-stride', 0],
    ['1.0,2.0,0.5', 3], ['1,4,0xffffffff', 0], ['2,4,stride-stride', 0],
  ]) {
    const vm = run('n=0\nlo=0x80000000\nhi=2147483647\nstride=1\nfor i=' + bounds + ' do n+=1 end')
    assert.equal(vm.globals[0], count, bounds)
  }
  assert.match(build('for i=0,3,1e-50 do end').errors[0], /нулём/)
  assert.equal(run('n=0\nfor i=1,5 do if i<4 then i=0 end n+=i end').globals[0], 9)
  assert.equal(run('n=0\nfor i=1,5 do for k=1,3 do if k==2 then break end i=6 n+=i end end').globals[0], 30)
  assert.equal(run('n=0\nfor i=0,499 do n+=i end').globals[0], 124750)
})

test('KraxASM entry, forward calls, per-function labels, source lines and hook arguments', () => {
  const vm = run('// test\n.globals 3\n.entry boot\n.fn boot\nJMP done\ndone: CALL answer 0\nSTORE_G 0\nRET\n' +
    '.fn answer\ndone: PUSH_I8 42\nRET\n.fn on_tick 1\nLOAD_L 0\nSTORE_G 1\nRET\n' +
    '.fn on_action 3\nLOAD_L 1\nSTORE_G 2\nRET')
  assert.equal(vm.globals[0], 42)
  assert.ok(vm.program.debug.lines.length > 0)
  vm.clock = 700
  vm.run('tick')
  vm.action = 'char'
  vm.char = 'a'
  vm.run('action')
  assert.deepEqual(vm.globals, [42, 700, 'a'])
})

test('KraxASM rejects operands and raw bytes that cannot run on KBC1', () => {
  for (const body of [
    'LOAD_L 255', 'PUSH_STR 222', 'CALL 52 0', 'JMP 32768', 'JMP 1\nPUSH_I8 1',
    'start: NOP\nstart: RET', 'SYS ui.width 1', '.hex ff', '.hex 08 01',
    '.hex 2b 20 00 03', 'PUSH_STR "unterminated', 'NEW_ARR 33', 'PUSH_F32 Infinity',
    'PUSH_NIL 42', 'NOP 0', 'PUSH_I8 1 2', 'SYS ui.width 0 0', '.flags -1', '.flags 256',
    '.str item "a"\n.str item "b"', '.entry on_mount\n.entry on_mount', '.globals 8 9', '.hex',
    'PUSH_STR ""\n.desc "oops"',
    'JMP elsewhere\n.fn other\nelsewhere: RET',
  ]) {
    const b = build('.fn on_mount\n' + body)
    assert.equal(b.ok, false, body)
    assert.equal(b.bytecode, null, body)
  }
})

test('validate stack requirements on reachable paths, conditional joins and loop back-edges', () => {
  for (const body of [
    'POP', 'DUP', 'NEG', 'BNOT', 'NOT', 'ADD', 'PUSH_NIL\nGET_IDX', 'PUSH_TRUE\nSET_IDX',
    'NEW_ARR 3', 'CALL on_draw 1', 'SYS ui.hero 1', 'JNZ 0', '.hex 02',
    'PUSH_NIL\n'.repeat(129), 'loop: PUSH_TRUE\nJMP loop',
    'PUSH_FALSE\nJZ done\nPUSH_I8 1\ndone: NOP\nRET',
    'PUSH_FALSE\nJZ next\nPUSH_I8 1\nRET\nnext: DUP',
  ]) {
    const result = build('.fn on_draw\n' + body)
    assert.equal(result.ok, false, body)
    assert.match(result.errors.join(', '), /стек/, body)
    assert.equal(result.bytecode, null)
  }
  for (const body of [
    'JMP done\nPOP\ndone: RET', 'RET\nDUP', 'PUSH_TRUE\nJZ done\nPUSH_FALSE\ndone: RET',
    'PUSH_NIL\n'.repeat(128), 'loop: PUSH_NIL\nJNZ loop\nRET', 'JMP 0',
  ]) compile('.fn on_draw\n' + body)
  const corrupt = compile('.fn on_draw\nPUSH_NIL\nRET').bytecode.slice()
  corrupt[corrupt.length - 2] = OP.DUP
  assert.match(disassembleKbc(corrupt).errors.join(), /стек/)
})

test('corrupt KBC1 is reported, including nonzero byte offsets into buffers', () => {
  const { bytecode, header } = compile('x=10')
  const view = new Uint8Array(bytecode.length + 2).subarray(1, -1)
  view.set(bytecode)
  assert.ok(disassembleKbc(view).ok)
  for (let n = 0; n < view.length; n++) assert.equal(disassembleKbc(view.subarray(0, n)).ok, false)
  const firstFunc = 32 + header.strCount * 2
  for (const [pos, value] of [[4, 42], [16, 10], [32, 99], [firstFunc + 4, 9], [view.length - 1, 255]]) {
    const bad = view.slice()
    bad[pos] = value
    assert.equal(disassembleKbc(bad).ok, false)
  }
  const extended = new Uint8Array(view.length + 1)
  extended.set(view)
  assert.equal(disassembleKbc(extended).ok, false)
})

test('string decoding preserves a leading BOM, rejects invalid UTF-8, and bounds disassembly size', () => {
  const b = compile('x="\uFEFFПривет"')
  assert.ok(b.strings.includes('\uFEFFПривет'))
  assert.equal(build('x="\ud800"').ok, false)
  const bad = b.bytecode.slice()
  bad[32 + b.header.strCount * 2 + b.header.funcCount * 8] = 0xff
  assert.match(disassembleKbc(bad).errors.join(), /UTF-8/)
  const text = 'λ'.repeat(3000)
  const { bytecode } = compile('.str s "' + text + '"\n.fn on_draw\n' + 'PUSH_STR s\nPOP\n'.repeat(500))
  const result = disassembleKbc(bytecode)
  assert.ok(result.strings.includes(text))
  assert.ok(result.text.length < 100000)
})

test('32-bit arithmetic, logical right shift and UTF-8 indexing agree with KBC1', () => {
  const vm = run('a=-2 >> 1\nb=2147483647+1\nc=65537*65537\nd=16777216.0\ne=d+1\n' +
    'f="Ж💡A"[1]\ng=str.len("Ж💡A")\nh=str.sub("Ж💡A",1,2)\ni=tonumber("abc")\nj=tonumber("08")\n' +
    'k=math.sqrt(-1)\nl=ui.theme(8)==ui.theme("accent")')
  assert.deepEqual(vm.globals, [2147483647, -2147483648, 131073, 16777216, 16777216, '💡', 7, '💡A', null, 8, 0, true])
})

test('preview keeps only reachable arrays and strings, including cyclic references and syscall arguments', () => {
  const values = (count, value) => Array.from({ length: count }, (_, i) => 'v' + i + '=' + value).join('\n')
  assert.equal(run(values(16, '{}')).globals.length, 16)
  assert.throws(() => run(values(17, '{}')), /пул массивов/)
  assert.equal(run(values(65, '"literal"')).globals.length, 65)
  assert.equal(run(values(64, 'tostring(7)')).globals.length, 64)
  assert.throws(() => run(values(65, 'tostring(7)')), /пул строк/)
  const text = 'tostring("' + 'x'.repeat(95) + '")'
  assert.equal(run(values(21, text)).globals.length, 21)
  assert.throws(() => run(values(22, text)), /пул строк/)
  const vm = run('root={tostring(7)}\nroot[1]=root\na=nil\nfor i=0,499 do a={i,tostring(i)} end\n' +
    'b=root[1][0]\nc=a[1]\nd=tostring(root)\ne=str.sub(c .. "Ж🚀",3,2)')
  assert.deepEqual(vm.globals.slice(2), ['7', '499', '[arr:0]', 'Ж🚀'])
})

test('preview formats float32 and budgets UTF-8 bytes separately from footer and toast overlays', () => {
  const vm = run('a=tostring(1/3)\nb=tostring(10000.25)\nc=tostring(-5.123456)\n' +
    'ui.footer("12345678901234🚀")\nui.toast("OK")\n' +
    'draw\nfor i=0,127 do gfx.pixel(i,0,0) end\nend')
  assert.deepEqual(vm.globals, ['0.3333', '1e+04', '-5.123'])
  assert.equal(vm.commands.length, 130)
  assert.deepEqual(vm.commands.slice(-2), [['ui.footer', '12345678901234🚀'], ['ui.toast', 'OK', 'info']])
  vm.clock += 1800
  vm.run('tick')
  assert.equal(vm.commands.length, 129)
  const line = 'gfx.text("' + 'Ж'.repeat(47) + 'a",0,0)\n'
  assert.equal(run('draw\n' + line.repeat(8) + 'end').commands.length, 8)
  assert.throws(() => run('draw\n' + line.repeat(9) + 'end'), /лимит текста/)
})

test('preview agrees with output return types, optional arguments and LED scales', () => {
  const vm = run('a=led.set(-2,200,300)\nb=led.hsv(-120,100,100)\nc=power.keep_awake(true)\n' +
    'd=power.keep_awake(false)\ne=sys.fw()\ngfx.text(false,0.8,2,nil,nil)\nui.card(2,4,50,45,false)')
  assert.deepEqual(vm.globals, [null, null, true, false, 'preview'])
  assert.deepEqual(vm.commands, [['gfx.text', 'false', 0, 2, null, null], ['ui.card', 2, 4, 50, 45, 0]])
  assert.equal(vm.led, 'rgb(0,0,255)')
  assert.equal(run('led.hsv(0,1.0,0.5)').led, 'rgb(128,0,0)')
  assert.equal(run('led.hsv(120,255,255)').led, 'rgb(0,255,0)')
  assert.equal(run('led.set(-1,15.9,330)').led, 'rgb(0,15,255)')
  assert.equal(run('led.hsv(60,0,0)').led, run('led.off()').led)
})

test('QR never turns part of an oversized payload into a working code', () => {
  for (const [payload, ok] of [['', false], ['A'.repeat(95), true], ['2'.repeat(96), false],
    ['Я'.repeat(39), true], ['a'.repeat(79), false], ['a' + '1'.repeat(78), false]]) {
    const vm = run('ok=gfx.qr("' + payload + '",0,0,96)')
    assert.equal(vm.globals[0], ok, payload)
    assert.equal(vm.commands[0][1], ok ? payload : '')
  }
})

test('two distinct QR payloads keep their own slots across a frame', () => {
  const cmds = ['first', 'second', 'first', 'third'].map((p, i) => 'q' + i + '=gfx.qr("' + p + '",1,2,88)')
  const vm = run(cmds.join('\n'))
  assert.deepEqual(vm.globals, [true, true, true, false])
  assert.deepEqual(vm.commands.map(c => c[1]), ['first', 'second', 'first', ''])
  assert.equal(run(cmds.join('\n') + '\ngfx.clear()\nq4=gfx.qr("third",1,2,88)').globals[4], true)
})

test('four significant digits use round-to-even for exact float32 midpoints', () => {
  const values = [1.0625, 1.1875, -1.3125, 2.5625, 10.125, 11.375, -0.0078125, -75.625]
  const source = values.map((n, i) => 'x' + i + '=tostring(' + n + ')').join('\n')
  assert.deepEqual(run(source).globals, ['1.062', '1.188', '-1.312', '2.562', '10.12', '11.38', '-0.007812', '-75.62'])
})

test('tone queue is bounded, scales volume and clears on stop', () => {
  const vm = run('audio.tone(100)\naudio.tone(13000,1000,120)\naudio.tone(440,0,25)\naudio.tone(440)\nfull=audio.tone(500)')
  assert.deepEqual(vm.sounds, [[120, 80, 65], [12000, 500, 100], [440, 10, 25], [440, 80, 25]])
  assert.equal(vm.globals[0], false)
  const timed = new Preview(compile('ok=false\nfunction on_tick(t)\n ok=audio.tone(550,10)\nend'))
  timed.clock = 0xfffffffe
  timed.run('mount')
  for (let i = 0; i < 5; i++) {
    timed.run('tick')
    timed.sounds.splice(0)
    assert.equal(timed.globals[0], i < 4)
  }
  timed.clock = 8
  timed.run('tick')
  assert.equal(timed.globals[0], true)
  assert.deepEqual(run('audio.tone(440,30,8)\naudio.stop()\naudio.tone(600)').sounds, [[600, 80, 65]])
})

test('pause, step, resume and held Enter preserve state', () => {
  const vm = run('n=0\nwhen select\n n+=1\nend\ndraw\n text(n)\nend')
  vm.action = 'select'
  vm.breakpoint = 3
  vm.run('action')
  assert.ok(vm.paused)
  vm.run('resume', true)
  assert.equal(vm.line, 6)
  vm.run('resume')
  vm.repeat = true
  vm.run('action')
  assert.equal(vm.globals[0], 1)
  assert.equal(vm.commands[0][1], '1')
})

test('countdown restarts immediately and survives the signed millisecond rollover', () => {
  const vm = run('timer=countdown(2)\nwhen select\n timer.toggle()\nend\ndraw\n text(timer.time)\nend')
  vm.clock = 0x7ffffff0
  vm.action = 'select'
  vm.run('action')
  vm.clock += 2100
  vm.run('tick')
  assert.equal(vm.commands[0][1], '0')
  vm.run('action')
  assert.equal(vm.commands[0][1], '2')
})

test('all calls share the board stack and local budgets; a fault stops the frame', () => {
  const stack = '.fn on_draw\n' + 'PUSH_NIL\n'.repeat(127) + 'CALL helper 0\n.fn helper\nPUSH_TRUE\nPUSH_TRUE\nRET'
  const locals = '.fn on_draw 0 200\nCALL helper 0\n.fn helper 0 57\nRET'
  for (const source of [stack, locals, 'draw\n while true do end\nend', 'draw\nfor i=0,128 do gfx.pixel(i,0,0) end\nend']) {
    const vm = new Preview(compile(source))
    assert.throws(() => vm.run('mount'))
    assert.ok(vm.stopped)
    assert.deepEqual(vm.frames, [])
  }
  assert.equal(run('.fn on_draw\nPUSH_NIL\nHALT\nPUSH_TRUE\nSTORE_G 0').globals[0], undefined)
  assert.equal(OP.HALT, 1)
})

test('stored values preserve the last accepted write when limits are reached', () => {
  const vm = run('for i=1,64 do save(tostring(i),i) end\nok=save("new",1)\nupdated=save("5",99)\n' +
    'bad=save("5","' + 'Ж'.repeat(48) + '")\ns=loadValue("5")')
  assert.deepEqual(vm.globals, [false, true, false, '99'])
  assert.equal(vm.storage.size, 64)
})
