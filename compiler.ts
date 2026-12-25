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

  if (!source.trim()) {
    return {
      ok: false,
      mode: 'lua',
      name,
      slug,
      description,
      errors: ['Lua-код пуст'],
      warnings: [],
      detectedNamespaces: [],
      requiredPermissions: ['ui'],
      unsupportedNamespaces: [],
      bannedHits: [],
      bytecode: null,
      header: null,
      strings: [],
      functions: [],
    }
  }

  const lexed = tokenizeLua(source)
  if (lexed.errors.length > 0) {
    return {
      ok: false,
      mode: 'lua',
      name,
      slug,
      description,
      errors: lexed.errors,
      warnings: [],
      detectedNamespaces: [],
      requiredPermissions: ['ui'],
      unsupportedNamespaces: [],
      bannedHits: [],
      bytecode: null,
      header: null,
      strings: [],
      functions: [],
    }
  }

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
  } catch (err) {
    return {
      ok: false,
      mode: 'lua',
      name,
      slug,
      description,
      errors: [err instanceof Error ? err.message : 'Синтаксическая ошибка KraxLua'],
      warnings: [],
      detectedNamespaces: [],
      requiredPermissions: ['ui'],
      unsupportedNamespaces: [],
      bannedHits: [],
      bytecode: null,
      header: null,
      strings: [],
      functions: [],
    }
  }

  const compiler = new LuaCompiler(name, description, opts.permissions)
  const res = compiler.compile(ast)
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
