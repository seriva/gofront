# Tooling, `.d.ts` Namespaces, Embed & Templ Fixes — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #276, #282 (go-embed), #309, #310 (incremental-builds), #322 (gom-signals), #324, #325 (typed-web-fixes), #333, #338, #355. Independent of the other v2.1.0 plans; phases are independent of each other.  
**Release note:** Types declared inside a `.d.ts` `declare namespace` can now be named from Go and are checked like other declarations. `//go:embed` reports misplaced directives and invalid patterns with Go's messages, and `embed.FS.ReadFile` of a directory says so. `gofront dev` no longer serves a stale build after a same-size edit, `import ".."` resolves as a local package, and `.templ` files accept keywords inside text, CSS in `<style>`, and composite literals in `switch` cases.

---

## Goal

Fix the remaining defects in four independent subsystems: `.d.ts` namespaces, `//go:embed`, package loading and caching, and `.templ` parsing and reactivity.

**Done means:**
- Every row below matches Go (or the stated behaviour) in the test file named per task; `.templ` rows render in jsdom via `runInDom`.
- `gofront dev` incremental tests in `test/unit/compiler/package-cache.test.js` and `test/unit/cli/incremental-build.test.js` pass, incl. the same-size/same-mtime rewrite.
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `dts-namespace-scope`: namespace members are registered, package-tagged and scope their own unqualified references (`_parseNamespaceDecl` `src/dts-parser.js:647`; `parseDeclarationPackage` `:1059`, `_pkg` only on top-level types `:1066`; `addDefinitions` `src/typechecker/index.js:219`) | F64, F65, F66 | |
| **In scope: core** | Root `embed-directive-rules`: directive placement detection (`src/lexer/lexer.js:285`), pattern syntax before path resolution and Go's no-match text (`src/compiler.js:344,373`), `ReadFile` of a directory (`stdlib/embed/embed.go:39`) | F29, F30, F31, F32 | |
| **In scope: core** | Root `pkg-load-identity`: local import detection (`isLocalPath`, `src/resolver.js:34`), cache freshness keyed on `path:mtime:size` (`src/link/package-cache.js:170`), lowering reading a wrong AST field (`alwaysRunChildren`, `src/lower/bounds.js:447`, reads `node.tag`; `TypeSwitchStmt` stores `expr`, `src/parser/statements.js:388`) | F60, F61, F94 | |
| **In scope: target-specific (`js`)** | Root `templ-text-and-reactivity`: templ lexer keyword detection inside text (`_lexHtmlText`, `src/lexer/templ-lexer.js:747`), raw `<style>` bodies, Go expressions in `case` headers (`parseTemplSwitch`, `src/parser/templ.js:339`), signal detection by promoted depth (`callsSignalGet`, `src/typechecker/types.js:666` / `src/backend/js/templ.js:27`) | F63, F85, F163, F164 | |
| **Excluded: deferred** | `embed.FS.ReadDir` / `Open` | `files.ReadDir(".")` | Documented as not available (`docs/go-compatibility.md`); needs an fs.FS runtime |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01): `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + Go 1.26.11) and `.probes/specials.mjs` (`compileDir`, `runJs`/`runInDom`, `PackageCache`). F-IDs are `plans/follow-ups.md` line numbers at that commit.

### Root `dts-namespace-scope`
| Area | GoFront → want | Evidence |
|---|---|---|
| namespace type from Go (F65) | `type S struct{ A N.NPlain }`, `var l N.NList` → `Unknown type 'N.NPlain'`, `Unknown type 'N.NList'` → 0 errors | specials L65a |
| namespace type as value (F65) | `_ = N.NPlain` compiles → `N.NPlain (type) is not an expression` | specials L65b |
| unqualified ref inside namespace (F66) | `function mk(): NPlain`; `_ = N.mk()[0]` compiles (resolves to `any`) → `Cannot index type NPlain` | specials L66 |
| nested interface package identity (F64) | `parseDeclarationPackage` sets `_pkg` only on top-level `types` (`src/dts-parser.js:1066`), so `pkga.N.Foo`, `pkgb.N.Foo` and a local `interface Foo` are identical | code read |

### Root `embed-directive-rules`
| Area | GoFront → Go | Evidence |
|---|---|---|
| directive after block comment (F29) | `/* c */ //go:embed a.txt` compiles (directive dropped) → `misplaced compiler directive` | b1 L29 |
| empty pattern (F30) | `//go:embed ""` → `embed pattern escapes package directory` → `pattern : invalid pattern syntax` | b1 L30 |
| reversed class range (F32) | `[z-a].txt` → `pattern [z-a].txt matches no files` → `pattern [z-a].txt: no matching files found` (Go 1.26 does not flag the range; the ledger's "invalid pattern syntax" was wrong — only the wording differs) | b1 L32 |
| `ReadFile` of a directory (F31) | `open assets: file does not exist`, `open .: file does not exist` → `read assets: is a directory`, `read .: is a directory` | b1 L31 |

### Root `pkg-load-identity`
| Area | GoFront → want | Evidence |
|---|---|---|
| `import ".."` (F60) | `warning: cannot find types for '..', treating as any` + `'__' imported and not used` → local package (here an import cycle error, since `..` is the importer's parent `main`) | b2 L60 |
| same-size same-mtime rewrite (F61) | second `compileDir` with one `PackageCache` returns stale `"aaa"` JS → `"bbb"` | specials L61 |
| `TypeSwitchStmt` always-run children (F94) | `alwaysRunChildren` returns `[init, node.tag]` = `[init, undefined]` for type switches → `[init, expr]`, so nil-check elimination skips the switch expression | code read |

### Root `templ-text-and-reactivity`
| Area | GoFront → want | Evidence |
|---|---|---|
| keyword in text (F163) | `<p>what if x</p>`, `<p>{ name } if you want</p>`, `<p>motif x</p>` → `unclosed tag <p>` → plain text | specials L163.0–2 |
| CSS in `<style>` (F164) | `<style>.a { color: red }</style>` → `Parse error … unexpected ':'` → style text kept | specials L164 |
| composite literal in `case` (F85) | `case Box[int]{V: 1}.Get():` → `Parse error at 1:1: expected '}' (got EOF "")` → compiles | specials L85 |
| promoted `Get` field vs embedded signal (F63) | `o.Get()` where `Mid` declares field `Get` and embeds `*gom.Signal[int]` → emitted as `Effect$$gom(…o.Get()…)`, run fails `o.Get is not a function` → plain expression printing `hi` | specials L63, L63run |

---

## Approach

### 1. Architecture & Design Decisions
- **Namespaces.** `_parseNamespaceDecl` resolves unqualified type references against the namespace's own declarations first; `parseDeclarationPackage` walks namespace members to set `_pkg` and qualify keys (`N.Foo`); `addDefinitions` registers `ns.Member` type keys in `this.types` so `N.NPlain` resolves in type position and is rejected in value position by the normal type-as-value rule.
- **Embed.** The lexer records every `//go:embed` comment with whether it starts the line; a non-leading one becomes `misplaced compiler directive`. Pattern syntax is validated as Go's `embed` does (`path.Match` syntax, no empty element, no `.`/`..`, no leading/trailing `/`) before resolution, with Go's `pattern X: invalid pattern syntax`; the no-match error uses `pattern X: no matching files found`. `embed.FS.ReadFile` returns `read X: is a directory` for directory names (the manifest already lists directories).
- **Package loading.** `isLocalPath` also accepts `"."` and `".."`. The package cache key adds a content hash (cheap: files are read anyway on a miss; on a hit, hash only when `mtime`/`size` equal the cached values — a same-size same-mtime rewrite is the only case that needs it). `alwaysRunChildren` reads `node.expr` for `TypeSwitchStmt` and `node.tag` for `SwitchStmt`.
- **Templ.** `_lexHtmlText` treats `if`/`for`/`switch`/`else` as block keywords only at the start of a text line (after optional whitespace) followed by a Go expression and `{`, as templ does. `<style>` and `<script>` bodies are lexed raw until the closing tag. `case` headers are parsed by the Go expression parser over the full token run up to the `:` at brace depth 0. `callsSignalGet` resolves `Get` through `promotedFieldDepth` and treats the call as a signal read only when the shallowest `Get` is the embedded signal's method.

### 2. Invariants & Safety Bounds
- `gofront dev` warm rebuild budget unchanged on a hit (hash computed only on an mtime/size tie).
- Existing `.templ` examples in `example/templ` render identically (E2E).

### 3. Edge Cases & Error Handling
- `import "."` from `main` → import cycle error with the path, like Go's `import cycle not allowed`.
- `<p>if x { y }</p>` on one line is text in templ too (keywords start a block only at a line start).

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: `.d.ts` namespace scope (root `dts-namespace-scope`)
- [ ] Task 1.1: Unqualified references inside a namespace resolve to its members (F66)
  - Files: `src/dts-parser.js`
  - Test: `test/unit/types/dts-extends.test.js` (or a new `dts-namespaces.test.js`) — F66 `Cannot index type NPlain`
  - Done when: rejected
- [ ] Task 1.2: Namespace member types registered in the checker and package-tagged (F65, F64)
  - Files: `src/typechecker/index.js`, `src/dts-parser.js`
  - Test: same file — F65 (both forms), F64 (`takeLocal(pkga.getA())` mismatch via `parseDeclarationPackage`)
  - Done when: F65a compiles, F65b and F64 rejected

### Phase 2: `//go:embed` rules (root `embed-directive-rules`)
- [ ] Task 2.1: Misplaced directive and pattern syntax errors (F29, F30)
  - Files: `src/lexer/lexer.js`, `src/compiler.js`
  - Test: `test/unit/types/embed-check.test.js` — F29, F30 with Go's texts
  - Done when: both rejected with Go's text
- [ ] Task 2.2: Go's no-match text; `ReadFile` of a directory (F32, F31)
  - Files: `src/compiler.js`, `stdlib/embed/embed.go`
  - Test: `test/unit/compiler/embed-glob.test.js` — F32; `test/unit/compiler/embed-js.test.js` and `embed-wasm.test.js` — F31 on all targets
  - Done when: `pattern [z-a].txt: no matching files found`, `read assets: is a directory`

### Phase 3: Package loading, cache freshness and lowering fields (root `pkg-load-identity`)
- [ ] Task 3.1: `"."` and `".."` are local imports (F60)
  - Files: `src/resolver.js`
  - Test: `test/unit/compiler/imports.test.js` — F60 reports the import cycle with its path; a sibling `import ".."` from a subpackage whose parent is a non-main package resolves
  - Done when: no npm warning, Go-like errors
- [ ] Task 3.2: Content hash on mtime/size ties (F61)
  - Files: `src/link/package-cache.js`
  - Test: `test/unit/compiler/package-cache.test.js` — F61
  - Done when: second compile emits `"bbb"`; warm-hit benchmark in `test/unit/cli/incremental-build.test.js` unchanged
- [ ] Task 3.3: `alwaysRunChildren` reads `expr` for type switches (F94)
  - Files: `src/lower/bounds.js`
  - Test: `test/unit/compiler/bounds.test.js` — F94 unit assertion `[init, expr]`, plus a program whose type-switch operand dereference repeats and must keep one nil check
  - Done when: unit and program tests pass

### Phase 4: Templ text, style, case headers and signal detection (root `templ-text-and-reactivity`)
- [ ] Task 4.1: Keywords start blocks only at a line start; raw `<style>`/`<script>` bodies (F163, F164)
  - Files: `src/lexer/templ-lexer.js`
  - Test: `test/unit/compiler/templ.test.js` — three F163 forms and F164 render via `runInDom`
  - Done when: text and style preserved
- [ ] Task 4.2: `case` headers parsed by the Go expression parser (F85)
  - Files: `src/parser/templ.js`
  - Test: same file — F85 renders `a` for `View(1)`
  - Done when: compiles and renders
- [ ] Task 4.3: Signal reads detected by promoted depth (F63)
  - Files: `src/typechecker/types.js`, `src/backend/js/templ.js`
  - Test: `test/unit/compiler/templ-reactive-detect.test.js` — F63 non-reactive and prints `hi`
  - Done when: no `Effect` around `o.Get()`
