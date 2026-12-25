# AGENTS.md — krax-lang Rules

- **`Kraxapp/krax-lang` is PUBLIC** and serves as the single source of truth for KraxLua, KraxASM, the KBC1 ISA, compiler, disassembler, preview emulator, and C++ header codegen (`scripts/gen-kbc-format.mjs`).
- Keep this package **zero-dependency** with **zero `../` parent imports**. Never reference private `Kraxapp/krax` code, internals, or secrets.
- This repo is mounted as a git submodule in:
  - `Kraxapp/KraxFW` → `lang/`
  - `Kraxapp/krax` → `shared/kraxvm/`
- **Always push `krax-lang` to `origin/main` first** before bumping submodule pointers in `KraxFW` or `krax`.
- After editing `isa.ts`, regenerate `src/vm/KbcFormat.hpp` in `KraxFW`:
  ```powershell
  node --experimental-strip-types scripts/gen-kbc-format.mjs --out ../src/vm/KbcFormat.hpp
  ```
- Verify parity with `npm --prefix ../krax run check` (when inside the full workspace).
- Do not force-push `main` or rewrite published history.
