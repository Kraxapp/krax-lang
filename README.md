<div align="center">

<img src="https://raw.githubusercontent.com/Kraxapp/.github/main/assets/krax-mark.svg" width="56" height="56" alt="Krax" />

# krax-lang

**Open specification, compiler, disassembler, emulator, and C++ codegen for KraxLua, KraxASM, and KBC1 bytecode.**

[![KraxFW](https://img.shields.io/badge/firmware-KraxFW-233df0?style=flat-square)](https://github.com/Kraxapp/KraxFW)
[![Docs](https://img.shields.io/badge/docs-krax.app%2Fdocs-050505?style=flat-square)](https://krax.app/docs)
[![ISA](https://img.shields.io/badge/KBC1-44%20opcodes%20%C2%B7%2086%20syscalls-1b1b1b?style=flat-square)](#architecture)
[![Deps](https://img.shields.io/badge/dependencies-zero-22cc88?style=flat-square)](#package-layout)

</div>

Single source of truth powering the on-device **`KraxVM` (`KBC1`)** runtime in [KraxFW](https://github.com/Kraxapp/KraxFW) (M5Stack Cardputer-Adv, ESP32-S3) and the browser sandbox at [krax.app/docs](https://krax.app/docs).

## Quick Example

```lua
count = 0

when select
  count += 1
end

draw
  title("Counter")
  text(count)
end
```

See [KRAXLUA.md](./KRAXLUA.md) for the full language guide (`when`/`draw`/`countdown` sugar, permissions, UTF-8 strings, widgets, and hardware APIs).

## Architecture

- **Format:** `KBC1` compact binary bytecode for add-ons up to **32 KB**
- **Opcodes:** `44` stack instructions (`0x00..0x2B`)
- **Syscalls:** `86` hardware & UI calls (`0x0001..0x006D`) with permission bitmask enforcement (`permMask`)
- **Parity:** UTF-8 codepoint `str.sub`, byte-order string comparisons, shared `isa.ts` driving both TS compiler/emulator and C++ VM header

## Package Layout

| File | Purpose |
| --- | --- |
| `isa.ts` | KBC1 binary layout, opcodes, syscalls, permission bits, CRC32 |
| `compiler.ts` | Unified entry point (`compileAddonToKbc`, `compileKasmToKbc`, `disassembleKbc`, `formatHexDump`) |
| `lua-lexer.ts` / `lua-parser.ts` / `lua-compiler.ts` | KraxLua lexer, AST parser, and bytecode compiler |
| `kasm.ts` | KraxASM + `.hex`/`.db` assembler |
| `packer.ts` / `validate.ts` / `disasm.ts` / `types.ts` | KBC1 packer, instruction validation, disassembler, and shared TypeScript types |
| `preview.ts` / `preview-memory.ts` | Headless KraxVM emulator, allocation limits, and value formatting |
| `widgets.ts` / `docs-data.ts` / `reference.ts` | UI widget snippets and documentation metadata |
| `scripts/gen-kbc-format.mjs` | Generates `KbcFormat.hpp` for `KraxFW` directly from `isa.ts` |

Run `npm test` with Node.js 22.19 or later. The regression suite checks the bundled examples, source diagnostics, VM limits, numeric semantics, and KBC1 validation without installing dependencies.

## Validation and runtime limits

The assembler, compiler, and disassembler check both sides of each reachable branch in every function. Instructions must have enough operands. Paths that merge at a nonterminal instruction must have the same stack depth. An empty `RET` returns nil. Runtime checks still apply to nested calls and recursion.

`VM_LIMITS` and the opcode table in `isa.ts` feed both the emulator and the generated board header. The operand stack holds 128 values across calls. The VM has 16 frames, 256 local slots, 16 arrays of up to 32 elements and 64 dynamic strings sharing 2 KiB. Literals refer to the constant pool. The preview releases unreachable strings and arrays under allocation pressure, including cycles. Each hook has a budget of 48,000 instructions. The display list holds 128 commands and 768 bytes of text per frame.

## C++ Header Codegen

Generate or verify `src/vm/KbcFormat.hpp` for [KraxFW](https://github.com/Kraxapp/KraxFW):

```bash
# Regenerate KbcFormat.hpp
node --experimental-strip-types scripts/gen-kbc-format.mjs --out path/to/KbcFormat.hpp

# Verify firmware header is in sync with isa.ts
node --experimental-strip-types scripts/gen-kbc-format.mjs --out path/to/KbcFormat.hpp --check
```

## Contributing

Read [AGENTS.md](./AGENTS.md) before committing or updating submodules in consuming repositories. Keep this package **zero-dependency** with no `../` imports.
