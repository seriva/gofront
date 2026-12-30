# GoFront
[![npm version](https://img.shields.io/npm/v/gofront.svg)](https://www.npmjs.com/package/gofront) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)


> Go syntax and type safety, compiling to a seamless hybrid of JavaScript (ES modules) and WebAssembly (WasmGC).

## About

Go for the backend: simple, type-safe, no nonsense. JavaScript for the frontend: runs
everywhere, no setup. The problem is JavaScript's loose typing — and TypeScript never
quite felt like home either.

So I built GoFront. Go syntax and type safety, compiling to a **seamless hybrid of
JavaScript (ES modules) and WebAssembly (WasmGC)**. One language across the entire
stack, no runtime, no framework, no tsconfig.json.

### Why Hybrid?

Traditional web architectures force a painful choice:
- **Pure JavaScript:** Excellent DOM ergonomics and dynamic UI, but plagued by IEEE-754 float quirks, JIT deoptimizations, and garbage-collection micro-stutters during heavy compute.
- **Pure WebAssembly:** Predictable, high-performance execution for tight loops and math, but manipulating the DOM across host calls is notoriously slow, awkward, and requires heavy glue-code runtimes.

**GoFront gives you the best of both worlds in a single codebase:**
- **UI and DOM stay in JavaScript:** `.templ`, `gom`, event listeners, and browser APIs compile to native ES modules with zero-cost DOM access.
- **Compute runs in WebAssembly:** Simulation, physics, collision detection, and tight math loops compile to WasmGC with true integers, real `float32`, and near-zero memory churn.
- **The compiler owns the boundary:** It sees both sides and generates all the glue automatically. You write standard Go imports (`import "./physics"`) and the compiler handles the rest.

Probably not useful. Definitely fun to build.

```go
// physics/sim.go — compiled to WebAssembly (WasmGC)
//gofront:target wasm
package physics

type Body struct {
    X, Y, VX, VY float32
}

func Step(b *Body, dt float32) {
    b.X += b.VX * dt
    b.Y += b.VY * dt
}
```

```go
// main.go — compiled to clean JavaScript (ES module)
//gofront:target js
package main

import (
    "./physics"
    "gom"
)

var body = physics.Body{X: 0, Y: 0, VX: 10, VY: 5}

func onTick() {
    physics.Step(&body, 0.016) // calls directly into WasmGC with zero manual glue code
    render()
}
```

With built-in support for declarative DOM rendering via the [`gom`](https://www.gomponents.com) standard library, JSX-like [`.templ`](https://templ.guide/) files, and seamless integration with external JavaScript libraries through TypeScript definition files (`.d.ts`), GoFront is designed specifically as a frontend development target. Build complex, reactive user interfaces entirely in Go.

```go
package main

import "gofront/dom"

type Todo struct {
    id   int
    text string
    done bool
}

var todos []Todo

func addTodo(text string) {
    todos = append(todos, Todo{id: len(todos), text: text, done: false})
    render()
}

func main() {
    btn := document.getElementById("add-btn")
    btn.addEventListener("click", func() {
        input := document.getElementById("input").(dom.HTMLInputElement)
        addTodo(input.value)
    })
}
```

Compiles to clean, readable JavaScript and WebAssembly — no runtime, no framework.

GoFront source files use the `.go` extension so editors automatically apply Go syntax
highlighting, bracket matching, and indentation rules without any extra configuration.

---

## Install & Quick Start

```sh
npm install -g gofront
mkdir my-app && cd my-app
gofront init
gofront dev
```

Then open `http://localhost:3000` — the page live-reloads on every save.

Requires Node.js 22.13+; building WebAssembly packages needs Node.js 25+, and running them needs Node.js 25+ or a modern browser with WasmGC and exception handling.

---

## Examples

There are six example apps. Four implement the same todo app to show different aspects
of GoFront; the fifth is a WebGL2 3D showcase demonstrating typed graphics APIs and
zero-allocation rendering; the sixth is a hybrid JS + WasmGC particle simulation
communicating across the boundary via zero-copy `gofront/shared` buffers.

### Simple (vanilla DOM)

The default example. Zero dependencies, clean 1:1 compiled JS output. Showcases GoFront's
core language features with straightforward DOM manipulation.

```
example/simple/
  src/
    types.go      ← Todo struct · FilterAll/Active/Completed iota · Priority iota
    store.go      ← state as plain variables · add/toggle/remove/clear · visibleTodos()
                     · stats() with named returns · defer/recover · async persistence
    render.go     ← render() updates DOM via innerHTML · renderTodo() · renderFilterBar()
    styles.go     ← injectStyles() creates <style> element with all CSS
    main.go       ← createApp() builds DOM shell · setupEvents() · event delegation
    utils/
      utils.go    ← Plural() · generic Filter — cross-package import demo
    browser.d.ts  ← minimal external type declarations (sleep)
  index.html      ← bare HTML shell, loads app.js as ES module
  app.js          ← generated output
```

### Preact (components, hooks + d.ts tuples)

Same app rebuilt with [Preact](https://preactjs.com), using function components and hooks (`useState`, `useEffect`). Demonstrates how GoFront integrates with external JS libraries via `.d.ts` type declarations — TypeScript tuple return signatures (`[T, (v: T) => void]`) map directly to Go multi-value returns, allowing idiomatic Go hook destructuring:

```go
func TodoItem(p TodoItemProps) VNode {
    editing, setEditing := useState(false)
    return h("li", map[string]any{"class": itemClass(p.Todo, editing)}, ...)
}
```

```
example/preact/
  src/
    types.go      ← Todo, Stats, and props structs
    components.go ← TodoItem, Header, InputRow, Footer, StatsBar Preact components
    main.go       ← App root component, async storage load, save, drag-and-drop
    utils/
      utils.go    ← Plural() · generic Filter
    preact.d.ts   ← VNode · h · render · useState · useEffect · useRef · sleep
  vendor.js       ← bundled Preact & Preact hooks
  index.html      ← loads vendor.js, imports app.js
  app.js          ← generated output
```

The preact example covers:

| Category | Features used |
|---|---|
| Hyperscript | `h(type, props, ...children)` with variadic and array children |
| Function components | Pure function components with Go struct props |
| Hooks | `useState` with tuple destructuring (`state, setState := useState(init)`), `useEffect` |
| Tuples | Multi-value returns from TypeScript `.d.ts` tuple types |
| Vendoring | Bundled subpath packages (`preact/hooks`) with named global exports |
| Typed persistence | `encoding/json` `Marshal`/`Unmarshal` of `[]Todo` to `localStorage`, driven by struct tags |

### templ (template files + direct DOM codegen)

Same todo app using GoFront's `.templ` file format — a JSX-like syntax embedded directly
in `.go` packages. `templ` declarations compile to direct `document.createElement` calls
with no intermediate representation, producing `{Mount(p){}}` objects that are fully
compatible with the `gom.Node` interface.

```
example/templ/
  src/
    render.templ  ← UI as templ declarations: TodoItem, TodoList, Header, SyncStatus (signals), InputRow, StatsBar, AppView, …
    render.go     ← helper functions (todoItemClass, filterLabel, …) + render() entry point
    types.go      ← Todo struct, filter/priority constants
    store.go      ← state, mutations, gom.NewSignal sync status, localStorage persistence
    styles.go     ← appStyles() CSS string
    main.go       ← typed DOM event setup, entry point
    browser.d.ts  ← minimal external type declaration (sleep)
    utils/        ← Filter[T], Plural, HasText
  app.js          ← generated output
  index.html      ← HTML shell
```

`.templ` syntax at a glance:

```go
css cardStyle() {
    background: #ffffff;
    border-radius: 8px;
    box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
}

templ TodoItem(t Todo) {
    <li class={ todoItemClass(t) } draggable="true" data-id={ t.id }>
        <input type="checkbox" checked?={ t.done }/>
        <span class="todo-text">{ t.text }</span>
        if t.isUrgent() {
            <span class="badge">urgent</span>
        }
    </li>
}

templ AppView() {
    <div class={ cardStyle() }>
        @Header(highCount())
        @TodoList(visibleTodos())
    </div>
}
```

Key syntax features:
- `css Name() { ... }` — scoped CSS declarations (templ.guide spec); compiles to a deterministic scoped class name (`gfc_<name>_<hash>`) and injects styles automatically into `<head>`
- `{ expr }` — interpolate any Go expression (strings auto-cast, others use `String()`)
- `attr={ expr }` — dynamic attribute value (expression)
- `attr?={ expr }` — boolean attribute (present/absent based on truthiness)
- `@Component(args)` — call another templ component and mount it as a child
- `if cond { } else if cond { } else { }` — conditional rendering (arbitrary depth)
- `for _, v := range slice { }` — loop rendering inside template bodies
- Go expressions in template bodies are type-checked like the rest of the package
- `switch expr { case v: ... default: ... }` — switch rendering inside template bodies
- `{ sig.Get() }`, `{ sig }`, `class={ sig }`, `disabled?={ boolSig }` — text and attributes that read a
  `gom.Signal` or `gom.Computed` update in place when the signal is `Set`, with no re-render
  (see [Signals in `.templ`](docs/compilation-mapping.md#signals-in-templ))
- `@templ.Raw(htmlStr)` — inject raw/trusted HTML (uses `insertAdjacentHTML`)
- `ref="name"` — capture the element at mount time into an optional `refs map[string]any`
  passed as `gom.Mount("#app", AppView(), refs)`; no `querySelector` needed afterwards
- Components are called like regular functions (`AppView()`, `TodoItem(t)`) and return
  a `gom.Node`-compatible object, so `gom.Mount("#app", AppView())` works directly.

### gom (stdlib component library + todo app)

Browser-native declarative DOM components inspired by
[gomponents](https://www.gomponents.com). `gom` is a **built-in stdlib package** — no
import path needed, available in every GoFront program just like `fmt` or `strings`. It
uses **methods on named non-struct types** so that plain functions and slices can satisfy
the `Node` interface without any struct boilerplate.

```
example/gom/
  src/
    types.go  ← Todo struct, filter/priority constants
    store.go  ← state, mutations, localStorage persistence
    render.go ← gom node builders (pure node tree, no innerHTML)
    styles.go ← appStyles() CSS string
    main.go   ← event setup, submitInput, entry point
    utils/    ← Filter[T], Plural, HasText
  app.js      ← generated output
  index.html  ← HTML shell
```

Key types and functions (all accessed as `gom.*`, no import needed):
- `gom.Node` — interface with a single `Mount(parent any, refs any)` method
- `gom.NodeFunc` — `type NodeFunc func(parent any)` with `Mount` method; any function becomes a `Node`
- `gom.Group` — `type Group []Node` with `Mount` method; composes children in order
- `gom.El(tag, children...)` — creates an element node
- `gom.Text(s)` — creates a text node
- `gom.Attr(name, val)` — generic attribute node; named shortcuts: `gom.Class`, `gom.Href`, `gom.Type`, etc.
- `gom.If(cond, node)` — conditionally renders a node
- `gom.Map(slice, fn)` — maps a slice to a `Group` of nodes
- `gom.Style(css)` — returns a `Node` that injects a `<style>` element; styles are part of the node tree
- `gom.Mount(selector, n)` — mounts a node into the DOM, replacing the element's content
- `gom.MountTo(selector, n)` — appends a node without clearing; used to inject styles into `<head>`
- HTML element helpers: `gom.Div`, `gom.Span`, `gom.Button`, `gom.Input`, `gom.Ul`, `gom.Li`, … (full HTML element set)

### Features demonstrated

The simple and preact examples cover: structs & methods, iota constants, named return
values, closures, slices, `for range`, `switch`, cross-package imports, multi-file
same-package compilation, `async`/`await`, `defer`/`recover`, localStorage persistence,
DOM APIs, and generic utility functions (`Filter[T]`).

The preact example additionally demonstrates: external `.d.ts` type imports,
TypeScript tuple return mapping to Go multi-value returns (`state, setState := useState(...)`),
Preact function components with field-only struct props, hooks-driven reactive rendering,
and npm dependency vendoring (`preact`, `preact/hooks`).

The gom example additionally demonstrates: **the `gom` built-in stdlib package**,
reactive signals (`gom.NewSignal`, `gom.NewComputed`, `gom.Effect`) for in-place status
updates, `encoding/json` persistence, `//go:embed styles.css`, styles as nodes
(`gom.Style` + `gom.MountTo`), `gom.Map` for list rendering, external `package utils_test`
tests with `Example` functions, and full feature parity with the other examples.

The templ example additionally demonstrates: **`.templ` file compilation**, template
components with parameters, scoped `css` declarations (`css Name() { ... }`), `{ expr }` interpolation,
`gom.NewSignal` and `gom.NewComputed` reactive bindings (`class={ syncClass }`, `disabled?={ saving }`),
`encoding/json` persistence, `//go:embed styles.css`, `@Component()` calls inside templates,
`if / else if / else` chains, `switch` blocks, `for range` loops, and `@templ.Raw()`.

### WebGL2 (3D showcase)

A 3D rotating colored cube rendered with WebGL2 shaders embedded via `//go:embed *.glsl`
into an `embed.FS`. Demonstrates GoFront's static WebGL2 typings, `Float32Array` /
`Uint16Array` slice mapping, zero-allocation `for range` loops, and continuous
`requestAnimationFrame` rendering — all with zero per-frame heap allocations.

```
example/webgl/
  src/
    main.go       ← mat4 math, vertex/index buffers, render loop, //go:embed *.glsl (embed.FS)
    vertex.glsl   ← vertex shader embedded at compile time
    fragment.glsl ← fragment shader embedded at compile time
  app.js          ← generated output
  index.html      ← canvas element
```

### WebGPU (WGSL showcase)

A rotating WGSL triangle rendered with GoFront's typed `gofront/webgpu` package and an
embedded `shader.wgsl`. Demonstrates `navigator.gpu`, typed WebGPU descriptor slices
(`[]webgpu.ColorTargetState`, `[]webgpu.BindGroupEntry`, `[]webgpu.RenderPassColorAttachment`,
`[]webgpu.CommandBuffer`), uniform buffers, and `//go:embed`.

```
example/webgpu/
  src/
    main.go     ← typed gofront/webgpu pipeline, uniform buffer, render loop
    shader.wgsl ← WGSL vertex/fragment shader embedded via //go:embed
  app.js        ← generated output
  index.html    ← canvas + status bar
```

### Hybrid (JS + WasmGC particle simulation)

A particle simulation stepped inside a `wasm` package (`sim`) and rendered to a 2D canvas
from JavaScript (`gofront/dom` + `gofront/canvas`) through a zero-copy `gofront/shared`
`Float32` buffer, paired with `.templ` UI controls and a `gom.Signal` FPS readout.

```
example/hybrid/
  src/
    controls.templ ← UI controls (particle count, pause/resume, reset, signal-bound FPS)
    main.go        ← typed 2D canvas loop reading sim.Positions + DOM event wiring
    sim/
      config.json  ← default physics config embedded via //go:embed in wasm
      sim.go       ← //gofront:target wasm · SIMD particle physics & shared.NewFloat32 buffers
  app.js           ← generated JS bundle + boundary facade
  app.wasm         ← generated WasmGC module
  index.html       ← canvas + controls shell
```

### Build and run

The examples are not committed pre-built. Build them once, then serve an example's
directory and open it in a browser:

```sh
npm run build             # compile all example applications
npx serve example/simple  # then open the printed address
```

`example/preact/vendor.js` is the exception: it is committed, and
`node src/index.js prep example/preact` regenerates it.

---

## The Hybrid Architecture: JS + WasmGC

GoFront apps can run **partly as JavaScript and partly as WebAssembly (WasmGC)**, chosen per package:

```
                     GoFront Source Code
     ┌───────────────────────┬───────────────────────┐
     │  //gofront:target js  │ //gofront:target wasm │
     │  UI, DOM, WebGL, Game │ Collision, Raycasting │
     └───────────┬───────────┴───────────┬───────────┘
                 │                       │
                 │   GoFront Compiler    │
                 ▼                       ▼
           ┌───────────┐           ┌───────────┐
           │  app.js   │ ◄───────► │ app.wasm  │
           └─────┬─────┘  Boundary └─────┬─────┘
                 │         Facade        │
                 ▼                       ▼
            DOM & Browser          Tight Loops & Math
          Dynamic & Ergonomic      Predictable & Fast
```

### Package Targets

Each package declares its target at the top of any of its source files (before the `package` clause):

```go
//gofront:target wasm     // compiled to WebAssembly only
//gofront:target both     // compiled to both JS and WASM; each side uses its own copy
package physics           // no directive = js (default)
```

| Target | Compiled to | May import | Best for |
|---|---|---|---|
| `js` (default) | JavaScript ES module | anything | DOM manipulation, UI components (`gom`, `.templ`), browser APIs, `async`/`await` |
| `wasm` | WebAssembly GC module | `wasm`, `both`, stdlib (WASM subset) | Physics, spatial indexing, raycasting, simulation, tight numeric loops |
| `both` | JS *and* WASM | `both`, stdlib (WASM subset) | Shared math/utility libraries (e.g. `mathx`, `vec3`). Strict Go numeric semantics; no package-level mutable state |

- **Zero Boundary Overhead for Shared Types:** `both` packages never create a boundary overhead — JS callers use the JS copy and WASM callers use the WASM copy.
- **Strict Go Numeric Semantics:** Code compiled to `wasm` (and JS emitted for `both` packages) follows strict Go numeric rules: sized-integer wrapping, true `float32` rounding, and integer divide-by-zero panics.

**Choosing a target for a package** — the questions to ask, in order:

1. **Does it touch the browser** (DOM, WebGPU, `fetch`, PeerJS, `gom`, `.templ`)? → `js`. There is no other option.
2. **Is it a leaf that only imports `math`/`mathx`-style helpers and spends its time in numeric loops?** → candidate for `wasm`. Profile first; moving code that is not hot buys nothing.
3. **What crosses the boundary per frame?** Scalars, handles and `shared` buffers are free; a slice result (`[]Mat4`, `[]float32`) is copied out on every call. If the package's main output is a slice the renderer reads each frame, it will measure at parity with JS — write that output into a `gofront/shared` buffer instead.
4. **Do two `wasm` packages (or JS and WASM) both need the same types?** → make that package `both`, so neither side pays a boundary call for it.
5. **Can't decide?** Compile both ways and measure: `gofront build --js-only` gives the all-JS build, or pin per-package targets in `gofront.json` (`"targets": { "engine/physics": "wasm" }`) without editing source. Ship with `--release` so `wasm-opt` shrinks `app.wasm` (~21–23%).

### Seamless Compile-Time Boundary

Every `wasm` and `both` package an application imports is automatically linked into a single `app.wasm` module, emitted right alongside `app.js` by `gofront build`, `gofront dev`, and `-o`.

The compiler analyzes both sides of the boundary and synthesizes a facade into `app.js`:
- **Functions & Methods:** WASM functions, methods, and literal constants can be invoked directly from JS code as if they were native JS functions.
- **Primitives & Strings:** Numbers, booleans, strings, and `any` pass through or convert directly across the boundary.
- **Structs & Memory:**
  - `both` struct values cross by copy into their matching JS classes (with write-back for `*T` parameters).
  - `wasm` structs become opaque handle classes with stable identity. Reading aggregate fields through handles (`b.Pos.X`, `b.Tags[0]`) provides live views into WASM memory.
- **Slices & Arrays:** Slices and arrays copy element-wise in both directions; TypedArrays (`Float32Array`, `Int32Array`, etc.) are natively accepted.
- **Closures & Interfaces:** Function values, callbacks, and named non-empty interfaces cross the boundary transparently.
- **Shared Linear-Memory Buffers:** `gofront/shared` (`shared.NewFloat32`, etc.) exposes zero-copy TypedArray views over linear memory for bulk per-frame data.
- **WASM SIMD (`gofront/simd`, experimental):** 4-wide float vector type (`simd.F32x4`) compiling directly to native `v128` instructions with zero GC overhead, including `simd.LoadF32x4`/`StoreF32x4` for direct linear-memory access (about 1.6× faster than a scalar loop on a particle-integration benchmark).
- **WASM Loader:** The generated JS bundle automatically fetches `app.wasm` relative to `app.js` (`import.meta.url`, customizable via `globalThis.__GOFRONT_WASM_URL` or `globalThis.__GOFRONT_WASM_BYTES`).
- **WAT Inspection:** Passing `--emit-wat` writes human-readable `app.wat` alongside the binary module.
- **Binaryen Optimization:** Passing `--release` or `--wasm-opt` optimizes `app.wasm` via Binaryen (`-O3` + GUFA), achieving ~23% smaller binaries and generating `app.wasm.map` source maps.

### Real-World Benchmark: 3D Raycasting

Splitting an app into high-level JavaScript orchestration and low-level WebAssembly compute delivers the best of both worlds. On a real-world Möller–Trumbore raycast benchmark (131,072 triangles, 100,000 rays; run via `npm run bench`):

| Target | Throughput | Allocation | Engine Stability |
| :--- | :--- | :--- | :--- |
| **Pure JS** | `26,720 rays/s` ▰▰▰▰▰▰▰▰▱▱ | `6.20 B / ray` | Subject to periodic V8 young-gen GC pauses |
| **Hybrid WASM** | `31,293 rays/s` ▰▰▰▰▰▰▰▰▰▰ | `0.86 B / ray` | **Near-zero alloc (7.2× less)**, smooth 60 FPS |

- **+17.1% higher throughput:** Direct WasmGC typed arrays, local-cached scratch globals, and hardware-trapped nil dereferences outperform JIT-compiled JS.
- **86% memory churn reduction:** Dropping allocations from 6.2 B/ray to 0.86 B/ray prevents garbage collection pauses from causing micro-stutter in 60 FPS loops.
- **Minimal boundary overhead:** The boundary trampoline consumes only ~0.5% of total runtime, ensuring batch computations cross between JS and WASM with virtually zero penalty.

**Full application: [simplefps](https://github.com/seriva/simplefps).** The game ships `mathx` as `both`, `collision`, `physics` and `animation` as `wasm`, and everything else (WebGPU renderer, scene, UI) as `js`. Its `npm run bench` compiles `physics` and `animation` once with `--js-only` and once hybrid and runs the same workload against both (Node 25):

| Workload | Pure JS | Hybrid WASM | Ratio |
| :--- | :--- | :--- | :--- |
| Closest-hit raycasts, 2048-triangle octree (200k casts) | ~240k casts/s | ~263k casts/s | **1.11–1.15×** |
| FPS-controller fixed step across the boundary (pose in → `Update` + `MoveWithCamera` + `SyncCamera` → pose out, 50k frames) | ~46k frames/s | ~108k frames/s | **2.4×**, 0.2 B/frame |
| 64-joint skinned-character frame (`AnimationPlayer.Update` + `ComputeSkinningMatrices` + palette copy-out via `gofront/shared`) | ~141k frames/s | ~179k frames/s | **1.27×** |
| `app.wasm` (`mathx` + `collision` + `physics` + `animation`) | — | 98.5 kB unoptimised → **79.7 kB** with `--release` | −19% |

The controller step is where WASM wins most: each fixed step issues several raycasts, and keeping `physics` next to `collision` means those never cross the boundary — only the camera pose does. `animation` is the cautionary tale for step 3: compiled as `wasm` while `ComputeSkinningMatrices` still returned a `[]Mat4`, it measured at parity with JS (the slice was copied out every frame); writing the palette into a `gofront/shared` buffer instead turned that into a 1.27× win.

For the full rules — `both`-package restrictions, strict numeric mode, which types can cross the boundary, loader overrides, and how `gofront test` runs hybrid packages — see the **[Hybrid JS + WebAssembly Guide](docs/hybrid-wasm.md)**.

---

## Usage & Tooling

GoFront includes a fully-featured CLI for building, dev-serving (with live reload), and type-checking your projects.

For detailed command flags, project configuration (`gofront.json`), multi-file package resolution, and type-checking rules, see the **[Usage & Tooling Guide](docs/usage.md)**.

---

## Documentation

* [Usage & Tooling Guide](docs/usage.md) — CLI, project config, testing, multi-file packages
* [Hybrid JS + WebAssembly Guide](docs/hybrid-wasm.md) — package targets, `both` rules, boundary types, loader
* [Language Features & Stdlib](docs/language-support.md) — what is implemented, stdlib shims
* [Go to JS Mapping](docs/compilation-mapping.md) — what each construct compiles to
* [Go Compatibility Differences](docs/go-compatibility.md) — where GoFront deliberately differs from Go
* [Compiler Architecture & Internals](docs/architecture.md) — pipeline stages and source layout
* [Changelog](CHANGELOG.md) — release history and upgrade notes

---

## Tests

```sh
npm test                  # unit, zero-alloc perf, and example tests (~10,200 tests, no browser required)
node test/unit/run.js --fast  # fast unit tier: a small coverage-selected subset of the unit tests (~17 s)
npm run test:e2e          # E2E browser tests (Playwright, headless Chromium)
npm run bench             # Raycast, JSON, and SIMD particle benchmarks (pure JS vs hybrid WASM)
```

The fast tier is a quick check while you iterate: it runs a small subset of the unit tests, picked so that together they execute the same `src/` lines as the full suite. Regenerate the selection with `npm run gen:fast-tier` after changing tests. `npm test`, CI and the pre-commit gate always run everything.

**Unit tests** (~10,100) cover language features, type errors, edge cases, DOM (jsdom),
external `.d.ts`, npm resolver, TypeScript tuple return signatures, multi-file compilation,
embedded structs, string formatting, compile-time `encoding/json` serialization with struct tags,
map iteration order, integer overflow semantics, unused variable detection,
unused import detection, semantic difference verification, stdlib shim packages, generics,
the `testing` framework itself, the WasmGC backend and JS↔WASM boundary, `gofront/shared`
linear-memory buffers, `gofront/simd` vector arithmetic, Binaryen optimization, and `.templ` file compilation (element rendering,
interpolation, boolean attrs, component calls, scoped `css` declarations with class hashing,
`if/else/else-if` chains, `for range`, `switch/case/default`, `@templ.Raw()` raw HTML injection,
SVG namespace handling, mixed `.go`+`.templ` packages).

**E2E tests** (~115, Playwright) run all six example apps in a real browser and verify
CRUD, filtering, priority mode, persistence (reload), drag-and-drop reordering, and sync
status. Per-app suites check app-specific behaviour: scoped styles, stats bar, loading
placeholder, `gom.If` conditional rendering, templ-specific features (scoped `css` injection,
`if/else` priority hint, `for` loop rendering, conditional bool attributes), the WebGL2 cube
rendering, and the hybrid JS + WasmGC particle simulation.
