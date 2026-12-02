# Tooling, `.d.ts` Namespaces, Embed & Templ Fixes — Design Plan

**Version:** v2.1.0  
**Status:** Completed (2026-12-02)  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #276, #282 (go-embed), #309, #310 (incremental-builds), #322 (gom-signals), #324, #325 (typed-web-fixes), #333, #338, #355. Independent of the other v2.1.0 plans; phases are independent of each other. Reviewed 2026-12-01 (`/bs-plan review`): 18 sibling paths added, F63 moved to its own root (Phase 5, user decision), F61 fix set to ctime in the key (user decision).  
**Release note:** Go code can now name and convert types declared inside a `.d.ts` `declare namespace`, `//go:embed` reports misplaced directives, invalid patterns and reads of a directory with Go's messages, and a struct field now hides a promoted method of the same name as in Go. `gofront dev` no longer serves a stale build after an edit that keeps a file's size and timestamp, `import ".."` resolves as a local package, and `.templ` text may contain words like `if` or `case`, `<style>`/`<script>` bodies and composite literals in `switch` cases.

---

## Goal

Fix the remaining defects in five independent mechanisms: `.d.ts` namespace scoping, `//go:embed` rules, package loading and cache freshness, `.templ` lexing, and the method set of a struct whose field shadows a promoted method.

**Done means:**
- Every gap row below (incl. siblings) matches Go (or the stated behaviour) in the test file its task names; `.templ` rows render in jsdom via `runInDom`; Phase 5 runtime rows pass `assertOutput` on `both` and `wasm`.
- `test/unit/compiler/package-cache.test.js` covers the same-size/same-mtime rewrite of a `.go` file and of a `.d.ts` file; `test/unit/cli/incremental-build.test.js` still passes and `node test/perf/dev-rebuild.js` stays under its 35 ms gate.
- No `.templ` text input hangs the lexer: `case`/`default` text rows in `test/unit/compiler/templ.test.js` finish under the default `TEST_TIMEOUT_MS`.
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `dts-namespace-scope`: namespace members scope their own unqualified references, are package-tagged, and are registered as `ns.Member` type keys (`_parseNamespaceDecl` `src/dts-parser.js:647`; `parseDeclarationPackage` `:1059`, `_pkg` only on top-level types `:1066`; `addDefinitions` `src/typechecker/index.js:219`; type-as-value check keys on `this.types.has(\`${ns.name}.${field}\`)` `src/typechecker/expressions.js:1257`) | F64, F65, F66 + conversion, property, alias, `extends` siblings | |
| **In scope: core** | Root `embed-directive-rules`: directive placement (`skip`, `src/lexer/lexer.js:285`), pattern syntax before path resolution and Go's no-match text (`embedPatternFiles`, `src/compiler.js:363`), `ReadFile` of a directory (`stdlib/embed/embed.go:39`; manifest `names` holds files only) | F29, F30, F31, F32 + trailing-directive, `./a.txt`, `assets/` siblings | |
| **In scope: core** | Root `pkg-load-identity`: local import detection (`isLocalPath`, `src/resolver.js:34`), file freshness key `path:mtime:size` shared by every cache (`filesSignature`, `src/link/package-cache.js:171`; callers `src/compiler.js:503,515,1238-1239`, `src/link/stdlib.js:94,300,398`), lowering reading a wrong AST field (`alwaysRunChildren`, `src/lower/bounds.js:447`, reads `node.tag`; `TypeSwitchStmt` stores `expr`, `src/parser/statements.js:388`) | F60, F61, F94 + `.d.ts` rewrite sibling | |
| **In scope: target-specific (`js`)** | Root `templ-text-lexing`: keyword detection inside text (`_lexHtmlText`, `src/lexer/templ-lexer.js:747`), raw `<style>`/`<script>` bodies, `case` header scan to the first `:` regardless of nesting (`_lexTemplSwitch`, `src/lexer/templ-lexer.js:705-717`) | F85, F163, F164 + `case`/`default` hang, `for`/`switch` text, `<script>`, slice/map-literal `case` siblings | |
| **In scope: core** | Root `field-shadows-promoted-method`: Go's method set excludes a promoted method when a field of the same name is at a shallower or equal depth. `_promoteEmbeddedInto` / `_offerStructEmbed` (`src/typechecker/index.js:1384,1437`) offer only methods, so the shadowed method stays in `promotedMethods`; `pushStructEmbedStubs` (`src/lower/embedding.js:60`) then emits a stub both backends dispatch to, and `callsSignalGet` (`src/typechecker/types.js:666`) treats the call as a signal read | F63 + interface-satisfaction and `wasm` depth-0 siblings | |
| **Excluded: deferred** | `embed.FS.ReadDir` / `Open` | `files.ReadDir(".")` | Documented as not available (`docs/go-compatibility.md`); needs an fs.FS runtime |
| **Excluded: deferred** | Multi-level qualified type names from Go (`N.Inner.Deep`) | `var d N.Inner.Deep` → parse error | Not Go syntax (a qualified identifier has one dot); a nested namespace type stays reachable through a `.d.ts` alias |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01): `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + Go 1.26.11) and `.probes/specials.mjs` (`compileDir`, `runJs`/`runInDom`, `PackageCache`). F-IDs are `plans/follow-ups.md` line numbers at that commit. Review probes (2026-12-01, same commit, Go 1.26.0 at `/usr/local/go/bin/go`) are marked **R** with the input and result inline.

### Root `dts-namespace-scope`
| Area | GoFront → want | Evidence |
|---|---|---|
| namespace type from Go (F65) | `type S struct{ A N.NPlain }`, `var l N.NList`, `func f(p N.NPlain)`, `var p *N.NPlain` → `Unknown type 'N.NPlain'` / `'N.NList'` → 0 errors | specials L65a; **R** `compileDts` param/pointer forms same error |
| namespace type as value (F65) | `_ = N.NPlain` compiles → `N.NPlain (type) is not an expression` | specials L65b; **R** confirmed |
| namespace type conversion (sibling) | `x := N.mk2(); _ = N.NPlain(x)` → `Cannot call non-function type NPlain` → 0 errors | **R** |
| unqualified ref in a function result (F66) | `function mk(): NPlain`; `_ = N.mk()[0]` compiles (resolves to `any`) → `Cannot index type NPlain`. Control: `function mk2(): N.NPlain` → rejected | specials L66; **R** |
| unqualified ref in property / alias / `extends` (siblings) | `interface Holder { p: NPlain }` → `_ = N.h().p[0]`; `type L = NPlain[]` → `_ = N.l()[0][0]`; `interface Ext extends NPlain` returned unqualified → `_ = N.ext()[0]`: all compile → `Cannot index type …`. Control: `const v: NPlain` member → rejected | **R** (refs are `basic` with `alias: "NPlain"`, looked up globally by `_resolveAliasRef`, `src/typechecker/resolve.js:1806`) |
| nested interface package identity (F64) | `parseDeclarationPackage` sets `_pkg` only on top-level `types` (`src/dts-parser.js:1066`), so `pkga.N.Foo`, `pkgb.N.Foo` and a local `interface Foo` are identical | code read; **R** confirmed |

### Root `embed-directive-rules`
| Area | GoFront → Go | Evidence |
|---|---|---|
| directive after block comment (F29) | `/* c */ //go:embed a.txt` compiles (directive dropped) → `misplaced compiler directive` | b1 L29; **R** Go `6:11: misplaced compiler directive` |
| directive after code on the line (sibling) | `var s2 string //go:embed a.txt` compiles → `misplaced compiler directive` | **R** Go `6:17: misplaced compiler directive` |
| empty pattern (F30) | `//go:embed ""` → `embed pattern escapes package directory` → `pattern : invalid pattern syntax` | b1 L30; **R** |
| `./a.txt`, `assets/` (siblings) | both → `embed pattern escapes package directory` → `pattern ./a.txt: invalid pattern syntax`, `pattern assets/: invalid pattern syntax` | **R** (`embedPatternEscapes` runs before syntax validation, `src/compiler.js:367`) |
| reversed class range (F32) | `[z-a].txt` → `pattern [z-a].txt matches no files` → `pattern [z-a].txt: no matching files found` (Go 1.26 does not flag the range; the ledger's "invalid pattern syntax" was wrong — only the wording differs) | b1 L32; **R** |
| `ReadFile` of a directory (F31) | `open assets: file does not exist`, `open .: file does not exist` → `read assets: is a directory`, `read .: is a directory`; also for an intermediate directory (`//go:embed assets/x.txt` then `ReadFile("assets")`) and for the zero `embed.FS` (`ReadFile(".")`). Control: `ReadFile("assets-z.txt")` next to `assets/` → `ok` | b1 L31; **R** Go all four `read …: is a directory`. Manifest `names` holds files only (`addEmbedMatch`/`walkEmbedDir`, `src/compiler.js:334,321`) |

### Root `pkg-load-identity`
| Area | GoFront → want | Evidence |
|---|---|---|
| `import ".."` (F60) | `warning: cannot find types for '..', treating as any` + `'__' imported and not used` → local package (here an import cycle error, since `..` is the importer's parent `main`) | b2 L60; **R** |
| `import ".."` to a non-main parent (sibling) | `a/b/b.go` `import ".."` using `a.X` → `Undefined: 'a'` → resolves | **R** |
| `import "."` (sibling) | `'_' imported and not used` + npm warning → import cycle error | **R** |
| same-size same-mtime rewrite (F61) | second `compileDir` with one `PackageCache` returns stale `"aaa"` JS → `"bbb"` | specials L61; **R** `ctimeMs` differs after the rewrite |
| same-size same-mtime `.d.ts` rewrite (sibling) | `declare function f(): string;` → `…: number;` (same size, `utimesSync` back) → second compile still accepts `var s string = f()` → type error | **R** (`decl:` token uses `filesSignature`, `src/compiler.js:515`); `ctimeMs` differs |
| `TypeSwitchStmt` always-run children (F94) | `alwaysRunChildren` returns `[init, node.tag]` = `[init, undefined]` for type switches → `[init, expr]`, so nil-check elimination skips the switch expression (a missed elision, not wrong output) | code read; `alwaysRunChildren` is module-private |

### Root `templ-text-lexing`
| Area | GoFront → want | Evidence |
|---|---|---|
| keyword in text (F163) | `<p>what if x</p>`, `<p>{ name } if you want</p>`, `<p>motif x</p>` → `unclosed tag <p>` → plain text | specials L163.0–2; **R** |
| `for`/`switch` in text (siblings) | `<p>wait for it</p>`, `<p>flip the switch now</p>` → `unclosed tag <p>` → text | **R** |
| `case`/`default` in text (siblings) | `<p>in case of fire</p>`, `<p>the default value</p>` → **compiler hangs** (>15 s; `_lexHtmlText` stops at the keyword without consuming it, and nothing outside a switch does) → text | **R** `timeout 15` |
| keyword at a line start without `{` (sibling) | `<p>\n\tif you want\n</p>` → `unclosed tag <p>` → text. Controls: `if x == 1 { <b>one</b> }` on its own lines renders `<b>one</b>`; `<p>someone else</p>` renders | **R** |
| CSS in `<style>` (F164) | `<style>.a { color: red }</style>` → `Parse error … unexpected ':'` → style text kept | specials L164; **R** |
| JS in `<script>` (sibling) | `<script>if (1) { var a = 1; }</script>` → `non-boolean condition in if statement` → script text kept | **R** |
| composite literal in `case` (F85) | `case Box[int]{V: 1}.Get():` → `Parse error at 1:1: expected '}' (got EOF "")` → compiles | specials L85; **R**. Cause is the lexer (`_lexTemplSwitch` stops at the first `:`), not `parseTemplSwitch` |
| `:` nested in `case` (siblings) | `case s[1:2][0] - 1:` → `expected ']'`; `case map[string]int{"k": 1}["k"]:` → `expected '}'` → compile. Control: `case 1:` renders | **R** |

### Root `field-shadows-promoted-method`
| Area | GoFront → Go | Evidence |
|---|---|---|
| promoted `Get` field vs embedded signal (F63) | `o.Get()` where `Mid` declares field `Get` and embeds `*gom.Signal[int]` → emitted as `Effect$$gom(…o.Get()…)` → plain expression | specials L63 |
| field call one level down (F63 run, sibling without `gom`) | `type MidF struct{ Get func() string; *Inner }` (`Inner` has `Get() int`), `OuterF{MidF{…}}.Get()` → JS `of.Get is not a function` (class `OuterF` gets own `this.Get = null` plus a stub `Get()`), `wasm` invalid module → `of` | specials L63run; **R** `runProgram` js/wasm, Go prints `of` |
| field call at depth 0 (sibling) | `MidF{…}.Get()` → JS `mf` (control), `wasm` `call[0] expected type externref, found call of type i64` → `mf` | **R** |
| interface satisfaction (sibling) | `var g interface{ Get() int } = &mf` compiles → `*MidF does not implement interface{Get() int} (*MidF.Get is a field, not a method)` | **R** Go 1.26.0 |
| controls | non-func field shadowing a promoted method (`MidI{Name string; Inner}` with `Inner.Name()`): read, write, depth 1 by value and pointer → correct on js and wasm; checker types `mf.Get()` / `of.Get()` as `string` | **R** |

---

## Approach

### 1. Architecture & Design Decisions
- **Namespaces.** After `parseBody`, `_parseNamespaceDecl` rewrites every unqualified `alias` reference (function params/results, property types, `type` aliases, `extends` names) that names one of the namespace's own type members to `ns.Member`, reusing the walk of `qualifyReferences` (`src/dts-parser.js:979`) with the namespace's member names. `parseDeclarationPackage` walks namespace members to set `_pkg` (and keys `gofront/pkg.N.Foo`). `addDefinitions` registers `ns.Member` keys in `this.types` for every type member (recursively for nested namespaces), so `N.NPlain` resolves through `_visibleType` in type position, the existing `this.types.has(…)` check (`src/typechecker/expressions.js:1257`) rejects it as a value, and the call path treats `N.NPlain(x)` as a conversion like `pkg.T(x)`.
- **Embed.** The lexer records every `//go:embed` comment; one not alone on its line becomes `misplaced compiler directive` at the comment's column. `embedPatternFiles` validates syntax first, as Go's `embed` does (`path.Match` syntax, no empty pattern or element, no `.`/`..` element, no leading or trailing `/`) with `pattern X: invalid pattern syntax`, then checks escape; the no-match error becomes `pattern X: no matching files found`. `embed.FS.ReadFile` returns `read X: is a directory` when `X == "."` or some name starts with `X + "/"`. The manifest stays files-only: a second binary search for `X + "/"` finds a directory, because names like `assets-z.txt` (`-` < `/`) sort between `assets` and `assets/x.txt`.
- **Package loading.** `isLocalPath` also accepts `"."` and `".."`. `filesSignature` adds `st.ctimeMs`: `path:mtime:ctime:size` (user decision 2026-12-01). A write or `utimes` always updates ctime, so every cache that uses `filesSignature` (`.go` units, `.d.ts` and npm declaration tokens, stdlib signatures) sees same-size same-mtime rewrites at no cost on a hit; no content hashing. `alwaysRunChildren` reads `node.expr` for `TypeSwitchStmt` and `node.tag` for `SwitchStmt`.
- **Templ lexing.** `if`/`for`/`switch` start a block only as a word of their own with a `{` later on the same line outside strings (`_atBlockKeyword`); an HTML tag or comment (`HTML_TAG_START`: `<!--`, `</x`, `<x>`, `<x/>`, `<x attr`, never `n<a/2`) before the `{` makes the keyword text anywhere. After other content on its line (`_afterContent`: text, tag, `{ expr }`, a block's `{`) the keyword is also text when the `{` follows it directly and opens an expression (body not starting with newline, `<`, `@`, `}`, `case`, `default`); existing inline tests keep `x if a { … } z` and `x switch { case …: … } z` blocks (templ's line-start-only rule would break them). One scanner, `_caseHeaderColon`, finds the `:` ending a `case`/`default` header for both `_lexTemplSwitch` and the case-body check: `()`/`[]`/`{}` depth 0, skipping strings, runes and comments, continuing past a newline only where Go would not insert a semicolon (in brackets, after `,`/operator/`{`); `default` allows only whitespace and comments before `:`; an HTML tag aborts; no `:` at the switch level is `expected ':' after case`. `_atCaseHeader` accepts a header only at the case body's own level (`caseBody` tracks open non-void elements, null inside nested `if`/`for` bodies), at a line start or after a tag/expression (templ's node boundary), and inside text only on the line where the current header ends (one-line `switch n { case 1: one case 2: two }`). `_lexHtmlText` never stops at its first character, which removes the zero-progress loop. `<style>` and `<script>` bodies are lexed raw until the matching closing tag.
- **Method set.** After the embeds offer their methods, `_promoteEmbeddedInto` runs `shadowByFields`: each candidate is compared with `fieldDepth(struct, name)` (0 for a declared field, else `promotedFieldDepth`); a shallower field drops the name from the promoted method set, an equal-depth field marks it ambiguous. The result is recorded in `promotedMethods` even when empty (every candidate hidden), and `promotesMethod(struct, name)` in `types.js` is the one query every emitter asks (true/false; null only for a struct the checker computed no set for, e.g. an anonymous struct type). All three stub pushers in `src/lower/embedding.js` skip a name it rejects (`hasNoStub`), as do wasm `_findPromotedMethod`, the wasm→JS facade's `promotedMethods` (`boundary.js`, via `info.goStruct`) and fmt's `methodSetHas`. `callsSignalGet` needs no field check of its own (`declaresField` line removed); interface satisfaction reports Go's `(… is a field, not a method)` (`_fieldNotMethodCause`). Paths that walked embeds themselves follow the same rule: wasm `_emitMethodCall` skips the embed walk when `selectsField` (new in `types.js`) says the selector is a field, wasm `_findPromotedMethod` (interface dispatch / type assertions) returns null when a field of that name sits at the same or a shallower depth, and fmt's `methodSetHas` stops at such a field.

### 2. Invariants & Safety Bounds
- `gofront dev` warm rebuild stays under the `test/perf/dev-rebuild.js` gate (35 ms): the signature only gains one stat field.
- Existing `.templ` examples in `example/templ` render identically (E2E).
- Struct layout, field reads/writes and promoted methods not shadowed by a field are unchanged (Phase 5 controls).

### 3. Edge Cases & Error Handling
- `import "."` from `main` → import cycle error with the path, like Go's `import cycle not allowed`.
- `<p>if x { y }</p>` is an `if` block, as in templ (a keyword opens a block when a `{` follows on its line); `a if x { y }` stays a block but `what if <b>{ x }</b>`, `<b>a</b> for { x }` and `for <a …>` at a line start are text. `case`/`default` inside an element or nested block in a case body are text, as are `in case of fire: run` and `the default: run` mid-line in a multi-line case body; `case 2 // c` with `:` on the next line is not a header (Go ends the statement at the newline).
- A ctime change without a content change (`chmod`, `touch`) is a cache miss: a rebuild, never a stale build.
- `ReadFile("")` and names with a trailing `/` stay `open X: file does not exist` (Go's `fs.ValidPath` failure text is out of scope).

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: `.d.ts` namespace scope (root `dts-namespace-scope`)
- [x] Task 1.1: Unqualified references inside a namespace resolve to its members (F66 + siblings)
  - Files: `src/dts-parser.js`
  - Test: `test/unit/types/dts-extends.test.js` (or a new `dts-namespaces.test.js`) — F66 function result, property, `type` alias and `extends` forms each `Cannot index type …`; control `const v: NPlain` still rejected
  - Done when: all four forms rejected with the namespace member's name
- [x] Task 1.2: Namespace member types registered in the checker and package-tagged (F65, F64 + conversion)
  - Files: `src/typechecker/index.js`, `src/dts-parser.js`
  - Test: same file — F65a (struct field, `var`, param, pointer), F65b `N.NPlain (type) is not an expression`, conversion `N.NPlain(x)` compiles, F64 (`takeLocal(pkga.getA())` mismatch via `parseDeclarationPackage`)
  - Done when: F65a and conversion compile, F65b and F64 rejected

### Phase 2: `//go:embed` rules (root `embed-directive-rules`)
- [x] Task 2.1: Misplaced directive and pattern syntax errors (F29, F30 + siblings)
  - Files: `src/lexer/lexer.js`, `src/compiler.js`
  - Test: `test/unit/types/embed-check.test.js` — F29 and trailing `var s2 string //go:embed a.txt` → `misplaced compiler directive`; F30 `""`, `./a.txt`, `assets/` → `pattern X: invalid pattern syntax`; `../x` still rejected
  - Done when: each rejected with Go's text
- [x] Task 2.2: Go's no-match text; `ReadFile` of a directory (F32, F31)
  - Files: `src/compiler.js`, `stdlib/embed/embed.go`
  - Test: `test/unit/compiler/embed-glob.test.js` — F32; `test/unit/compiler/embed-js.test.js` and `embed-wasm.test.js` — F31 for `assets`, `.`, an intermediate directory (`//go:embed assets/x.txt`), the zero `embed.FS`, and control `assets-z.txt` → `ok`, on all targets
  - Done when: `pattern [z-a].txt: no matching files found`, `read assets: is a directory`, `read .: is a directory`

### Phase 3: Package loading, cache freshness and lowering fields (root `pkg-load-identity`)
- [x] Task 3.1: `"."` and `".."` are local imports (F60)
  - Files: `src/resolver.js`
  - Test: `test/unit/compiler/imports.test.js` — F60 reports the import cycle with its path; `import "."` from `main` reports the cycle; a sibling `import ".."` from `a/b` whose parent `a` is a non-main package resolves `a.X`
  - Done when: no npm warning, Go-like errors, sibling resolves
- [x] Task 3.2: `filesSignature` includes ctime (F61 + `.d.ts` sibling)
  - Files: `src/link/package-cache.js`
  - Test: `test/unit/compiler/package-cache.test.js` — F61 (`.go` rewrite, `utimesSync` back) and the `.d.ts` rewrite (`string` → `number`, same size and mtime) both rebuild
  - Done when: second compile emits `"bbb"` and the `.d.ts` case reports the type error; `node test/perf/dev-rebuild.js` under its gate
- [x] Task 3.3: `alwaysRunChildren` reads `expr` for type switches (F94)
  - Files: `src/lower/bounds.js`
  - Test: `test/unit/compiler/bounds.test.js` — a program whose type-switch operand dereferences `p` and whose case body dereferences `p` again emits one nil check for `p` (fails now with two); no export needed
  - Done when: program test passes

### Phase 4: Templ text, raw bodies and case headers (root `templ-text-lexing`)
- [x] Task 4.1: Keywords start blocks only before a `{` on their line (after text: no tag before it, no bare `{ expr }`); `case`/`default` end text only as headers at the case body's own level; raw `<style>`/`<script>` bodies (F163, F164 + siblings)
  - Files: `src/lexer/templ-lexer.js`
  - Test: `test/unit/compiler/templ.test.js` — three F163 forms, `for`/`switch`/`case`/`default` in text, `if you want` on its own line, F164 and the `<script>` body render via `runInDom`; control block `if x == 1 {` still renders `<b>one</b>`
  - Done when: text, style and script preserved; `case`/`default` rows finish (no hang)
- [x] Task 4.2: `case` headers scanned to the `:` at bracket depth 0 (F85 + siblings)
  - Files: `src/lexer/templ-lexer.js`
  - Test: same file — F85 renders `a` for `View(1)`; `case s[1:2][0] - 1:` and `case map[string]int{"k": 1}["k"]:` render; control `case 1:`
  - Done when: all compile and render

### Phase 5: A field shadows a promoted method of the same name (root `field-shadows-promoted-method`)
- [x] Task 5.1: Method set excludes promoted methods shadowed by a field (F63 detection + interface sibling)
  - Files: `src/typechecker/index.js`, `src/typechecker/types.js`, `src/typechecker/assignability.js`
  - Test: `test/unit/types/embedding.test.js` — `var g interface{ Get() int } = &mf` → `is a field, not a method`; `test/unit/compiler/templ-reactive-detect.test.js` — F63 `o.Get()` non-reactive (no `Effect$$gom` around it); existing signal-promotion detection tests unchanged
  - Done when: interface assignment rejected with Go's reason; F63 expression not reactive
- [x] Task 5.2: No embed stub for a shadowed method; field calls run on both backends (F63 run + depth-0 `wasm`)
  - Files: `src/lower/embedding.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/module-emitter.js`, `src/backend/wasm/boundary.js`, `src/lower/fmt-formatters.js`
  - Test: `test/unit/language/structs.test.js` — `assertAllTargetsOutput`: `mf.Get()` → `mf`, `OuterF{…}.Get()` → `of`, named-scalar and interface embed siblings, fmt through a hidden `String`; wasm type assertion/switch on `&mf` → no match; controls (`MidI` read/write by value and pointer) unchanged. The F63 `gom` program runs via `runInDom` in `test/unit/compiler/templ-reactive-detect.test.js` and prints `hi`
  - Done when: all print Go's output on every target
