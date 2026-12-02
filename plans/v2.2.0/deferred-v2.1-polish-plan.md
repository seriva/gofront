# Deferred v2.1.0 Polish & Local Generics — Idea Seed

**Version:** v2.2.0  
**Status:** Idea (deferred from v2.1.0 on 2026-12-02; expand with `/bs-plan` after v2.2.0 architecture hardening)

---

## Goal

Collect the cosmetic wording items and non-essential new language features deferred out of `v2.1.0` so `plans/v2.1.0/` stays focused on real correctness fixes and nothing gets lost.

## Candidate Items

1. **WASM panic text parity** *(deferred from [wasm-backend-fixes-plan.md](../v2.1.0/wasm-backend-fixes-plan.md) Tasks 4.1–4.2)*
   - `makeslice`: report `len out of range` when an unallocatable cap meets an out-of-range len (F53, S-wb16).
   - Float/complex panic text: format with Go's `'g'` precision (`str_from_f64` with `bits` argument; F54, S-wb13–S-wb15).
   - Uncomparable dynamic type in `any == any` panic on `wasm`: include the type name (`runtime error: comparing uncomparable type []int`).

2. **Runtime `%T` & nil-interface assertion wording** *(deferred from [type-names-fmt-json-plan.md](../v2.1.0/type-names-fmt-json-plan.md) Phase 1)*
   - Move `goTypeName` to `src/lower/go-type-name.js` and have `FmtGen.typeName` and `JsonCodecGen.refl` delegate to it.
   - Spell local types from their recorded declared name (`_declName`) and re-exported internal stdlib types by public name (`json.Number`).
   - Nil operand asserted to any interface target panics with `interface is nil, not T`.

3. **New Go generic features** *(deferred from [checker-generics-and-scopes-plan.md](../v2.1.0/checker-generics-and-scopes-plan.md) Tasks 5.3–5.4 and `plans/follow-ups.md`)*
   - Go 1.26 function-local generic types (checker + `fmt`/`%T` + `wasm` function-scoped monomorphisation).
   - Go 1.21+ reverse generic function inference (`func Id[T any](x T) T; apply(Id)` inferred from `func(int) int` parameter type).
