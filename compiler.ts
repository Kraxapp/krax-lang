import { widgets } from './widgets.ts'
import { compileKasmToKbc } from './kasm.ts'
import { LuaCompiler } from './lua-compiler.ts'
import { tokenizeLua } from './lua-lexer.ts'
import { collectCalledGlobals, LuaParser, type LuaStmt } from './lua-parser.ts'
import { detectSourceMode, extractHeaderMeta, packKbcBinary } from './packer.ts'
import type { CompileOptions, CompileResult, KraxSourceMode } from './types.ts'

export type {
  CompiledFuncInfo,
  CompileOptions,
  CompileResult,
  DisassembledInstruction,
  DisassemblyResult,
  KbcHeaderInfo,
  KraxSourceMode,
} from './types.ts'
export { detectSourceMode } from './packer.ts'
export { compileKasmToKbc } from './kasm.ts'
export { disassembleKbc, formatHexDump } from './disasm.ts'

export function compileAddonToKbc(source: string, opts: CompileOptions = {}): CompileResult {
  const mode: KraxSourceMode = opts.mode && opts.mode !== 'auto' ? opts.mode : detectSourceMode(source)
  if (mode === 'kasm') {
    return compileKasmToKbc(source, opts)
  }

  const meta = extractHeaderMeta(source)
  const name = opts.name?.trim() || meta.name || opts.slug || 'KraxLua Addon'
  const slug = (opts.slug || meta.slug || 'kraxlua-addon').toLowerCase()
  const description = opts.description?.trim() ?? meta.description ?? ''

  const fail = (errors: string[]): CompileResult => ({
    ok: false, mode: 'lua', name, slug, description, errors, warnings: [],
    detectedNamespaces: [], requiredPermissions: ['ui'], unsupportedNamespaces: [],
    bannedHits: [], bytecode: null, header: null, strings: [], functions: [],
  })
  if (!source.trim()) return fail(['Lua-код пуст'])
  const lexed = tokenizeLua(source)
  if (lexed.errors.length) return fail(lexed.errors)

  const compiler = new LuaCompiler(name, description, opts.permissions)
  let res: ReturnType<LuaCompiler['compile']>
  let ast: LuaStmt[]
  try {
    ast = new LuaParser(lexed.tokens).parseProgram()
    // Walk AST call sites so comments, strings, or shadowed locals never trigger widget injection.
    const calledGlobals = collectCalledGlobals(ast)
    const userFns = new Set(
      ast.filter((st): st is Extract<LuaStmt, { kind: 'fn_decl' }> => st.kind === 'fn_decl').map((st) => st.name),
    )
    for (const [widgetName, widget] of Object.entries(widgets)) {
      if (userFns.has(widgetName) || !calledGlobals.has(widgetName)) continue
      const helper = tokenizeLua(widget.source)
      const callLine =
        lexed.tokens.find(
          (tok, i) => tok.type === 'id' && tok.val === widgetName && lexed.tokens[i + 1]?.val === '(' && lexed.tokens[i - 1]?.val !== '.',
        )?.line ?? 1
      ast.push(...new LuaParser(helper.tokens.map((t) => ({ ...t, line: callLine }))).parseProgram())
    }
    res = compiler.compile(ast)
  } catch (err) {
    if (err instanceof RangeError) return fail(['Слишком глубокая вложенность. Разбейте выражение на несколько строк с промежуточными переменными.'])
    return fail([err instanceof Error ? err.message : 'Синтаксическая ошибка KraxLua'])
  }
  const allErrors = [...res.errors]

  const packed =
    allErrors.length === 0
      ? packKbcBinary({
          flags: res.flags,
          permMask: res.permMask,
          globalCount: res.globalCount,
          strings: res.strings,
          functions: res.functions,
          fnMount: res.fnMount,
          fnTick: res.fnTick,
          fnAction: res.fnAction,
          fnDraw: res.fnDraw,
          fnUnmount: res.fnUnmount,
          initFn: res.initFn,
          code: res.code,
        })
      : { bytes: null, header: null, errors: [] }

  allErrors.push(...packed.errors)

  return {
    ok: allErrors.length === 0,
    mode: 'lua',
    name,
    slug,
    description,
    errors: allErrors,
    warnings: res.warnings,
    detectedNamespaces: res.detectedNamespaces,
    requiredPermissions: res.requiredPermissions,
    unsupportedNamespaces: res.unsupportedNamespaces,
    bannedHits: res.bannedHits,
    bytecode: packed.bytes,
    header: packed.header,
    strings: res.strings,
    functions: res.functions,
    debug: { locals: compiler.locals, lines: compiler.lines, globals: Object.fromEntries(compiler.globals) },
  }
}
