// GoFront test suite — `gofront/*` declaration packages
//
// The typed web packages (`gofront/dom`, `gofront/webgpu`, ...) are `.d.ts`
// declarations the compiler loads on demand. Each package keeps its own type
// table: `dom.T` is reached through the package qualifier, a bare `T` stays
// free for the user's own type, and one package names another's types by
// qualified name.

import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { goTypeName } from "../../../src/backend/shared/fmt-types.js";
import { Lexer } from "../../../src/lexer/lexer.js";
import { PackageCache } from "../../../src/link/package-cache.js";
import { Parser } from "../../../src/parser/index.js";
import { declarationStats } from "../../../src/resolver.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import { INTRINSICS } from "../../../src/typechecker/types.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertErrorContains,
	compileDir,
	parseDeclarationPackage,
	runJs,
	section,
	summarize,
	test,
	toCompileResult,
	withTempDir,
} from "../helpers.js";

const DOM = `
interface EventTarget { addEventListener(type: string, cb: (e: Event) => void): void; }
interface Event { target: EventTarget | null; type: string; }
interface Node extends EventTarget { parentNode: Node | null; childNodes: Node[]; }
interface Element extends Node { id: string; ownerDocument: Document; }
interface HTMLInputElement extends Element { value: string; }
interface Document extends Node { documentElement: Element; getElementById(id: string): Element | null; }
declare var document: Document;
declare function requestIdleCallback(cb: () => void): int;
`;

const WEBGPU = `
/// <reference types="gofront/dom" />
interface Buffer { size: int; label: string; }
interface Texture { width: int; createView(): TextureView; }
interface TextureView { label: string; }
/** @dictionary */
interface BufferDescriptor { size: int; label?: string; }
interface Device extends dom.EventTarget {
	queue: Queue;
	lost: Promise<DeviceLostInfo>;
	canvas: dom.Element | null;
	createBuffer(d: BufferDescriptor): Buffer;
	createTexture(): Texture;
}
interface Queue { submit(): void; }
interface DeviceLostInfo { reason: string; }
`;

const domPkg = () => parseDeclarationPackage(DOM, "dom");
const gpuPkg = () => parseDeclarationPackage(WEBGPU, "webgpu");

function parseFile(name, source) {
	const ast = new Parser(
		new Lexer(source, name).tokenize(),
		name,
		source,
	).parse();
	ast._source = source;
	return ast;
}

// Checks `source` (a `package main` body) with the packages in `pkgs`
// registered and bound under their own names. Returns { errors, checker }.
function check(source, pkgs = [domPkg(), gpuPkg()], bind = true) {
	const checker = new TypeChecker();
	const file = parseFile("main.go", `package main\n${source}`);
	for (const pkg of pkgs) {
		if (bind) checker.bindDeclarationPackage(pkg, pkg.name, "main.go");
		else checker.addDeclarationPackage(pkg);
	}
	const errors = checker.checkAll([file]);
	return { errors, checker };
}

section("Declaration packages — scoped type tables");

test("a registered package exposes its types through the qualifier", () => {
	const { errors } =
		check(`func f(e dom.Element, i dom.HTMLInputElement) string {
	_ = e.id
	return i.value
}`);
	assertEqual(errors.length, 0);
});

test("a package's bare type names stay out of the global type table", () => {
	const { checker, errors } = check("func f(b webgpu.Buffer) {}");
	assertEqual(errors.length, 0);
	for (const bare of ["Buffer", "Texture", "Device", "Element", "Event"])
		assert(!checker.types.has(bare), `bare '${bare}' leaked`);
	assert(checker.types.has("webgpu.Buffer"));
	assert(checker.types.has("dom.Element"));
});

test("a user type named like a package type does not collide", () => {
	const { errors } = check(`type Buffer struct{ n int }

func f(b webgpu.Buffer, u Buffer) int {
	return int(b.size) + u.n
}`);
	assertEqual(errors.length, 0);
});

test("a user type named like a package type keeps its own members", () => {
	const { errors } = check(`type Buffer struct{ n int }

func f(u Buffer) int { return u.size }`);
	assertErrorContains(errors, "size");
});

test("an unbound package qualifier is undefined", () => {
	const { errors } = check("func f(b webgpu.Buffer) {}", [gpuPkg()], false);
	assertErrorContains(errors, "webgpu");
	assertEqual(errors.length, 1);
});

test("a package bound in one file does not bind another", () => {
	const checker = new TypeChecker();
	const a = parseFile("a.go", "package main\nfunc A(e dom.Element) {}");
	const b = parseFile("b.go", "package main\nfunc B(e dom.Element) {}");
	checker.bindDeclarationPackage(domPkg(), "dom", "a.go");
	const errors = checker.checkAll([a, b]);
	assertErrorContains(errors, "dom.Element");
	assertEqual(errors.length, 1);
});

test("a package bound under an alias uses the alias", () => {
	const checker = new TypeChecker();
	const file = parseFile(
		"main.go",
		"package main\nfunc f(e d.Element) string { return e.id }",
	);
	checker.bindDeclarationPackage(domPkg(), "d", "main.go");
	assertEqual(checker.checkAll([file]).length, 0);
});

test("a registered package is registered once per checker", () => {
	const checker = new TypeChecker();
	const pkg = domPkg();
	const key = pkg.keys.get("Element");
	checker.addDeclarationPackage(pkg);
	const element = checker.types.get(key);
	assert(element, "registered under its key");
	assert(!checker.types.has("dom.Element"), "registered under the qualifier");
	checker.addDeclarationPackage(pkg);
	checker.bindDeclarationPackage(pkg, "dom", "main.go");
	assert(checker.types.get(key) === element);
});

section("Declaration packages — references inside a package");

test("a member type names another type of its package", () => {
	const { errors } = check(`func f(d dom.Document) string {
	var e dom.Element = d.documentElement
	var doc dom.Document = e.ownerDocument
	_ = doc
	return e.id
}`);
	assertEqual(errors.length, 0);
});

test("a member type resolves through slices and nullable unions", () => {
	const { errors } = check(`func f(n dom.Node) {
	kids := n.childNodes
	var first dom.Node = kids[0]
	p := n.parentNode
	if p == nil {
		_ = first
	}
}`);
	assertEqual(errors.length, 0);
});

test("a member type is checked against its package type", () => {
	const { errors } = check(`func f(d dom.Document) {
	var b webgpu.Buffer = d.documentElement
	_ = b
}`);
	assertErrorContains(errors, "(value of type dom.Element) as webgpu.Buffer");
});

test("a function result resolves in its package", () => {
	const { errors } = check(`func f(d dom.Document) string {
	e := d.getElementById("x")
	if e == nil {
		return ""
	}
	return e.id
}`);
	assertEqual(errors.length, 0);
});

test("a method of a package type takes a package type argument", () => {
	const { errors } = check(`func f(d webgpu.Device) {
	d.createBuffer(map[string]any{"size": 4})
	var q webgpu.Queue = d.queue
	q.submit()
}`);
	assertEqual(errors.length, 0);
});

test("a misspelled member of a package type is rejected", () => {
	const { errors } = check(`func f(e dom.Element) string { return e.idd }`);
	assertErrorContains(errors, "idd");
});

test("a package value is a member of the qualifier", () => {
	const { errors } = check(`func f() string {
	return dom.document.documentElement.id
}`);
	assertEqual(errors.length, 0);
});

section("Declaration packages — cross-package references");

test("a qualified reference names a type of another package", () => {
	const { errors } = check(`func f(d webgpu.Device) {
	var e dom.Element = d.canvas
	_ = e
}`);
	assertEqual(errors.length, 0);
});

test("extends reaches a base declared in another package", () => {
	const { errors } = check(`func f(d webgpu.Device) {
	d.addEventListener("uncapturederror", func(e dom.Event) {})
}`);
	assertEqual(errors.length, 0);
});

test("a type extending another package's type is assignable to it", () => {
	const { errors } = check(`func f(d webgpu.Device) {
	var t dom.EventTarget = d
	_ = t
}`);
	assertEqual(errors.length, 0);
});

test("a base type is not assignable to the package type that extends it", () => {
	const { errors } = check(`func f(t dom.EventTarget) {
	var d webgpu.Device = t
	_ = d
}`);
	assertErrorContains(errors, "cannot use");
});

test("an assertion to a package type passes the value through", () => {
	const { errors, checker } =
		check(`func f(raw any, t dom.EventTarget, e dom.Element) {
	d := raw.(webgpu.Device)
	_ = d.queue
	i := e.(dom.HTMLInputElement)
	_ = i.value
	g := t.(webgpu.Device)
	_ = g.queue
}`);
	assertEqual(errors.length, 0);
	assert(checker.types.has("webgpu.Device"));
});

test("a Promise member of a package type awaits to its package type", () => {
	const { errors } = check(`func f(d webgpu.Device) string {
	info := await d.lost
	return info.reason
}`);
	assertEqual(errors.length, 0);
});

test("a reference to a package that is not registered stays untyped", () => {
	const { errors } = check(
		`func f(d webgpu.Device) {
	_ = d.canvas.anything
}`,
		[gpuPkg()],
	);
	assertEqual(errors.length, 0);
});

section("Declaration packages — import and lazy loading");

// A stdlib tree holding the fixture packages, and a program importing them.
const STDLIB = {
	"stdlib/gofront/dom/dom.d.ts": DOM,
	"stdlib/gofront/webgpu/webgpu.d.ts": WEBGPU,
};
const STDLIB_FILES = STDLIB;

// Compiles `main` (a package main file) against the fixture stdlib; `extra`
// adds files. Returns the compile result and the declaration files parsed.
function build(main, { extra = {}, stdlib = STDLIB, target } = {}) {
	return withTempDir({ ...stdlib, "app/main.go": main, ...extra }, (dir) => {
		const before = declarationStats.parsed;
		const out = toCompileResult(() =>
			compileDir(join(dir, "app"), {
				stdlibRoot: join(dir, "stdlib"),
				...(target ? { target } : {}),
			}),
		);
		return { ...out, parsed: declarationStats.parsed - before };
	});
}

const USES_DOM = `package main

import "gofront/dom"

func name(e dom.Element) string { return e.id }

func main() {
	println("ok")
}
`;

test('import "gofront/dom" binds the package\'s types', () => {
	const { errors } = build(USES_DOM);
	assertEqual(errors.length, 0);
});

test("a declaration import emits no runtime code", () => {
	const { res } = build(USES_DOM);
	assert(!/\bimport\b/.test(res.js), "emitted an import");
	assert(!res.js.includes("gofront/dom"), "mentions the package");
	assert(!/\bdom\b/.test(res.js), "emitted the qualifier");
});

test("a declaration import emits the JS of the untyped program", () => {
	const typed = build(`package main

import "gofront/dom"

func id(e dom.Element) dom.Element { return e }

func main() {
	var e dom.Element
	id(e)
	println("ok")
}
`);
	const untyped = build(`package main

func id(e any) any { return e }

func main() {
	var e any
	id(e)
	println("ok")
}
`);
	assertEqual(typed.res.js, untyped.res.js);
});

test("an assertion to a package type emits no runtime check", () => {
	const { res, errors } = build(`package main

import "gofront/dom"

func main() {
	var e dom.Element
	i := e.(dom.HTMLInputElement)
	println(i.value)
}
`);
	assertEqual(errors.length, 0);
	assert(!res.js.includes("HTMLInputElement"), "emitted the type");
});

test("a package value is emitted as the JS global it declares", () => {
	const { res, errors } = build(`package main

import "gofront/dom"

func main() {
	println(dom.document.documentElement.id)
	dom.requestIdleCallback(func() {})
}
`);
	assertEqual(errors.length, 0);
	assert(res.js.includes("document.documentElement.id"), res.js);
	assert(res.js.includes("requestIdleCallback("), res.js);
	assert(!/\bdom\./.test(res.js), "emitted the qualifier");
});

test("an unused declaration import is reported", () => {
	const { errors } = build(`package main

import "gofront/dom"

func main() { println("x") }
`);
	assertErrorContains(errors, "'dom' imported and not used");
});

test("a declaration import can take an alias", () => {
	const { errors } = build(`package main

import d "gofront/dom"

func main() {
	var e d.Element
	println(e == nil)
}
`);
	assertEqual(errors.length, 0);
});

test("a declaration package is parsed once and only when used", () => {
	const root = {
		"stdlib/gofront/dom/dom.d.ts": DOM,
		"stdlib/gofront/webgpu/webgpu.d.ts": WEBGPU,
	};
	withTempDir(
		{ ...root, "app/main.go": USES_DOM, "other/main.go": USES_DOM },
		(dir) => {
			const options = { stdlibRoot: join(dir, "stdlib") };
			const before = declarationStats.parsed;
			compileDir(join(dir, "app"), options);
			compileDir(join(dir, "other"), options);
			compileDir(join(dir, "app"), options);
			assertEqual(declarationStats.parsed - before, 1);
		},
	);
});

test("a program that uses no web package loads no declaration file", () => {
	const { errors, parsed } = build(`package main

func main() { println("hi") }
`);
	assertEqual(errors.length, 0);
	assertEqual(parsed, 0);
});

test("a package that references another loads both", () => {
	const { errors, parsed } = build(`package main

import "gofront/webgpu"

func use(d webgpu.Device) {
	d.addEventListener("x", func(e any) {})
	_ = d.canvas.id
}

func main() {
	var d webgpu.Device
	use(d)
}
`);
	assertEqual(errors.length, 0);
	assertEqual(parsed, 2);
});

test("a declaration import from a wasm package is rejected", () => {
	const { errors } = build(
		`//gofront:target wasm
package main

import "gofront/dom"

func main() { var e dom.Element; println(e == nil) }
`,
	);
	assertErrorContains(errors, "'gofront/dom' is only available in js packages");
});

test("a declaration import from a both package is rejected", () => {
	const { errors } = build(
		`//gofront:target both
package main

import "gofront/dom"

func main() { var e dom.Element; println(e == nil) }
`,
	);
	assertErrorContains(errors, "'gofront/dom' is only available in js packages");
});

test("an unknown gofront package is an unsupported-package error", () => {
	const { errors } = build(`package main

import "gofront/unknown"

func main() { println(unknown.X) }
`);
	assertErrorContains(errors, "unsupported package 'gofront/unknown'");
});

test("an unknown gofront package is rejected in a wasm package", () => {
	const { errors } = build(
		`//gofront:target wasm
package main

import "gofront/unknown"

func main() { println(unknown.X) }
`,
	);
	assertErrorContains(errors, "unsupported package 'gofront/unknown'");
});

test("a package missing from the stdlib tree is unsupported", () => {
	const { errors } = build(USES_DOM, { stdlib: {} });
	assertErrorContains(errors, "unsupported package 'gofront/dom'");
});

test("an unknown gofront package is not an untyped npm import", () => {
	const warn = console.error;
	const seen = [];
	console.error = (...a) => seen.push(a.join(" "));
	try {
		build(`package main

import "gofront/unknown"

func main() {}
`);
	} finally {
		console.error = warn;
	}
	assert(!seen.some((m) => m.includes("cannot find types")), seen.join("\n"));
});

test("gofront/shared is still a built-in package", () => {
	const { errors } = build(`//gofront:target wasm
package main

import "gofront/shared"

func main() { println(1) }
`);
	assert(!errors.some((e) => e.message.includes("unsupported package")));
});

section("Declaration packages — same-named types and local packages");

test("same-named types of two packages are different types", () => {
	const p1 = parseDeclarationPackage("interface Buffer { n: int; }", "p1");
	const p2 = parseDeclarationPackage("interface Buffer { n: int; }", "p2");
	const { errors } = check(
		`func takeP1(b p1.Buffer) {}

func f(b p2.Buffer) { takeP1(b) }`,
		[p1, p2],
	);
	assertErrorContains(errors, "p2.Buffer");
});

test("a consumer .d.ts type is not a package type of the same name", () => {
	withTempDir(
		{
			...STDLIB_FILES,
			"app/custom.d.ts": "export interface Element { custom: number; }\n",
			"app/main.go": `package main

import (
	"gofront/dom"
	"js:./custom.d.ts"
)

func f(e dom.Element) {
	var c Element = e
	_ = c
}

func main() {}
`,
		},
		(dir) => {
			const { errors } = toCompileResult(() =>
				compileDir(join(dir, "app"), { stdlibRoot: join(dir, "stdlib") }),
			);
			assertErrorContains(errors, "cannot use");
		},
	);
});

test("a local package named like a declaration package keeps inheritance", () => {
	const { errors } = build(
		`package main

import (
	"./dom"
	"gofront/webgpu"
)

func use(d webgpu.Device, e dom.EventTarget) {
	d.addEventListener("x", func(e any) {})
	_ = e.Custom
}

func main() {}
`,
		{
			extra: {
				"app/dom/dom.go": `package dom

type EventTarget struct{ Custom int }
`,
			},
		},
	);
	assertEqual(errors.length, 0);
});

test("a local package aliased like a declaration package keeps inheritance", () => {
	const { errors } = build(
		`package main

import (
	dom "./helper"
	"gofront/webgpu"
)

func use(d webgpu.Device, e dom.EventTarget) {
	d.addEventListener("x", func(e any) {})
	_ = e.Custom
}

func main() {}
`,
		{
			extra: {
				"app/helper/helper.go": `package helper

type EventTarget struct{ Custom int }
`,
			},
		},
	);
	assertEqual(errors.length, 0);
});

test("an edited declaration file is read again by a cached build", () => {
	const stdlib = join("stdlib", "gofront", "dom", "dom.d.ts");
	const files = {
		[stdlib]: "interface Element { id: string; }\n",
		"app/main.go": `package main

import "gofront/dom"

func name(e dom.Element) string { return e.id }

func main() {}
`,
	};
	withTempDir(files, (dir) => {
		const options = {
			stdlibRoot: join(dir, "stdlib"),
			packageCache: new PackageCache(),
		};
		const first = toCompileResult(() => compileDir(join(dir, "app"), options));
		assertEqual(first.errors.length, 0);
		const path = join(dir, stdlib);
		writeFileSync(path, "interface Element { nope: int; }\n");
		const later = new Date(Date.now() + 60000);
		utimesSync(path, later, later);
		const second = toCompileResult(() => compileDir(join(dir, "app"), options));
		assertErrorContains(second.errors, "id");
	});
});

// Compiles `app` on one cache, rewrites the declaration file `rel` of the
// temporary stdlib with a newer modification time, and compiles again.
function recompileAfterEdit(files, rel, from, to) {
	let out;
	withTempDir(files, (dir) => {
		const options = {
			stdlibRoot: join(dir, "stdlib"),
			packageCache: new PackageCache(),
		};
		const first = compileDir(join(dir, "app"), options);
		const path = join(dir, rel);
		writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
		const later = new Date(Date.now() + 60000);
		utimesSync(path, later, later);
		const second = toCompileResult(() => compileDir(join(dir, "app"), options));
		out = { first, second };
	});
	return out;
}

const GLOBAL_DOM = join("stdlib", "gofront", "dom", "dom.d.ts");
const READS_TITLE = `package main

func main() {
	var s string = document.title
	_ = s
}
`;

test("an edited declaration read as a browser global is read again by a cached build", () => {
	const { first, second } = recompileAfterEdit(
		{
			[GLOBAL_DOM]:
				"interface Document { title: string; }\ninterface Window { document: Document; }\n",
			"app/main.go": READS_TITLE,
		},
		GLOBAL_DOM,
		"title: string",
		"title: int",
	);
	assert(
		first.watchedFiles.some((f) => f.endsWith("dom.d.ts")),
		"the declaration file is watched",
	);
	assertErrorContains(second.errors, "cannot use");
});

test("a declaration a browser global's package references is part of the cache key", () => {
	const fetchDts = join("stdlib", "gofront", "fetch", "fetch.d.ts");
	const { first, second } = recompileAfterEdit(
		{
			[GLOBAL_DOM]: `/// <reference types="gofront/fetch" />
interface Document { title: fetch.Title; }
interface Window { document: Document; }
`,
			[fetchDts]: "interface Title { text: string; }\n",
			"app/main.go": `package main

func main() {
	var s string = document.title.text
	_ = s
}
`,
		},
		fetchDts,
		"text: string",
		"text: int",
	);
	assert(
		first.watchedFiles.some((f) => f.endsWith("fetch.d.ts")),
		"the referenced declaration file is watched",
	);
	assertErrorContains(second.errors, "cannot use");
});

test("a stdlib package reading a browser global is rebuilt when its declaration changes", () => {
	const { second } = recompileAfterEdit(
		{
			[GLOBAL_DOM]:
				"interface Document { title: string; }\ninterface Window { document: Document; }\n",
			"stdlib/pg/pg.go": `//gofront:target js

package pg

func Title() string { return document.title }
`,
			"app/main.go": `package main

import "pg"

func main() { println(pg.Title()) }
`,
		},
		GLOBAL_DOM,
		"title: string",
		"title: int",
	);
	assertErrorContains(second.errors, "cannot use");
});

test("a program that reads no browser global loads no declaration file", () => {
	withTempDir(
		{
			"stdlib/gofront/dom/dom.d.ts": DOM,
			"app/main.go": "package main\nfunc main() { println(1) }\n",
		},
		(dir) => {
			const res = compileDir(join(dir, "app"), {
				stdlibRoot: join(dir, "stdlib"),
				packageCache: new PackageCache(),
			});
			assertEqual(res.watchedFiles.length, 0);
		},
	);
});

test("a deferred method of a declaration value keeps the receiver it had at the defer", () => {
	const { res, errors } = build(
		`package main

import "gofront/dom"

func main() {
	el := document.getElementById("a").(dom.Field)
	defer el.focus()
	el = document.getElementById("b").(dom.Field)
	println(el.id)
}
`,
		{
			stdlib: {
				"stdlib/gofront/dom/dom.d.ts": `interface Element { id: string; }
interface Field extends Element { focus(): void; }
interface Document { getElementById(id: string): Element | null; }
interface Window { document: Document; }
`,
			},
		},
	);
	assertEqual(errors.length, 0);
	const focused = [];
	const out = runJs(res.js, {
		document: {
			getElementById: (id) => ({ id, focus: () => focused.push(id) }),
		},
	});
	assertEqual(out, "b");
	assertEqual(focused.join(), "a");
});

test("a struct or array passed to a typed browser call is not copied", () => {
	const { res, errors } = build(
		`package main

import "gofront/dom"

type P struct{ X int }

func keep(ps ...P) {}

func main() {
	p := P{X: 1}
	a := [2]int{1, 2}
	console.log(p, a)
	alert(p)
	var t dom.Tokens
	t.add(p, a)
	keep(p)
}
`,
		{
			stdlib: {
				"stdlib/gofront/dom/dom.d.ts": `interface Console { log(...data: any[]): void; }
interface Tokens { add(...tokens: any[]): void; }
interface Window { alert(...data: any[]): void; }
`,
			},
		},
	);
	assertEqual(errors.map((e) => e.message).join(), "");
	const calls = res.js.match(/\b(console\.log|alert|t\.add|keep)\(.*\);/g);
	assertEqual(calls.length, 4);
	for (const call of calls.slice(0, 3))
		assert(
			!/__clone|slice\(\)/.test(call),
			`a typed browser call copied its argument: ${call}`,
		);
	assert(
		calls[3].includes("__clone"),
		"a Go variadic callee still gets a copy",
	);
});

test("an unchanged declaration file is still parsed once", () => {
	withTempDir(
		{
			"stdlib/gofront/dom/dom.d.ts": DOM,
			"stdlib/gofront/webgpu/webgpu.d.ts": WEBGPU,
			"app/main.go": USES_DOM,
		},
		(dir) => {
			const options = {
				stdlibRoot: join(dir, "stdlib"),
				packageCache: new PackageCache(),
			};
			const before = declarationStats.parsed;
			compileDir(join(dir, "app"), options);
			compileDir(join(dir, "app"), options);
			assertEqual(declarationStats.parsed - before, 1);
		},
	);
});

section("Declaration packages — unresolved references in composite types");

const NODES = `
interface Node { children: Node[]; appendChild(n: Node): Node; on(cb: (e: Node) => void): void; }
`;

test("a declaration slice or func type prints like its Go-source twin", () => {
	const { res, errors } = build(
		`package main

import "gofront/dom"

func main() {
	var e dom.Node
	var a any = e.children
	var b any = e.appendChild
	_, ok1 := a.([]dom.Node)
	_, ok2 := b.(func(dom.Node) dom.Node)
	println(ok1, ok2)
}
`,
		{ stdlib: { "stdlib/gofront/dom/dom.d.ts": NODES } },
	);
	assertEqual(errors.length, 0);
	assert(!res.js.includes("gofront/"), "leaked an internal type key");
	assert(res.js.includes('"[]dom.Node"'), "slice descriptor");
	assert(res.js.includes('"func(dom.Node) dom.Node"'), "func descriptor");
	const types = [...res.js.matchAll(/__i?s?ty\([^"]*"([^"]*)"/g)].map(
		(m) => m[1],
	);
	assertEqual(new Set(types).size, 2);
});

test("an error about a declaration func type does not show the internal key", () => {
	const { errors } = build(
		`package main

import "gofront/dom"

func main() {
	var e dom.Node
	var n int = e.appendChild
	var m int = e.children
	println(n, m)
}
`,
		{ stdlib: { "stdlib/gofront/dom/dom.d.ts": NODES } },
	);
	assertErrorContains(errors, "func(dom.Node) dom.Node");
	assertErrorContains(errors, "[]dom.Node");
	for (const e of errors) assert(!e.message.includes("gofront/"), e.message);
});

test("a declaration-package assertion does not collide with a Go struct of the same name", () => {
	const { res, errors } = build(
		`package main

import (
	"gofront/webgpu"
	"./fakegpu"
)

func accept(d any) webgpu.Device {
	return d.(webgpu.Device)
}

func main() {
	var raw any = &fakegpu.Device{Label: "fake"}
	dev := accept(raw)
	switch dev.(type) {
	case webgpu.Device:
		println("ok")
	}
}
`,
		{
			extra: {
				"app/fakegpu/fakegpu.go": `package fakegpu

type Device struct {
	Label string
}
`,
			},
			stdlib: {
				"stdlib/gofront/webgpu/webgpu.d.ts": `interface Device { destroy(): void; }`,
			},
		},
	);
	assertEqual(errors.map((e) => e.message).join(), "");
	assertEqual(runJs(res.js).trim(), "ok");
});

test("feature-detecting a browser method against nil reads the property directly", () => {
	const { res, errors } = build(
		`package main

func main() {
	if window != nil && window.matchMedia != nil {
		println("has")
		return
	}
	println("missing")
}
`,
		{
			stdlib: {
				"stdlib/gofront/dom/dom.d.ts": `interface MediaQueryList { matches: boolean; }
interface Window { matchMedia(query: string): MediaQueryList; }
`,
			},
		},
	);
	assertEqual(errors.map((e) => e.message).join(), "");
	assert(
		!res.js.includes("=> window.matchMedia("),
		`expected direct property read, got:\n${res.js}`,
	);
	assertEqual(runJs(res.js, { window: {} }).trim(), "missing");
	assertEqual(
		runJs(res.js, {
			window: { matchMedia: () => ({ matches: true }) },
		}).trim(),
		"has",
	);
});

section("Declaration packages — list parameters and dictionary members");

const GPU_LISTS = `
interface CommandBuffer { label: string; }
interface CommandEncoder { finish(): CommandBuffer; }
/** @dictionary */
interface BindGroupLayoutEntry { binding: int; }
/** @dictionary */
interface BindGroupLayoutDescriptor { entries: BindGroupLayoutEntry[]; label?: string; }
/** @dictionary */
interface ColorTargetState { format: string; }
/** @dictionary */
interface FragmentState { targets: (ColorTargetState | null)[]; }
interface Queue { submit(commandBuffers: CommandBuffer[]): void; }
interface Device {
	queue: Queue;
	createCommandEncoder(): CommandEncoder;
	createBindGroupLayout(d: BindGroupLayoutDescriptor): void;
	createFragment(f: FragmentState): void;
}
`;

const gpuLists = (body) =>
	build(`package main\n\nimport "gofront/webgpu"\n\n${body}\n`, {
		stdlib: { "stdlib/gofront/webgpu/webgpu.d.ts": GPU_LISTS },
	});

test("a slice of the declared element type is a list parameter", () => {
	const { errors } = gpuLists(`func f(dev webgpu.Device) {
	enc := dev.createCommandEncoder()
	dev.queue.submit([]webgpu.CommandBuffer{enc.finish()})
	var cmds []webgpu.CommandBuffer = []webgpu.CommandBuffer{}
	dev.queue.submit(cmds)
}

func main() {}`);
	assertEqual(errors.map((e) => e.message).join(), "");
});

test("a dictionary member that is a list takes a slice of its element type", () => {
	const { errors } = gpuLists(`func f(dev webgpu.Device) {
	dev.createBindGroupLayout(map[string]any{
		"entries": []webgpu.BindGroupLayoutEntry{map[string]any{"binding": 0}},
	})
}

func main() {}`);
	assertEqual(errors.map((e) => e.message).join(), "");
});

test("a list parameter rejects a slice of any", () => {
	const { errors } =
		gpuLists(`func f(dev webgpu.Device, enc webgpu.CommandEncoder) {
	dev.queue.submit([]any{enc.finish()})
}

func main() {}`);
	assertErrorContains(errors, "[]any");
	assertErrorContains(errors, "as []webgpu.CommandBuffer value");
});

test("a dictionary member that is a list rejects a slice of any", () => {
	const { errors } = gpuLists(`func f(dev webgpu.Device) {
	dev.createBindGroupLayout(map[string]any{
		"entries": []any{map[string]any{"binding": 0}},
	})
}

func main() {}`);
	assertErrorContains(errors, "as []webgpu.BindGroupLayoutEntry value");
	assertErrorContains(errors, "member entries");
});

test("a dictionary member of the declared element type still checks its keys", () => {
	const { errors } = gpuLists(`func f(dev webgpu.Device) {
	dev.createBindGroupLayout(map[string]any{
		"entries": []webgpu.BindGroupLayoutEntry{map[string]any{"bindin": 0}},
	})
}

func main() {}`);
	assertErrorContains(errors, "unknown member 'bindin'");
});

test("a parenthesised union list member takes a slice of its element type", () => {
	const { errors } = gpuLists(`func f(dev webgpu.Device) {
	dev.createFragment(map[string]any{
		"targets": []webgpu.ColorTargetState{map[string]any{"format": "bgra8unorm"}, nil},
	})
}

func main() {}`);
	assertEqual(errors.map((e) => e.message).join(), "");
});

test("a parenthesised union list member checks the keys of its elements", () => {
	const { errors } = gpuLists(`func f(dev webgpu.Device) {
	dev.createFragment(map[string]any{
		"targets": []webgpu.ColorTargetState{map[string]any{"formt": "bgra8unorm"}},
	})
}

func main() {}`);
	assertErrorContains(errors, "unknown member 'formt'");
});

test("a parenthesised union list member rejects a slice of any", () => {
	const { errors } = gpuLists(`func f(dev webgpu.Device) {
	dev.createFragment(map[string]any{
		"targets": []any{map[string]any{"format": "bgra8unorm"}},
	})
}

func main() {}`);
	assertErrorContains(errors, "as []webgpu.ColorTargetState value");
	assertErrorContains(errors, "member targets");
});

const GPU_ALIASES = `
interface ColorTargetState { format: string; }
type TargetAlias = ColorTargetState;
`;

test("a package type alias in a struct field is the type it names", () => {
	const { errors } = build(
		`package main

import "gofront/webgpu"

type S struct { T webgpu.TargetAlias }

func f(s S, c webgpu.ColorTargetState) {
	c = s.T
	_ = s.T[0]
}

func main() {}
`,
		{ stdlib: { "stdlib/gofront/webgpu/webgpu.d.ts": GPU_ALIASES } },
	);
	assertErrorContains(errors, "Cannot index type webgpu.ColorTargetState");
	assertEqual(errors.length, 1);
});

test("a type alias in a package namespace is the type it names", () => {
	const ns = parseDeclarationPackage(
		`declare namespace N {
	interface NPlain { id: number; }
	type NAlias = N.NPlain;
	type NList = N.NPlain[];
}
declare function getP(): N.NPlain;
declare function getA(): N.NAlias;
declare function getL(): N.NList;
declare function getN(): N.NAlias | null;`,
		"nsp",
	);
	const { errors } = check(
		`func f() {
	_ = nsp.getP()[0]
	_ = nsp.getA()[0]
	_ = nsp.getL()[0][0]
	_ = nsp.getN()[0]
}`,
		[ns],
	);
	assertErrorContains(errors, "Cannot index type nsp.NPlain");
	assertEqual(errors.length, 4);
});

section("Declaration packages — types are not values");

const FETCH = `
declare class Response { ok: boolean; clone(): Response; }
declare function fetch(url: string): Promise<Response>;
`;
const fetchPkg = () => parseDeclarationPackage(FETCH, "fetch");

const typeAsValue = (body, pkgs = [domPkg(), gpuPkg(), fetchPkg()]) =>
	check(`func f() {\n${body}\n}`, pkgs);

for (const [name, body, want] of [
	[
		"a composite literal of a package interface",
		"_ = fetch.Response{}",
		"invalid composite literal type fetch.Response",
	],
	[
		"a composite literal of a package class",
		"_ = dom.Element{}",
		"invalid composite literal type dom.Element",
	],
	[
		"the address of a composite literal of a package type",
		"_ = &dom.Element{}",
		"invalid composite literal type dom.Element",
	],
	[
		"an elided slice element of a package type",
		"_ = []dom.Element{{}}",
		"invalid composite literal type dom.Element",
	],
	[
		"an elided map value of a package type",
		'_ = map[string]dom.Element{"a": {}}',
		"invalid composite literal type dom.Element",
	],
	[
		"a composite literal of a package dictionary",
		"_ = webgpu.BufferDescriptor{}",
		"invalid composite literal type webgpu.BufferDescriptor",
	],
	[
		"a method selected from a package type",
		"_ = fetch.Response.clone",
		"fetch.Response (type) is not an expression",
	],
	[
		"a device method selected from a package type",
		"_ = webgpu.Device.createBuffer",
		"webgpu.Device (type) is not an expression",
	],
	[
		"a field selected from a package type",
		"_ = dom.Element.id",
		"dom.Element (type) is not an expression",
	],
]) {
	test(`${name} is rejected`, () => {
		const { errors } = typeAsValue(body);
		assertErrorContains(errors, want);
		assertEqual(errors.length, 1);
	});
}

test("a composite literal of a local declaration type is rejected", () => {
	const local = parseDeclarationPackage(
		"interface Plain { id: number; }",
		"loc",
	);
	const { errors } = check("func f() { _ = loc.Plain{} }", [local]);
	assertErrorContains(errors, "invalid composite literal type loc.Plain");
});

test("a bare declaration global, a Go struct literal and a package type name keep working", () => {
	const { errors } = typeAsValue(
		`_ = fetch.Response
	_ = Response`,
	);
	assertErrorContains(errors, "fetch.Response (type) is not an expression");
	assertEqual(errors.length, 1);
	const ok = check(
		`type S struct{ a int }

func g(r fetch.Response, e dom.Element, d webgpu.Device) {
	_ = S{a: 1}
	_ = []S{{a: 1}}
	_ = r.clone()
	_ = e.id
	_ = d.createBuffer(map[string]any{"size": 4})
	_ = []dom.Element{e}
}`,
		[domPkg(), gpuPkg(), fetchPkg()],
	);
	assertEqual(ok.errors.map((e) => e.message).join(), "");
});

test("a defined type over a package type is not a value either", () => {
	const { errors } = check(
		`type MyEl dom.Element

func f() {
	x := MyEl.id
	_ = x
	_ = MyEl.remove
	_ = MyEl{}
}`,
	);
	assertErrorContains(errors, "MyEl (type) is not an expression");
	assertErrorContains(errors, "invalid composite literal type MyEl");
	assertEqual(errors.length, 3);
});

// Go gives an elided literal a type from the element or key type of an
// array, slice or map literal only; a struct field value has none to take.
for (const [name, body, count] of [
	["a struct literal with an elided positional field", "_ = S{{}, nil}", 1],
	["a struct literal with an elided keyed field", "_ = S{e: {}}", 1],
	["an elided pointer-typed field", "_ = S{p: {}}", 1],
]) {
	test(`${name} of a package type is rejected`, () => {
		const { errors } = check(
			`type S struct {
	e dom.Element
	p *dom.Element
}

func f() {
	${body}
}`,
		);
		assertErrorContains(errors, "missing type in composite literal");
		assertEqual(errors.length, count);
	});
}

test("an elided element of a pointer slice of a package type is rejected", () => {
	const { errors } = check("func f() { _ = []*dom.Element{{}} }");
	assertErrorContains(errors, "invalid composite literal type *dom.Element");
	assertEqual(errors.length, 1);
});

for (const [name, body, want] of [
	[
		"a defined type over a package type",
		"type MyEl dom.Element\nfunc f() { _ = (*MyEl).id }",
		"*MyEl.id undefined (type *MyEl has no method id)",
	],
	[
		"a method of a defined type over a package type",
		"type MyEl dom.Element\nfunc f() { _ = (*MyEl).remove }",
		"*MyEl.remove undefined (type *MyEl has no method remove)",
	],
	[
		"a package type",
		"func f() { _ = (*dom.Element).id }",
		"*dom.Element.id undefined (type *dom.Element has no method id)",
	],
	[
		"a pointer to a pointer to a defined type",
		"type MyEl dom.Element\nfunc f() { _ = (**MyEl).id }",
		"**MyEl has no field or method 'id'",
	],
]) {
	test(`a field selected from a pointer to ${name} is rejected`, () => {
		const { errors } = check(body);
		assertErrorContains(errors, want);
		assertEqual(errors.length, 1);
	});
}

test("a field of a pointer to a defined type over a package type still reads through a value", () => {
	const { errors } = check(`type MyEl dom.Element

func f(p *MyEl) {
	_ = p.id
}`);
	assertEqual(errors.map((e) => e.message).join(), "");
});

// An elided literal takes its hint as its type, so the hint must be a type a
// literal can have: a struct, array, slice or map, or one pointer to those.
for (const [name, body] of [
	["a field of a pointer to a pointer", "_ = S{pp: {}}"],
	["a field of a pointer to a pointer to a package type", "_ = S{pd: {}}"],
	["a slice element of a pointer to a pointer", "_ = []**int{{}}"],
	[
		"a slice element of a pointer to a pointer to a package type",
		"_ = []**dom.Element{{}}",
	],
	["a map value of a pointer to a pointer", '_ = map[string]**int{"a": {}}'],
	[
		"a map value of a pointer to a pointer to a struct",
		'_ = map[string]**T{"a": {}}',
	],
	["a map key of a pointer to a pointer to a struct", "_ = map[**T]int{{}: 1}"],
	["a slice element of a func type", "_ = []func(){{}}"],
	["a slice element of a defined func type", "_ = []F{{}}"],
	["a slice element of an empty interface", "_ = []interface{}{{}}"],
	["a slice element of any", "_ = []any{{}}"],
	["a map value of any", '_ = map[string]any{"a": {}}'],
	["a slice element of a method interface", "_ = []I{{}}"],
	["a pointer to a func type", "_ = []*func(){{}}"],
	["a slice element of a type parameter without a core type", "g[int]()"],
	[
		"a slice element of a pointer to a type parameter without a core type",
		"h[int]()",
	],
	["a func-typed struct field", "_ = S{f: {}}"],
]) {
	test(`an elided literal for ${name} is rejected`, () => {
		const { errors } = check(`type T struct{ a int }
type F func()
type I interface{ M() }
type S struct {
	pp **int
	pd **dom.Element
	f  func()
}

func g[X any]() { _ = []X{{}} }
func h[X any]() { _ = []*X{{}} }

func main() {
	${body}
}`);
		const msgs = errors.map((e) => e.message).join("\n");
		assert(
			/invalid composite literal type|missing type in composite literal/.test(
				msgs,
			),
			`expected a composite literal error, got: ${msgs}`,
		);
	});
}

test("an elided literal in a struct field is missing its type for every field type", () => {
	const { errors } = check(`type T struct{ a int }
type S struct {
	t  T
	p  *T
	xs []int
	m  map[string]int
}

func f() {
	_ = S{t: {a: 1}}
	_ = S{p: {}}
	_ = S{xs: {}}
	_ = S{m: {}}
	_ = S{{a: 1}, nil, nil, nil}
}`);
	assertErrorContains(errors, "missing type in composite literal");
	assertEqual(errors.length, 5);
});

test("an elided literal keeps working for every element and key position", () => {
	const { errors } = check(`type T struct{ a int }
type Point struct{ x, y int }
type P *T

func g[X ~[]int]() { _ = []X{{1}} }

func f() {
	_ = []T{{a: 1}}
	_ = []*T{{a: 1}}
	_ = []*T{{}}
	_ = [][]int{{1, 2}}
	_ = map[string][]int{"a": {1}}
	_ = []struct{ a int }{{a: 1}}
	_ = []Point{{1, 2}}
	_ = [2]Point{{1, 2}, {3, 4}}
	_ = map[Point]string{{1, 2}: "a"}
	_ = []*[]int{{1}}
	_ = [][2]int{{1, 2}}
	_ = []map[string]int{{"a": 1}}
	_ = map[string]map[string]int{"a": {"b": 1}}
	_ = []P{{}}
	_ = [...]T{5: {a: 1}}
	g[[]int]()
}`);
	assertEqual(errors.map((e) => e.message).join(), "");
});

section("Declaration packages — runtime type names");

test("goTypeName spells a declaration type with its package", () => {
	const gpu = gpuPkg();
	const device = gpu.types.get("Device");
	assertEqual(goTypeName(device), "webgpu.Device");
	assertEqual(goTypeName({ kind: "slice", elem: device }), "[]webgpu.Device");
	assertEqual(
		goTypeName({
			kind: "map",
			key: { kind: "basic", name: "string" },
			value: { kind: "pointer", base: device },
		}),
		"map[string]*webgpu.Device",
	);
});

test("goTypeName spells an unresolved declaration reference by its name", () => {
	const ref = (alias) => ({ kind: "basic", name: "any", alias });
	assertEqual(goTypeName(ref("gofront/dom.Node")), "dom.Node");
	assertEqual(
		goTypeName({ kind: "slice", elem: ref("gofront/dom.Node") }),
		"[]dom.Node",
	);
	assertEqual(goTypeName(ref("Plain")), "Plain");
	assertEqual(goTypeName({ kind: "basic", name: "any" }), "interface {}");
});

test("a failed assertion to a slice of declaration types names it", () => {
	const { res, errors } = withTempDir(
		{
			"main.go": `package main

import (
	"gofront/dom"
	"gofront/webgpu"
)

func main() {
	n := document.getElementById("x").(dom.NotRestoredReasons)
	var a any = n.children
	defer func() { println(recover()) }()
	_ = a.([]webgpu.Device)
}
`,
		},
		(dir) => toCompileResult(() => compileDir(dir)),
	);
	assertEqual(errors.length, 0);
	const out = runJs(res.js, {
		document: { getElementById: () => ({ children: [] }) },
	});
	assertContains(
		out,
		"interface {} is []dom.NotRestoredReasons, not []webgpu.Device",
	);
});

const FMT_DOCUMENT = {
	document: { getElementById: () => ({ id: "x", children: [] }) },
};

// Compiles `main` (a `package main` body) against the real stdlib and runs it.
function runWithStdlib(main, files = {}, globals = FMT_DOCUMENT) {
	const { res, errors } = withTempDir({ "main.go": main, ...files }, (dir) =>
		toCompileResult(() => compileDir(dir)),
	);
	assertEqual(errors.map((e) => e.message).join(), "");
	return runJs(res.js, globals);
}

test("%T names the declaration type of a direct operand", () => {
	const out = runWithStdlib(`package main

import (
	"fmt"
	"gofront/dom"
)

func main() {
	el := document.getElementById("x").(dom.Element)
	n := document.getElementById("x").(dom.NotRestoredReasons)
	fmt.Println(fmt.Sprintf("%T", el))
	fmt.Println(fmt.Sprintf("%T", n.children))
	fmt.Println(fmt.Sprintf("%T", []dom.Element{}))
	fmt.Println(fmt.Sprintf("%T", map[string]dom.Element{}))
	fmt.Println(fmt.Sprintf("%T", &el))
	fmt.Println(fmt.Sprintf("%T %T", el, n.children))
}
`);
	assertEqual(
		out,
		[
			"dom.Element",
			"[]dom.NotRestoredReasons",
			"[]dom.Element",
			"map[string]dom.Element",
			"*dom.Element",
			"dom.Element []dom.NotRestoredReasons",
		].join("\n"),
	);
});

test("%T names the declaration type of a value held in an interface", () => {
	const out = runWithStdlib(`package main

import (
	"fmt"
	"gofront/dom"
	"gofront/webgpu"
)

func main() {
	n := document.getElementById("x").(dom.NotRestoredReasons)
	var a any = n.children
	fmt.Println(fmt.Sprintf("%T", a))
	defer func() { fmt.Println(recover()) }()
	_ = a.([]webgpu.Device)
}
`);
	assertEqual(
		out,
		[
			"[]dom.NotRestoredReasons",
			"interface conversion: interface {} is []dom.NotRestoredReasons, not []webgpu.Device",
		].join("\n"),
	);
});

test("%T names a type declared by a local declaration file", () => {
	const out = runWithStdlib(
		`package main

import (
	"fmt"
	"js:./types.d.ts"
)

func main() {
	fmt.Println(fmt.Sprintf("%T", plainVal))
	fmt.Println(fmt.Sprintf("%T", plainList))
}
`,
		{
			"types.d.ts": `interface Plain { x: number; }
declare const plainVal: Plain;
declare const plainList: Plain[];
`,
		},
		{ plainVal: { x: 1 }, plainList: [] },
	);
	assertEqual(out, "Plain\n[]Plain");
});

test("%T names a declaration type reached through an alias, a global or a clashing name", () => {
	const out = runWithStdlib(`package main

import (
	"fmt"
	d "gofront/dom"
)

var dom = 3

func main() {
	el := document.getElementById("x").(d.Element)
	var a any = []d.Element{el}
	fmt.Println(fmt.Sprintf("%T|%T|%T|%d", document, el, a, dom))
}
`);
	assertEqual(out, "dom.Document|dom.Element|[]dom.Element|3");
});

test("a formatted declaration value does not crash fmt", () => {
	const out = runWithStdlib(`package main

import (
	"fmt"
	"gofront/dom"
)

func main() {
	el := document.getElementById("x").(dom.Element)
	fmt.Println(fmt.Sprintf("%v|%T", el.id, el))
}
`);
	assertEqual(out, "x|dom.Element");
});

const PLAIN_DTS = `interface Plain { x: number; }
declare const plainVal: Plain;
declare const plainList: Plain[];
declare const plainMap: { [k: string]: Plain };
declare function takePlain(p: Plain): void;
`;
const PLAIN_GLOBALS = {
	plainVal: { x: 1 },
	plainList: [{ x: 2 }],
	plainMap: { a: { x: 3 } },
	takePlain() {},
};

test("a struct holding a slice, map, pointer or func of a local declaration type compiles", () => {
	const out = runWithStdlib(
		`package main

import (
	"fmt"
	"js:./types.d.ts"
)

type S struct{ Ps []Plain }
type M struct{ M map[string]Plain }
type F struct{ F func(Plain) }
type P struct{ P *Plain }
type L [][]Plain
type N struct{ N int }
type Direct struct{ D Plain }

func main() {
	fmt.Println(len(S{Ps: plainList}.Ps))
	fmt.Println(S{Ps: plainList}, M{M: map[string]Plain{}}, F{F: takePlain}, P{}, L{plainList})
	fmt.Println(fmt.Sprintf("%v", N{3}))
	var a any = S{Ps: plainList}
	_, ok := a.(S)
	fmt.Println(ok)
	fmt.Printf("%v|%+v\\n", N{4}, N{5})
	fmt.Println(fmt.Sprintf("%T", Direct{D: plainVal}))
}
`,
		{ "types.d.ts": PLAIN_DTS },
		PLAIN_GLOBALS,
	);
	const lines = out.split("\n");
	assertEqual(lines[0], "1");
	assertEqual(lines[2], "{3}");
	assertEqual(lines[3], "true");
	assertEqual(lines[4], "{4}|{N:5}");
	assertEqual(lines[5], "main.Direct");
	assertEqual(lines.length, 6);
});

test("a pointer to a declaration type held in an interface names its type", () => {
	const out = runWithStdlib(`package main

import (
	"fmt"
	"gofront/dom"
)

func main() {
	el := document.getElementById("x").(dom.Element)
	var p any = &el
	fmt.Println(fmt.Sprintf("%T", p))
}
`);
	assertEqual(out, "*dom.Element");
});

section("fmt of .d.ts host objects, slices and maps");

const HOST_DTS = `interface Plain { x: number; }
declare const plainObj: Plain;
declare const plainList: Plain[];
declare const frozenObj: Plain;
declare const crossWin: Plain;
declare const emptyObj: Plain;
`;

const hostObj = (name) => ({
	toString() {
		return `[object ${name}]`;
	},
});

// A stand-in for a cross-origin window: every operation but identity throws.
function crossOrigin() {
	const boom = () => {
		throw new Error("SecurityError");
	};
	return new Proxy(
		{},
		{
			get: boom,
			has: boom,
			isExtensible: boom,
			ownKeys: boom,
			getOwnPropertyDescriptor: boom,
			getPrototypeOf: boom,
			defineProperty: boom,
		},
	);
}

function runHost(main, globals = {}) {
	return runWithStdlib(
		main,
		{ "types.d.ts": HOST_DTS },
		{
			document: { getElementById: () => hostObj("HTMLDivElement") },
			plainObj: hostObj("Plain"),
			plainList: [hostObj("Plain")],
			...globals,
		},
	);
}

const FMT_HEAD = `package main

import (
	"fmt"
	"gofront/dom"
	"js:./types.d.ts"
)

type Box struct {
	E dom.Element
	P Plain
}

func p(a ...any) { fmt.Println(a...) }

func main() {
	el := document.getElementById("x").(dom.Element)
	_ = el
`;

test("fmt prints the type and value of a .d.ts object, direct and in an any", () => {
	const out = runHost(`${FMT_HEAD}
	var a any = el
	var la any = plainObj
	p(fmt.Sprintf("%T|%v", el, el), fmt.Sprintf("%T|%v", a, a))
	p(fmt.Sprintf("%T|%v", plainObj, plainObj), fmt.Sprintf("%T|%v", la, la))
	fmt.Println(fmt.Sprintf("%v", Box{el, plainObj}))
}
`);
	assertEqual(
		out,
		[
			"dom.Element|[object HTMLDivElement] dom.Element|[object HTMLDivElement]",
			"Plain|[object Plain] Plain|[object Plain]",
			"{[object HTMLDivElement] [object Plain]}",
		].join("\n"),
	);
});

test("fmt prints local .d.ts slices, arrays and maps, direct and in an any", () => {
	const out = runHost(`${FMT_HEAD}
	els := []dom.Element{el}
	var ea any = els
	arr := [1]Plain{plainObj}
	var aa any = arr
	var ll any = plainList
	m := map[string]Plain{"k": plainObj}
	var ma any = m
	fmt.Println(fmt.Sprintf("%T|%v", plainList, plainList), fmt.Sprintf("%T|%v", ll, ll))
	fmt.Println(fmt.Sprintf("%T|%v", arr, arr), fmt.Sprintf("%T|%v", aa, aa))
	fmt.Println(fmt.Sprintf("%T|%v", els, els), fmt.Sprintf("%T|%v", ea, ea))
	fmt.Println(fmt.Sprintf("%T|%v", m, m), fmt.Sprintf("%T|%v", ma, ma))
	var xs any = []Plain{nil, plainObj}
	fmt.Println(fmt.Sprintf("%v", xs))
}
`);
	assertEqual(
		out,
		[
			"[]Plain|[[object Plain]] []Plain|[[object Plain]]",
			"[1]Plain|[[object Plain]] [1]Plain|[[object Plain]]",
			"[]dom.Element|[[object HTMLDivElement]] []dom.Element|[[object HTMLDivElement]]",
			"map[string]Plain|map[k:[object Plain]] map[string]Plain|map[k:[object Plain]]",
			"[<nil> [object Plain]]",
		].join("\n"),
	);
});

test("fmt prints a map of local .d.ts objects whose JS shape reads as a map", () => {
	const out = runHost(
		`${FMT_HEAD}
	m := map[string]Plain{"k": plainObj}
	fmt.Println(fmt.Sprintf("%T|%v", m, m))
	var ma any = m
	fmt.Println(fmt.Sprintf("%T|%v", ma, ma))
}
`,
		{ plainObj: { toString: () => "P" } },
	);
	assertEqual(out, "map[string]Plain|map[k:P]\nmap[string]Plain|map[k:P]");
});

test("fmt prints nil .d.ts slices, maps and objects", () => {
	const out = runHost(`${FMT_HEAD}
	var nl []Plain
	var nla any = nl
	var nm map[string]Plain
	var nma any = nm
	var ne dom.Element
	var f any = func() {}
	fmt.Println(fmt.Sprintf("%T|%v", nl, nl), fmt.Sprintf("%T|%v", nla, nla))
	fmt.Println(fmt.Sprintf("%T|%v", nm, nm), fmt.Sprintf("%T|%v", nma, nma))
	fmt.Println(fmt.Sprintf("%T|%v", ne, ne), f == nil)
}
`);
	assertEqual(
		out,
		[
			"[]Plain|[] []Plain|[]",
			"map[string]Plain|map[] map[string]Plain|map[]",
			"dom.Element|<nil> false",
		].join("\n"),
	);
});

test("fmt of a frozen or cross-origin .d.ts object neither mutates nor throws", () => {
	const frozen = Object.freeze(hostObj("Frozen"));
	const cross = crossOrigin();
	const out = runHost(
		`${FMT_HEAD}
	var fa any = frozenObj
	var ca any = crossWin
	fmt.Println(fmt.Sprintf("%T|%v", fa, fa))
	fmt.Println(fmt.Sprintf("%T", ca), fmt.Sprintf("%T", crossWin))
	_ = fmt.Sprintf("%v", ca)
	_ = fmt.Sprintf("%v", Box{P: crossWin})
}
`,
		{ frozenObj: frozen, crossWin: cross },
	);
	assertEqual(out, "Plain|[object Frozen]\nPlain Plain");
	assertEqual(Object.getOwnPropertyNames(frozen).join(), "toString");
});

test("fmt %s, %d and %p of a .d.ts object, direct and in an any", () => {
	const out = runHost(`${FMT_HEAD}
	var a any = plainObj
	var l any = plainList
	fmt.Println(fmt.Sprintf("%s|%s", plainObj, a))
	fmt.Println(fmt.Sprintf("%d|%d", plainObj, a))
	fmt.Println(fmt.Sprintf("%p", l)[:2], fmt.Sprintf("%p", plainList)[:2])
	fmt.Println(fmt.Sprintf("%p", l) == fmt.Sprintf("%p", plainList))
	var e any = map[string]Plain{"k": plainObj}
	fmt.Println(fmt.Sprintf("%s", e))
}
`);
	assertEqual(
		out,
		[
			"[object Plain]|[object Plain]",
			"%!d(Plain=[object Plain])|%!d(Plain=[object Plain])",
			"0x 0x",
			"true",
			"map[k:[object Plain]]",
		].join("\n"),
	);
});

test("fmt prints nested composites of .d.ts elements held in an any", () => {
	const frozen = Object.freeze(hostObj("Frozen"));
	const out = runHost(
		`${FMT_HEAD}
	type S struct{ L []Plain }
	var a any = []Plain{crossWin, frozenObj}
	fmt.Println(a)
	var b any = []map[string]Plain{{"k": plainObj}}
	var c any = S{[]Plain{plainObj}}
	fmt.Println(b, c)
	fmt.Printf("%v %s\\n", b, c)
}
`,
		{ crossWin: crossOrigin(), frozenObj: frozen },
	);
	assertEqual(
		out,
		[
			"[[object] [object Frozen]]",
			"[map[k:[object Plain]]] {[[object Plain]]}",
			"[map[k:[object Plain]]] {[[object Plain]]}",
		].join("\n"),
	);
});

// One nested form of `.d.ts` elements held in an any, printed with %v, %+v,
// %s and %T: a local type's form (`Plain`), then the same form of
// dom.Element. Addresses print as 0x?.
function nestedForm(plainForm, elForm) {
	const out = runHost(`${FMT_HEAD}
	elList := []dom.Element{el}
	pl := plainList
	_, _ = elList, pl
	var a any = ${plainForm}
	var b any = ${elForm}
	fmt.Printf("%v|%+v|%s|%T\\n", a, a, a, a)
	fmt.Printf("%v|%+v|%s|%T\\n", b, b, b, b)
}
`);
	return out.replace(/0x[0-9a-f]+/g, "0x?").split("\n");
}

test("fmt prints a slice of pointers to .d.ts slices held in an any", () => {
	const [a, b] = nestedForm("[]*[]Plain{&pl}", "[]*[]dom.Element{&elList}");
	assertEqual(a, "[0x?]|[0x?]|[%!s(*[]Plain=&[[object Plain]])]|[]*[]Plain");
	assertEqual(
		b,
		"[0x?]|[0x?]|[%!s(*[]dom.Element=&[[object HTMLDivElement]])]|[]*[]dom.Element",
	);
});

test("fmt prints a map of structs holding .d.ts slices held in an any", () => {
	const [a, b] = nestedForm(
		'map[string]struct{ L []Plain }{"m": {plainList}}',
		'map[string]struct{ L []dom.Element }{"m": {elList}}',
	);
	assertEqual(
		a,
		"map[m:{[[object Plain]]}]|map[m:{L:[[object Plain]]}]|map[m:{[[object Plain]]}]|map[string]struct { L []Plain }",
	);
	assertEqual(
		b,
		"map[m:{[[object HTMLDivElement]]}]|map[m:{L:[[object HTMLDivElement]]}]|map[m:{[[object HTMLDivElement]]}]|map[string]struct { L []dom.Element }",
	);
});

test("fmt prints a slice of structs holding a .d.ts object held in an any", () => {
	const [a, b] = nestedForm(
		"[]struct{ P Plain }{{plainObj}}",
		"[]struct{ P dom.Element }{{el}}",
	);
	assertEqual(
		a,
		"[{[object Plain]}]|[{P:[object Plain]}]|[{[object Plain]}]|[]struct { P Plain }",
	);
	assertEqual(
		b,
		"[{[object HTMLDivElement]}]|[{P:[object HTMLDivElement]}]|[{[object HTMLDivElement]}]|[]struct { P dom.Element }",
	);
});

test("fmt prints an anonymous struct holding a .d.ts slice held in an any", () => {
	const [a, b] = nestedForm(
		"struct{ L []Plain }{plainList}",
		"struct{ L []dom.Element }{elList}",
	);
	assertEqual(
		a,
		"{[[object Plain]]}|{L:[[object Plain]]}|{[[object Plain]]}|struct { L []Plain }",
	);
	assertEqual(
		b,
		"{[[object HTMLDivElement]]}|{L:[[object HTMLDivElement]]}|{[[object HTMLDivElement]]}|struct { L []dom.Element }",
	);
});

test("fmt prints a pointer to a struct holding a .d.ts object held in an any", () => {
	const [a, b] = nestedForm(
		"&struct{ P Plain }{plainObj}",
		"&struct{ P dom.Element }{el}",
	);
	assertEqual(
		a,
		"&{[object Plain]}|&{P:[object Plain]}|&{[object Plain]}|*struct { P Plain }",
	);
	assertEqual(
		b,
		"&{[object HTMLDivElement]}|&{P:[object HTMLDivElement]}|&{[object HTMLDivElement]}|*struct { P dom.Element }",
	);
});

test("fmt prints a pointer to a .d.ts slice held in an any", () => {
	const [a, b] = nestedForm("&pl", "&elList");
	assertEqual(
		a,
		"&[[object Plain]]|&[[object Plain]]|&[[object Plain]]|*[]Plain",
	);
	assertEqual(
		b,
		"&[[object HTMLDivElement]]|&[[object HTMLDivElement]]|&[[object HTMLDivElement]]|*[]dom.Element",
	);
});

test("fmt prints named composites of .d.ts values and cross-origin elements in an any", () => {
	const head = FMT_HEAD.replace(
		"type Box struct",
		"type S struct{ L []Plain }\ntype MySL []Plain\n\ntype Box struct",
	);
	const out = runHost(
		`${head}
	var s any = S{plainList}
	var ps any = &S{plainList}
	var c any = struct{ P Plain }{crossWin}
	var m any = map[string][]Plain{"c": {crossWin}}
	fmt.Printf("%v|%+v|%d|%T\\n", s, s, s, s)
	fmt.Printf("%v|%T\\n", ps, ps)
	fmt.Printf("%v|%+v|%T\\n", c, c, c)
	fmt.Printf("%v|%T\\n", m, m)
	var l any = MySL{plainObj}
	fmt.Printf("%v|%d|%T\\n", l, l, l)
}
`,
		{ crossWin: crossOrigin() },
	);
	assertEqual(
		out,
		[
			"{[[object Plain]]}|{L:[[object Plain]]}|{[%!d(Plain=[object Plain])]}|main.S",
			"&{[[object Plain]]}|*main.S",
			"{[object]}|{P:[object]}|struct { P Plain }",
			"map[c:[[object]]]|map[string][]Plain",
			"[[object Plain]]|[%!d(Plain=[object Plain])]|main.MySL",
		].join("\n"),
	);
});

test("%p of a .d.ts object is its address, direct and in an any", () => {
	const out = runHost(
		`${FMT_HEAD}
	var a any = plainObj
	p1, p2, pe := fmt.Sprintf("%p", plainObj), fmt.Sprintf("%p", a), fmt.Sprintf("%p", el)
	pc := fmt.Sprintf("%p", crossWin)
	fmt.Println(p1[:2], pe[:2], pc[:2], p1 == p2, p1 != pe, pc != p1)
}
`,
		{ crossWin: crossOrigin() },
	);
	assertEqual(out, "0x 0x 0x true true true");
});

test("%p of a nil .d.ts slice or map in an any is 0x0", () => {
	const out = runHost(`${FMT_HEAD}
	var nl []Plain
	var nm map[string]Plain
	var nel []dom.Element
	var nem map[string]dom.Element
	var a, b, c, d any = nl, nm, nel, nem
	fmt.Println(fmt.Sprintf("%p %p %p %p", a, b, c, d))
	fmt.Printf("%v %v %#v\\n", a, b, a)
}
`);
	assertEqual(out, ["0x0 0x0 0x0 0x0", "[] map[] []Plain(nil)"].join("\n"));
});

test("fmt prints nil .d.ts slices nested in an any as [] and sorts number keys", () => {
	const out = runHost(`${FMT_HEAD}
	var s any = [][]Plain{nil, plainList}
	var m any = map[string][]Plain{"a": nil, "b": plainList}
	var k any = map[int]Plain{10: plainObj, 2: plainObj}
	var n any = map[string]map[string]Plain{"a": nil}
	var ps any = []*Plain{nil}
	fmt.Println(s)
	fmt.Println(m)
	fmt.Println(k)
	fmt.Println(n, ps)
}
`);
	assertEqual(
		out,
		[
			"[[] [[object Plain]]]",
			"map[a:[] b:[[object Plain]]]",
			"map[2:[object Plain] 10:[object Plain]]",
			"map[a:map[]] [<nil>]",
		].join("\n"),
	);
});

test("fmt names local .d.ts types another file or a namespace declares, and another package's", () => {
	const out = withTempDir(
		{
			"main.go": `package main

import (
	"fmt"
	"./lib"
	"js:./types.d.ts"
)

func main() {
	var a any = struct{ L []Plain }{plainList}
	var b any = &struct{ I N.Item }{item}
	fmt.Printf("%v|%T %v|%T\\n", a, a, b, b)
	fmt.Printf("%v|%T\\n", lib.Get(), lib.Get())
	other()
}
`,
			"other.go": `package main

import (
	"fmt"
	"js:./other.d.ts"
)

func other() {
	var o any = struct{ P Plain }{otherObj}
	fmt.Printf("%v|%T\\n", o, o)
}
`,
			"lib/lib.go": `package lib

import "js:../types.d.ts"

func Get() any { return &plainList }
`,
			"types.d.ts": `${HOST_DTS}declare namespace N { interface Item { y: number; } }
declare const item: N.Item;
`,
			"other.d.ts": `interface Plain { z: string; }
declare const otherObj: Plain;
`,
		},
		(dir) => {
			const { res, errors } = toCompileResult(() => compileDir(dir));
			assertEqual(errors.map((e) => e.message).join(), "");
			return runJs(res.js, {
				plainList: [hostObj("Plain")],
				item: hostObj("Item"),
				otherObj: hostObj("Other"),
			});
		},
	);
	assertEqual(
		out,
		[
			"{[[object Plain]]}|struct { L []Plain } &{[object Item]}|*struct { I Item }",
			"&[[object Plain]]|*[]Plain",
			"{[object Other]}|struct { P Plain }",
		].join("\n"),
	);
});

// A package `lib` that formats a value of a local `.d.ts` type (so its
// generated file names that type), with `main.go` as given.
function withFmtLib(main, run) {
	return withTempDir(
		{
			"main.go": main,
			"lib/lib.go": `package lib

import (
	"fmt"
	"js:../types.d.ts"
)

func Show() { var a any = []Plain{plainObj}; fmt.Printf("%v|%T\\n", a, a) }
`,
			"types.d.ts": HOST_DTS,
		},
		(dir) => run(toCompileResult(() => compileDir(dir))),
	);
}

// The names fmt's generated file gave a local `.d.ts` type: the current one
// and an earlier spelling.
const HOST_NAMES = ["_gf_dts_0", "Plain__DTS_0"];

test("the name fmt gives a local .d.ts type is not exported to importers", () => {
	for (const name of HOST_NAMES) {
		const errors = withFmtLib(
			`package main

import (
	"fmt"
	"./lib"
)

func main() {
	lib.Show()
	var x lib.${name}
	fmt.Printf("%v|%T\\n", x, x)
}
`,
			({ errors }) => errors,
		);
		assertErrorContains(errors, name);
	}
});

test("the name fmt gives a local .d.ts type is not dot-imported", () => {
	for (const name of HOST_NAMES) {
		const errors = withFmtLib(
			`package main

import (
	"fmt"
	. "./lib"
)

func main() {
	Show()
	var x ${name}
	fmt.Printf("%v|%T\\n", x, x)
}
`,
			({ errors }) => errors,
		);
		assertErrorContains(errors, `Unknown type '${name}'`);
		const out = withFmtLib(
			`package main

import (
	"fmt"
	. "./lib"
)

type ${name} struct{ X int }

func main() {
	Show()
	var x ${name} = ${name}{X: 7}
	fmt.Printf("%v|%T\\n", x, x)
}
`,
			({ res, errors }) => {
				assertEqual(errors.map((e) => e.message).join(), "");
				return runJs(res.js, { plainObj: hostObj("Plain") });
			},
		);
		assertEqual(out, `[[object Plain]]|[]Plain\n{7}|main.${name}`);
	}
});

test("the name fmt gives a local .d.ts type never takes a name the package declares", () => {
	const out = runHost(`${FMT_HEAD}
	var a any = []Plain{plainObj}
	var b any = []Plain__DTS_0{{X: 7}}
	var c any = []_gf_dts_0{{Y: 8}}
	type _gf_dts_1 struct{ Z int }
	var d any = []_gf_dts_1{{Z: 9}}
	var _gf_dts_2 = 3
	fmt.Printf("%v|%T\\n", a, a)
	fmt.Printf("%v|%T\\n", b, b)
	fmt.Printf("%v|%T\\n", c, c)
	fmt.Printf("%v|%T|%v\\n", d, d, _gf_dts_2+_gf_dts_3)
}

type Plain__DTS_0 struct{ X int }
type _gf_dts_0 struct{ Y int }

const _gf_dts_3 = 1
`);
	assertEqual(
		out,
		[
			"[[object Plain]]|[]Plain",
			"[{7}]|[]main.Plain__DTS_0",
			"[{8}]|[]main._gf_dts_0",
			"[{9}]|[]main._gf_dts_1|4",
		].join("\n"),
	);
});

// Compiles `main.go` (FMT_HEAD's imports plus `./printer`) whose values reach
// fmt through another package's `Log(v any)` and generic `Wrap[T]`, and runs
// it. A struct prints there when `main` formats an `any` itself (its lookup
// describes the types it boxes).
function runViaPrinter(body, globals = {}) {
	const main = FMT_HEAD.replace('"fmt"\n', '"fmt"\n\t"./printer"\n').replace(
		"func p(a ...any) { fmt.Println(a...) }\n",
		"",
	);
	const { res, errors } = withTempDir(
		{
			"main.go": `${main}${body}`,
			"printer/printer.go": `package printer

import "fmt"

func Log(v any) { fmt.Printf("%v|%+v|%s\\n", v, v, v) }

func Wrap[T any](v T) any { return v }
`,
			"types.d.ts": HOST_DTS,
		},
		(dir) => toCompileResult(() => compileDir(dir)),
	);
	assertEqual(errors.map((e) => e.message).join(), "");
	return runJs(res.js, {
		document: { getElementById: () => hostObj("HTMLDivElement") },
		plainObj: hostObj("Plain"),
		plainList: [hostObj("Plain")],
		...globals,
	});
}

test("fmt through another package prints nil .d.ts slices and maps nested in an any as empty and sorts number keys", () => {
	// Without and with a lookup of the types main boxes.
	for (const [lookup, head] of [
		[false, "\t_ = fmt.Sprint()\n"],
		[true, "\tvar z any = 0\n\tfmt.Println(z)\n"],
	]) {
		const out = runViaPrinter(`${head}	printer.Log([][]Plain{nil, plainList})
	printer.Log(map[string][]Plain{"a": nil, "b": plainList})
	printer.Log(map[string]map[string]Plain{"a": nil})
	printer.Log(map[int]Plain{10: plainObj, 2: plainObj})
	printer.Log(map[float64]Plain{10.5: plainObj, 2: plainObj})
	printer.Log(map[bool]Plain{true: plainObj, false: plainObj})
	printer.Log(map[string]Plain{"b": plainObj, "a": plainObj})
	printer.Log([]*Plain{nil})
	printer.Log(printer.Wrap([][]dom.Element{nil, {el}}))
	printer.Log(printer.Wrap(map[int][]dom.Element{10: nil, 2: {el}}))
	var nl []Plain
	var nm map[string]Plain
	printer.Log(nl)
	printer.Log(nm)
}
`);
		// %v, %+v and %s. Without a lookup the value is undescribed (as a
		// []*int's is): %s prints what %v does, keys and nil pointers alike.
		const row = (v, s = v) => `${v}|${v}|${lookup ? s : v}`;
		const P = "[object Plain]";
		const E = "[object HTMLDivElement]";
		assertEqual(
			out.replace(/^0\n/, ""),
			[
				row(`[[] [${P}]]`),
				row(`map[a:[] b:[${P}]]`),
				row("map[a:map[]]"),
				row(`map[2:${P} 10:${P}]`, `map[%!s(int=2):${P} %!s(int=10):${P}]`),
				row(
					`map[2:${P} 10.5:${P}]`,
					`map[%!s(float64=2):${P} %!s(float64=10.5):${P}]`,
				),
				row(
					`map[false:${P} true:${P}]`,
					`map[%!s(bool=false):${P} %!s(bool=true):${P}]`,
				),
				row(`map[a:${P} b:${P}]`),
				row("[<nil>]", "[%!s(*Plain=<nil>)]"),
				row(`[[] [${E}]]`),
				row(`map[2:[${E}] 10:[]]`),
				row("[]"),
				row("map[]"),
			].join("\n"),
		);
	}
});

test("fmt through another package prints nested forms of .d.ts values", () => {
	const forms = [
		["[]*[]Plain{&pl}", "[]*[]dom.Element{&elList}"],
		[
			'map[string]struct{ L []Plain }{"m": {plainList}}',
			'map[string]struct{ L []dom.Element }{"m": {elList}}',
		],
		["[]struct{ P Plain }{{plainObj}}", "[]struct{ P dom.Element }{{el}}"],
		["struct{ L []Plain }{plainList}", "struct{ L []dom.Element }{elList}"],
		["&struct{ P Plain }{plainObj}", "&struct{ P dom.Element }{el}"],
		["&pl", "&elList"],
	];
	const out = runViaPrinter(`	elList := []dom.Element{el}
	pl := plainList
	var z any = 0
	_, _ = elList, pl
	fmt.Println(z)
${forms.map(([a, b]) => `\tprinter.Log(${a})\n\tprinter.Log(${b})\n`).join("")}}
`)
		.replace(/0x[0-9a-f]+/g, "0x?")
		.split("\n")
		.slice(1);
	const P = "[object Plain]";
	const E = "[object HTMLDivElement]";
	const want = (o) => [
		`[0x?]|[0x?]|[%!s(*[]${o === P ? "Plain" : "dom.Element"}=&[${o}])]`,
		`map[m:{[${o}]}]|map[m:{L:[${o}]}]|map[m:{[${o}]}]`,
		`[{${o}}]|[{P:${o}}]|[{${o}}]`,
		`{[${o}]}|{L:[${o}]}|{[${o}]}`,
		`&{${o}}|&{P:${o}}|&{${o}}`,
		`&[${o}]|&[${o}]|&[${o}]`,
	];
	const w = want(P);
	const we = want(E);
	assertEqual(out.join("\n"), w.flatMap((line, i) => [line, we[i]]).join("\n"));
});

test("a .d.ts object whose toString is empty is still a host value for %v, %s and %p", () => {
	const out = runHost(
		`${FMT_HEAD}
	var a any = emptyObj
	fmt.Printf("%v|%s|%T|%p\\n", emptyObj, emptyObj, emptyObj, emptyObj)
	fmt.Printf("%v|%s|%T|%p\\n", a, a, a, a)
	fmt.Printf("%d|%x\\n", emptyObj, a)
	fmt.Println(emptyObj, a, []Plain{emptyObj})
	var b any = Box{el, emptyObj}
	fmt.Printf("%v|%+v\\n", b, b)
}
`,
		{ emptyObj: { toString: () => "" } },
	);
	assertEqual(
		out.replace(/0x[0-9a-f]+/g, "0x?"),
		[
			"||Plain|0x?",
			"||Plain|0x?",
			"%!d(Plain=)|%!x(Plain=)",
			"  []",
			"{[object HTMLDivElement] }|{E:[object HTMLDivElement] P:}",
		].join("\n"),
	);
});

test("== on structs and arrays holding a cross-origin .d.ts object compares it by identity", () => {
	const out = runHost(
		`${FMT_HEAD}
	type SAny struct{ X any }
	c, o := crossWin, plainObj
	fmt.Println(SAny{c} == SAny{c}, Box{P: c} == Box{P: c}, [1]any{c} == [1]any{c}, any([1]any{c}) == any([1]any{c}))
	fmt.Println(SAny{o} == SAny{c}, SAny{c} == SAny{o}, Box{P: o} != Box{P: c})
}
`,
		{ crossWin: crossOrigin() },
	);
	assertEqual(out, "true true true true\nfalse false true");
});

test("a cross-origin .d.ts object keys a map by identity, also through maps.Clone", () => {
	const out = runHost(
		`${FMT_HEAD}
	type SAny struct{ X any }
	c, o := crossWin, plainObj
	m := map[any]int{c: 1, o: 2, 1: 3, "1": 4}
	m[c]++
	n := maps.Clone(m)
	fmt.Println(len(m), m[c], m[o], len(n), n[c], n[o], n[1], n["1"])
	s := map[SAny]int{{c}: 1, {o}: 2}
	s[SAny{c}] += 5
	b := map[Box]int{{P: c}: 1, {P: o}: 2}
	b[Box{P: c}] += 5
	a := map[[1]any]int{{c}: 1, {o}: 2}
	a[[1]any{c}] += 5
	fmt.Println(len(s), s[SAny{c}], s[SAny{o}], len(b), b[Box{P: c}], len(a), a[[1]any{c}])
	for k := range n {
		if k == any(c) {
			fmt.Println("found the window")
		}
	}
}
`.replace('"fmt"', '"fmt"\n\t"maps"'),
		{ crossWin: crossOrigin() },
	);
	assertEqual(out, "4 2 2 4 2 2 3 4\n2 6 2 2 6 2 6\nfound the window");
});

test("boxing a .d.ts object leaves it unmodified", () => {
	const obj = hostObj("Plain");
	const out = runHost(
		`${FMT_HEAD}
	var a any = plainObj
	b := Box{P: plainObj}
	var c any = b
	fmt.Println(fmt.Sprintf("%T", a), fmt.Sprintf("%v", c))
	defer func() { fmt.Println(recover()) }()
	_ = a.([]int)
}
`,
		{ plainObj: obj },
	);
	assertContains(out, "Plain {<nil> [object Plain]}");
	assertContains(out, "interface {} is Plain, not []int");
	assertEqual(Object.getOwnPropertyNames(obj).join(), "toString");
});

const FMT_TYPES_HEAD = `package main

import (
	"fmt"
	"js:./types.d.ts"
)

type PL []Plain
type D struct{ L []Plain }
type G struct{ M map[string]Plain }
type H struct{ S struct{ L []Plain } }

func main() {
`;

test("%p of a local .d.ts slice or map keeps its identity and its type tag", () => {
	const out = runHost(`${FMT_TYPES_HEAD}
	var ll any = plainList
	m := map[string]Plain{"k": plainObj}
	var ma any = m
	a, b := fmt.Sprintf("%p", plainList), fmt.Sprintf("%p", plainList)
	c := fmt.Sprintf("%p", m)
	fmt.Println(a == b, a != "0x0", c != "0x0", c != a, fmt.Sprintf("%p", m) == c)
	var nl []Plain
	fmt.Println(fmt.Sprintf("%p", nl), fmt.Sprintf("%T %T", ll, ma))
	_, ok := ll.([]Plain)
	pl := PL(plainList)
	_ = fmt.Sprintf("%v %p", pl, pl)
	var pa any = pl
	_, isPL := pa.(PL)
	fmt.Println(ok, isPL, fmt.Sprintf("%T", pa))
}
`);
	assertEqual(
		out,
		[
			"true true true true true",
			"0x0 []Plain map[string]Plain",
			"true true main.PL",
		].join("\n"),
	);
});

test("fmt prints a struct holding local .d.ts slices and maps by its fields", () => {
	const out = runHost(`${FMT_TYPES_HEAD}
	b := D{plainList}
	fmt.Println(fmt.Sprintf("%v|%+v", b, b))
	fmt.Println(fmt.Sprintf("%v", G{map[string]Plain{"k": plainObj}}))
	fmt.Println(fmt.Sprintf("%v %v", &b, []D{b}))
	var bb any = b
	fmt.Println(fmt.Sprintf("%v|%T", bb, bb))
	h := H{}
	fmt.Println(fmt.Sprintf("%v %v", D{}, h))
	h.S.L = plainList
	fmt.Println(fmt.Sprintf("%+v", h))
}
`);
	assertEqual(
		out,
		[
			"{[[object Plain]]}|{L:[[object Plain]]}",
			"{map[k:[object Plain]]}",
			"&{[[object Plain]]} [{[[object Plain]]}]",
			"{[[object Plain]]}|main.D",
			"{[]} {{[]}}",
			"{S:{L:[[object Plain]]}}",
		].join("\n"),
	);
});

test("only a program that boxes a .d.ts value gets the host boxing helper", () => {
	const compile = (main) => {
		const { res, errors } = withTempDir(
			{ "main.go": main, "types.d.ts": HOST_DTS },
			(dir) => toCompileResult(() => compileDir(dir)),
		);
		assertEqual(errors.map((e) => e.message).join(), "");
		return res.js;
	};
	const plain = compile(`package main

func take(v any) { println(v != nil) }

func main() { take([]int{1}) }
`);
	assertContains(plain, "__ity(");
	assert(!plain.includes("__gfHostT"), "no host side table");
	const host = compile(`package main

import "js:./types.d.ts"

func take(v any) { println(v != nil) }

func main() { take(plainObj) }
`);
	assertContains(host, '__ityh(plainObj, "Plain")');
});

test("the host fmt intrinsics are declared and compile on js and wasm", () => {
	assertEqual(INTRINSICS.get("fmt_host_type"), "func(any) string");
	assertEqual(INTRINSICS.get("fmt_host_value"), "func(any, bool) string");
	const main = `package main

import "fmt"

func main() {
	var a any = []int{1}
	fmt.Println(fmt.Sprintf("%T|%v", a, a))
}
`;
	for (const target of ["js", "wasm"]) {
		const { res, errors } = withTempDir(
			{ "main.go": `//gofront:target ${target}\n${main}` },
			(dir) => toCompileResult(() => compileDir(dir)),
		);
		assertEqual(errors.map((e) => e.message).join(), "");
		if (target === "wasm") assert(res.wasm?.length > 0, "wasm output");
	}
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
