# krax-lang

Open specification, compiler, disassembler, and emulator for **KraxLua**, **KraxASM**, and the **KBC1** bytecode format used by [KraxFW](https://github.com/AmnesiaCode888/KraxFW) on M5Stack Cardputer-Adv (ESP32-S3).

## Contents

- `isa.ts` — KBC1 binary layout, opcodes (`0x00..0x2B`), syscalls (`0x0001..0x006D`), permission bits, CRC32.
- `compiler.ts` — unified entry point (`compileAddonToKbc`, `compileKasmToKbc`, `disassembleKbc`, `formatHexDump`).
- `lua-lexer.ts`, `lua-parser.ts`, `lua-compiler.ts` — KraxLua lexer, AST parser (with `when`/`draw`/`countdown` sugar), and bytecode compiler.
- `kasm.ts` — KraxASM + `.hex`/`.db` assembler.
- `packer.ts`, `disasm.ts`, `types.ts` — KBC1 binary packer, disassembler, and shared TypeScript types.
- `preview.ts` — browser/Node headless KraxVM emulator with `permMask` enforcement and UTF-8 parity.
- `widgets.ts`, `docs-data.ts`, `reference.ts` — UI widget snippets and documentation data.
- `scripts/gen-kbc-format.mjs` — generates `KbcFormat.hpp` for KraxFW directly from `isa.ts`:
  ```bash
  node --experimental-strip-types scripts/gen-kbc-format.mjs --out path/to/KbcFormat.hpp
  node --experimental-strip-types scripts/gen-kbc-format.mjs --out path/to/KbcFormat.hpp --check
  ```

See [KRAXLUA.md](./KRAXLUA.md) for the language guide.