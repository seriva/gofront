// GoFront test suite — typed browser globals
//
// `document`, `window`, `fetch` and the other Web API globals are typed from
// the generated `gofront/*` declarations, so their member chains are checked.
// The ECMAScript built-ins (`Math`, `JSON`, ...) are not defined in WebIDL and
// stay JS-dynamic.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	declarationStats,
	loadDeclarationPackage,
} from "../../../src/resolver.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import {
	anyKind,
	BROWSER_GLOBALS,
	ES_BUILTIN_GLOBALS,
} from "../../../src/typechecker/types.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertErrorContains,
	compile,
	compileDir,
	compileDts,
	runJs,
	section,
	summarize,
	test,
	toCompileResult,
	withTempDir,
} from "../helpers.js";

const body = (src) => `package main\n\n${src}\n`;

section("Typed browser globals — reads");

test("document.getElementById is typed", () => {
	const { errors } = compile(
		body(`func main() {
	var id string = document.getElementById("x").id
	_ = id
}`),
	);
	assertEqual(errors.length, 0);
});

test("a member the element type lacks needs an assertion first", () => {
	const { errors } = compile(
		body(`func main() {
	_ = document.getElementById("x").value
}`),
	);
	assertErrorContains(errors, "No member 'value'");
});

test("an assertion to a declared element type reads its members", () => {
	const { errors } = compile(
		body(`import "gofront/dom"

func main() {
	var v string = document.getElementById("x").(dom.HTMLInputElement).value
	_ = v
}`),
	);
	assertEqual(errors.length, 0);
});

test("a misspelled member is rejected", () => {
	const { errors } = compile(
		body(`func main() {
	_ = document.getElementByID("x")
}`),
	);
	assertErrorContains(errors, "No member 'getElementByID'");
});

test("a misspelled member of a global function result is rejected", () => {
	const { errors } = compile(
		body(`async func main() {
	resp := await fetch("/x")
	_ = resp.okay
}`),
	);
	assertErrorContains(errors, "No member 'okay'");
});

test("await fetch(url) is a fetch.Response", () => {
	const { errors } = compile(
		body(`import "gofront/fetch"

async func main() {
	resp := await fetch("/x")
	var r fetch.Response = resp
	var ok bool = resp.ok
	var text string = await resp.text()
	_, _, _ = r, ok, text
}`),
	);
	assertEqual(errors.length, 0);
});

test("a window is comparable to nil", () => {
	const { errors } = compile(
		body(`func main() {
	if window == nil {
		println("no window")
	}
	if document == nil {
		println("no document")
	}
}`),
	);
	assertEqual(errors.length, 0);
});

test("window.innerWidth is an int", () => {
	const { errors } = compile(
		body(`func main() {
	var w int = window.innerWidth
	_ = w
}`),
	);
	assertEqual(errors.length, 0);
});

test("window.innerWidth is not a float64", () => {
	const { errors } = compile(
		body(`func main() {
	var f float64 = window.innerWidth
	_ = f
}`),
	);
	assertErrorContains(errors, "cannot use");
});

test("window.innerWidth * 0.5 is rejected", () => {
	const { errors } = compile(
		body(`func main() {
	_ = window.innerWidth * 0.5
}`),
	);
	assertErrorContains(errors, "0.5");
});

test("a global function checks its arguments", () => {
	const { errors } = compile(
		body(`func main() {
	setTimeout(func() {}, "soon")
}`),
	);
	assertErrorContains(errors, "cannot use");
});

test("a Go function is a timer or animation frame callback", () => {
	const { js, errors } = compile(
		body(`func tick(t float64) { requestAnimationFrame(tick) }

func main() {
	id := setTimeout(func() {}, 10)
	clearTimeout(id)
	requestAnimationFrame(tick)
}`),
	);
	assertEqual(errors.length, 0);
	assert(!js.includes("__ity"), "tagged a callback handed to the browser");
});

test("a localStorage read compares to nil and works as a string", () => {
	const { errors } = compile(
		body(`import "strings"

func main() {
	raw := localStorage.getItem("todos")
	if raw == nil {
		return
	}
	_ = strings.TrimSpace(raw)
}`),
	);
	assertEqual(errors.length, 0);
});

test("a typed global is emitted as the global itself", () => {
	const { js, errors } = compile(
		body(`func main() {
	el := document.getElementById("x")
	el.textContent = "hi"
	window.addEventListener("resize", func() {})
}`),
	);
	assertEqual(errors.length, 0);
	assert(js.includes('document.getElementById("x")'), js);
	assert(!/\bimport\b/.test(js), "emitted an import");
});

section("Typed browser globals — ECMAScript built-ins stay dynamic");

test("JSON.stringify and arithmetic on Math.random() stay permissive", () => {
	const { errors } = compile(
		body(`func main() {
	s := JSON.stringify([]int{1})
	x := Math.random() * 2
	var n int = JSON.parse("1")
	_, _, _ = s, x, n
}`),
	);
	assertEqual(errors.length, 0);
});

test("a named basic value reaches console.log as itself", () => {
	const { js, errors } = compile(
		body(`type Level int

func main() {
	console.log(Level(1))
}`),
	);
	assertEqual(errors.length, 0);
	assert(js.includes("console.log(1)"), js);
});

test("a struct value is not boxed as a Go interface value for a browser call", () => {
	const { js, errors } = compile(
		body(`type P struct{ X int }

func main() {
	p := P{X: 1}
	console.log(p)
}`),
	);
	assertEqual(errors.length, 0);
	assert(js.includes("console.log(p"), js);
	assert(!js.includes("__ifv"), "boxed a value handed to the browser");
});

section("Typed browser globals — table");

// A checker whose declaration loader reads the real stdlib.
function webChecker() {
	const checker = new TypeChecker();
	checker.setDeclarationLoader((name) => loadDeclarationPackage(name));
	return checker;
}

test("no WebIDL-defined browser global is a plain any", () => {
	const checker = webChecker();
	const untyped = [...BROWSER_GLOBALS].filter(
		(g) => !ES_BUILTIN_GLOBALS.has(g) && anyKind(checker.universe.lookup(g)),
	);
	assertEqual(untyped.join(","), "");
});

test("the ECMAScript built-ins are the 18 globals that stay any", () => {
	const checker = webChecker();
	assertEqual(ES_BUILTIN_GLOBALS.size, 18);
	for (const g of ES_BUILTIN_GLOBALS) {
		assert(BROWSER_GLOBALS.has(g), `${g} is not a browser global`);
		assertEqual(anyKind(checker.universe.lookup(g)), "dynamic");
	}
});

section("Typed browser globals — loading");

// A stdlib tree whose `dom` declares just the types the globals below read.
const FIXTURE_DOM = `interface Window {
	readonly document: Document;
	readonly innerWidth: int;
}
interface Document {
	readonly title: string;
}
`;

function loaded(src) {
	return withTempDir(
		{
			"stdlib/gofront/dom/dom.d.ts": FIXTURE_DOM,
			"app/main.go": src,
		},
		(dir) => {
			const before = declarationStats.parsed;
			const out = toCompileResult(() =>
				compileDir(join(dir, "app"), { stdlibRoot: join(dir, "stdlib") }),
			);
			return { ...out, parsed: declarationStats.parsed - before };
		},
	);
}

test("a println-only program loads no declaration file", () => {
	const { errors, parsed } = loaded(
		body(`func main() {
	println("ok")
}`),
	);
	assertEqual(errors.length, 0);
	assertEqual(parsed, 0);
});

test("a program that reads a typed global loads the declarations once", () => {
	const { errors, parsed } = loaded(
		body(`func main() {
	var t string = document.title
	var w int = window.innerWidth
	_, _ = t, w
}`),
	);
	assertEqual(errors.length, 0);
	assertEqual(parsed, 1);
});

section("Typed browser globals — operations on resolved values");

for (const [name, op, want] of [
	["indexing", "_ = el[0]", "Cannot index type dom.Element"],
	["slicing", "_ = el[0:1]", "Cannot slice type dom.Element"],
	["calling", "el()", "Cannot call non-function type dom.Element"],
	["ranging", "for range el {}", "cannot range over el"],
	["testing", "if el {}", "non-boolean condition"],
]) {
	test(`${name} an element read from a call is rejected`, () => {
		const { errors } = compile(
			body(`import "gofront/dom"

func main() {
	el := document.getElementById("x")
	${op}
}`),
		);
		assertErrorContains(errors, want);
	});
}

test("ranging over an element or a collection parameter is rejected", () => {
	const { errors } = compile(
		body(`import "gofront/dom"

func f(el dom.Element) {
	for range el {}
}

func g(ch dom.HTMLCollection) {
	for range ch {}
}`),
	);
	assertErrorContains(errors, "cannot range over el");
	assertErrorContains(errors, "cannot range over ch");
});

test("a slice of browser values typed through a member is that type's slice", () => {
	const { errors } = compile(
		body(`import "gofront/dom"

func f(n dom.NotRestoredReasons) {
	var xs []dom.NotRestoredReasons = n.children
	_ = xs
}`),
	);
	assertEqual(errors.length, 0);
});

test("a member of an element read from a call is still read", () => {
	const { errors } = compile(
		body(`func main() {
	el := document.getElementById("x")
	var id string = el.id
	_ = id
}`),
	);
	assertEqual(errors.length, 0);
});

section("Typed browser globals — operators");

const OPS_PRELUDE = `import "gofront/dom"

func f(w dom.Window, w2 dom.Window, e dom.Element, n dom.Node, d dom.Document) {`;

for (const [op, want] of [
	["_ = window + 1", "mismatched types dom.Window and untyped int"],
	["_ = w + 1", "mismatched types dom.Window and untyped int"],
	["w += 1", "mismatched types dom.Window and untyped int"],
	["_ = w + w", "operator + not defined on w"],
	["_ = w - 1", "mismatched types dom.Window and untyped int"],
	["_ = w * 2", "mismatched types dom.Window and untyped int"],
	["_ = w < w", "operator < not defined on dom.Window"],
	["_ = w == 1", "mismatched types dom.Window and untyped int"],
	["_ = 1 == w", "mismatched types untyped int and dom.Window"],
	['_ = w == "x"', "mismatched types dom.Window and untyped string"],
	["_ = w && true", "mismatched types dom.Window and untyped bool"],
	["_ = w || false", "mismatched types dom.Window and untyped bool"],
	["_ = !w", "operator ! not defined on w"],
	["_ = -w", "operator - not defined on w"],
	["_ = +w", "operator + not defined on w"],
	["_ = ^w", "operator ^ not defined on w"],
	["_ = w == d", "mismatched types dom.Window and dom.Document"],
]) {
	test(`${op} on a browser value is rejected`, () => {
		const { errors } = compile(
			body(`${OPS_PRELUDE}
	${op}
}`),
		);
		assertErrorContains(errors, "invalid operation");
		assertErrorContains(errors, want);
		assertEqual(errors.length, 1);
	});
}

test("the window global is not a number", () => {
	const { errors } = compile(
		body(`func main() {
	_ = window + 1
}`),
	);
	assertErrorContains(errors, "mismatched types dom.Window and untyped int");
});

test("a browser value still compares by reference and against nil", () => {
	const { errors } = compile(
		body(`${OPS_PRELUDE}
	_ = w == nil
	_ = w != nil
	_ = nil == w
	_ = w == w2
	_ = e == n
	_ = n != e
	if window == nil {
		return
	}
}

func g(a dom.Element, b dom.Element) bool { return a == b }`),
	);
	assertEqual(errors.map((e) => e.message).join(), "");
});

test("a browser value keeps its other operator errors", () => {
	const { errors } = compile(
		body(`${OPS_PRELUDE}
	_ = w << 1
	_ = 1 << w
	w++
	switch w {
	case 1:
	}
}

func g(k map[dom.Element]int) {}`),
	);
	assertErrorContains(errors, "shifted operand w");
	assertErrorContains(errors, "invalid shift count");
	assertErrorContains(errors, "non-numeric type dom.Window");
	assertErrorContains(errors, "cannot convert 1");
	assertEqual(errors.length, 4);
});

section("Typed browser globals — stored function values");

const compiled = (src) => {
	const { js, errors } = compile(body(src));
	assertEqual(errors.map((e) => e.message).join(), "");
	return js;
};

const absent = (js, text) =>
	assert(!js.includes(text), `unexpected ${text} in the output`);

test("a stored browser function binds its receiver and copies nothing", () => {
	const js = compiled(`type P struct{ X int }

func main() {
	p := P{1}
	arr := [2]int{1, 2}
	fn := console.log
	fn(p)
	fn(arr)
}`);
	assertContains(js, "console.log?.bind(console)");
	assertContains(js, "fn(p);");
	assertContains(js, "fn(arr);");
	absent(js, "p.__clone()");
	absent(js, "arr?.slice()");
});

test("a stored browser function spreads a slice as a JavaScript spread", () => {
	const js = compiled(`func main() {
	fn := console.log
	xs := []any{1, 2}
	fn(xs...)
}`);
	assertContains(js, "fn(...(xs ?? []))");
	absent(js, "{ __sp:");
});

test("a stored browser method keeps its receiver and takes any argument count", () => {
	const js = compiled(`func main() {
	st := window.setTimeout
	st(func() {}, 10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10)
	ce := document.createElement
	el := ce("div")
	println(el.tagName)
}`);
	absent(js, "too many arguments");
	const out = runJs(js, {
		window: { setTimeout() {} },
		document: {
			createElement(tag) {
				if (this?.tag !== "doc") throw new Error("lost receiver");
				return { tagName: tag };
			},
			tag: "doc",
		},
	});
	assertEqual(out, "div");
});

test("a method value of a browser object evaluates its receiver once", () => {
	const js = compiled(`func main() {
	fn := document.getElementById("a").getAttribute
	println(fn("k"))
}`);
	const looked = [];
	const out = runJs(js, {
		document: {
			getElementById(id) {
				looked.push(id);
				return {
					id,
					getAttribute(name) {
						return `${this.id}-${name}`;
					},
				};
			},
		},
	});
	assertEqual(looked.join(), "a");
	assertEqual(out, "a-k");
});

test("a nil check of a missing browser method still reads the property", () => {
	const js = compiled(`func main() {
	println(window.matchMedia != nil)
}`);
	assertEqual(runJs(js, { window: {} }), "false");
	assertEqual(runJs(js, { window: { matchMedia() {} } }), "true");
});

test("a Go variadic function value keeps its interface boxing", () => {
	const js = compiled(`type P struct{ X int }

func keep(xs ...any) {}

func main() {
	p := P{1}
	k := keep
	k(p)
	var g func(...any) = console.log
	g(p)
	console.log(p)
}`);
	assertContains(js, "k(__ifv(p));");
	assertContains(js, "g(__ifv(p));");
	assertContains(js, "console.log(p);");
});

test("a stored browser function assigned a Go closure is called as Go calls", () => {
	const js = compiled(`type MyInt int

var gfn = console.log

func main() {
	var x MyInt = 5
	arr := [2]int{1, 2}
	var kept []any
	fn := console.log
	fn = func(a ...any) { kept = a }
	fn(x, arr)
	arr[0] = 99
	_, ok := kept[0].(MyInt)
	println(ok, kept[1].([2]int)[0])
	var xs []any
	fn(xs...)
	println(len(kept))
	gfn = func(a ...any) { kept = a }
	gfn(x, arr)
	_, ok2 := kept[0].(MyInt)
	println(ok2)
	gfn(xs...)
	println(len(kept))
}`);
	assertContains(js, "fn({ __sp: xs });");
	assertEqual(runJs(js), "true 1\n0\ntrue\n0");
});

test("a stored browser function never assigned stays a browser call", () => {
	const js = compiled(`func main() {
	fn := console.log
	other := 1
	other = 2
	var xs []any
	fn(xs...)
	println(other)
}`);
	assertContains(js, "fn(...(xs ?? []));");
	absent(js, "{ __sp:");
});

test("a browser function variable of another function is unaffected by an assignment there", () => {
	const js = compiled(`func f() {
	fn := func(a ...any) {}
	fn = func(a ...any) {}
	fn(1)
}

func main() {
	f()
	fn := console.log
	var xs []any
	fn(xs...)
}`);
	assertContains(js, "fn(...(xs ?? []));");
});

test("a nil slice spread to a browser function passes no arguments", () => {
	const js = compiled(`func main() {
	var xs []any
	console.log(xs...)
	fn := console.log
	fn(xs...)
	ys := []any{1, 2}
	fn(ys...)
}`);
	const seen = [];
	runJs(js, { console: { log: (...a) => seen.push(`[${a.join(",")}]`) } });
	assertEqual(seen.join(""), "[][][1,2]");
});

test("a method value of a nested browser member evaluates its receiver once", () => {
	const js = compiled(`func main() {
	fn := document.firstElementChild.getAttribute
	println(fn("k"))
}`);
	let reads = 0;
	const out = runJs(js, {
		document: {
			get firstElementChild() {
				reads++;
				return {
					id: reads,
					getAttribute(name) {
						return `${this.id}-${name}`;
					},
				};
			},
		},
	});
	assertEqual(reads, 1);
	assertEqual(out, "1-k");
});

test("a function of a declared namespace takes any argument count as a value", () => {
	const { js, errors } = compileDts(
		`declare namespace MyNS {
	function foo(...args: any[]): number;
}
`,
		body(`import "js:./types.d.ts"

func main() {
	fn := MyNS.foo
	println(fn(1, 2, 3, 4, 5, 6, 7, 8, 9, 10))
	var g func(...any) float64 = MyNS.foo
	println(g(1, 2))
}`),
	);
	assertEqual(errors.map((e) => e.message).join(), "");
	absent(js, "too many arguments");
	assertContains(js, "MyNS.foo?.bind(MyNS)");
	assertEqual(
		runJs(js, {
			MyNS: {
				foo(...args) {
					return this === undefined ? -1 : args.length;
				},
			},
		}),
		"10\n2",
	);
});

test("a nil check of a callback property and a missing method reads the property", () => {
	const js = compiled(`import "gofront/dom"

func main() {
	el := document.getElementById("a").(dom.HTMLElement)
	println(el.onclick != nil)
	println(window.matchMedia != nil)
}`);
	assertEqual(
		runJs(js, {
			document: { getElementById: () => ({ onclick: null }) },
			window: {},
		}),
		"false\nfalse",
	);
	assertEqual(
		runJs(js, {
			document: { getElementById: () => ({ onclick() {} }) },
			window: { matchMedia() {} },
		}),
		"true\ntrue",
	);
});

test("a stored browser function assigned other browser functions stays a browser call", () => {
	const js = compiled(`type MyInt int

func main() {
	var x MyInt = 5
	fn := console.log
	fn = console.warn
	other := console.error
	fn = other
	fn = nil
	fn = console.info
	fn(x)
}`);
	absent(js, "__ifv");
	assertContains(js, "fn(x);");
	const seen = [];
	runJs(js, {
		console: { info: (...a) => seen.push(JSON.stringify(a)) },
	});
	assertEqual(seen.join(), "[5]");
});

test("a stored browser function assigned a method of a local browser object stays a browser call", () => {
	const js = compiled(`type MyInt int

func main() {
	var x MyInt = 5
	c := console
	fn := console.log
	fn = c.warn
	fn = console.info
	fn(x)
}`);
	absent(js, "__ifv");
});

// What a `fn(x)` of a `MyInt` passes to the browser's `console.warn`/`log`.
const logged = (js) => {
	const seen = [];
	const log = (...a) => seen.push(JSON.stringify(a));
	runJs(js, { console: { log, warn: log, info: log } });
	return seen.join();
};

test("a stored browser function assigned a method of an alias declared later stays a browser call", () => {
	const js = compiled(`type MyInt int

var fn = console.log

func init() { fn = c.warn }

var c = console

func main() {
	var x MyInt = 5
	fn(x)
}`);
	absent(js, "__ifv");
	assertEqual(logged(js), "[5]");
});

test("a stored browser function assigned a method of an alias in an inner block stays a browser call", () => {
	const js = compiled(`type MyInt int

func main() {
	var x MyInt = 5
	fn := console.log
	if true {
		c := console
		fn = c.warn
	}
	fn(x)
}`);
	absent(js, "__ifv");
	assertEqual(logged(js), "[5]");
});

test("a stored browser function assigned a method of a chained alias declared later stays a browser call", () => {
	const js = compiled(`type MyInt int

func main() {
	var x MyInt = 5
	fn := console.log
	if true {
		d := console
		c := d
		fn = c.warn
	}
	fn(x)
}`);
	absent(js, "__ifv");
	assertEqual(logged(js), "[5]");
});

test("a stored browser function assigned a method of an alias declared before it stays a browser call", () => {
	const js = compiled(`type MyInt int

func main() {
	var x MyInt = 5
	c := console
	fn := console.log
	fn = c.warn
	fn(x)
}`);
	absent(js, "__ifv");
	assertEqual(logged(js), "[5]");
});

test("a stored browser function assigned a method of a name bound twice is called as Go calls", () => {
	const js = compiled(`type MyInt int

type L struct{ warn func(...any) }

func main() {
	var x MyInt = 5
	var kept []any
	fn := console.log
	if true {
		c := console
		_ = c
	}
	if true {
		c := L{func(a ...any) { kept = a }}
		fn = c.warn
	}
	fn(x)
	_, ok := kept[0].(MyInt)
	println(ok)
}`);
	assertEqual(runJs(js), "true");
});

test("a stored browser function assigned a method of an alias of a Go value is called as Go calls", () => {
	const js = compiled(`type MyInt int

type L struct{ warn func(...any) }

func main() {
	var x MyInt = 5
	var kept []any
	fn := console.log
	if true {
		c := L{func(a ...any) { kept = a }}
		fn = c.warn
	}
	fn(x)
	_, ok := kept[0].(MyInt)
	println(ok)
}`);
	assertEqual(runJs(js), "true");
});

test("a stored browser function assigned a method of an unresolved name is called as Go calls", () => {
	const js = compiled(`type MyInt int

type L struct{ warn func(...any) }

func get() L { return L{} }

func main() {
	var x MyInt = 5
	fn := console.log
	if true {
		c := get()
		fn = c.warn
	}
	fn(x)
}`);
	assertContains(js, "fn(new MyInt(x));");
});

test("a stored browser function assigned a Go function after a browser one is called as Go calls", () => {
	const js = compiled(`type MyInt int

func main() {
	var x MyInt = 5
	arr := [2]int{1, 2}
	var kept []any
	fn := console.log
	fn = console.warn
	fn = func(a ...any) { kept = a }
	fn(x, arr)
	arr[0] = 99
	_, ok := kept[0].(MyInt)
	println(ok, kept[1].([2]int)[0])
}`);
	assertEqual(runJs(js), "true 1");
});

test("a stored browser function assigned a variable that holds a Go function is called as Go calls", () => {
	const js = compiled(`type MyInt int

func main() {
	var x MyInt = 5
	var kept []any
	fn := console.log
	other := console.error
	other = func(a ...any) { kept = a }
	fn = other
	fn(x)
	_, ok := kept[0].(MyInt)
	println(ok)
}`);
	assertEqual(runJs(js), "true");
});

test("a stored browser function assigned a browser function of a Go value is called as Go calls", () => {
	const js = compiled(`type MyInt int

type L struct{ log func(...any) }

func main() {
	var x MyInt = 5
	var kept []any
	l := L{func(a ...any) { kept = a }}
	fn := console.log
	fn = l.log
	fn(x)
	_, ok := kept[0].(MyInt)
	println(ok)
}`);
	assertEqual(runJs(js), "true");
});

test("a stored browser function assigned a parameter an inner block's variable shadows is called as Go calls", () => {
	const js = compiled(`import "fmt"

type MyInt int

func run(other func(...any), x MyInt, arr [2]int) {
	fn := console.log
	fn = other
	if false {
		other := console.warn
		_ = other
	}
	fn(x, arr)
}

func main() {
	var kept []any
	arr := [2]int{1, 2}
	run(func(a ...any) { kept = a }, 5, arr)
	arr[0] = 9
	fmt.Printf("%T %v\\n", kept[0], kept[1])
}`);
	assertEqual(runJs(js), "main.MyInt [1 2]");
});

test("a stored browser function assigned a member of a local that shadows the browser global is called as Go calls", () => {
	const js = compiled(`import "fmt"

type MyInt int

type FakeConsole struct{ log func(...any) }

func main() {
	var x MyInt = 5
	arr := [2]int{1, 2}
	var kept []any
	fn := console.error
	console := FakeConsole{log: func(a ...any) { kept = a }}
	fn = console.log
	fn(x, arr)
	arr[0] = 9
	fmt.Printf("%T %v\\n", kept[0], kept[1])
}`);
	assertEqual(runJs(js), "main.MyInt [1 2]");
});

test("a stored browser function a short variable redeclaration assigns is called as Go calls", () => {
	const js = compiled(`type MyInt int

func getFn(kept *[]any) (func(...any), int) {
	return func(a ...any) { *kept = a }, 1
}

func main() {
	var x MyInt = 5
	arr := [2]int{1, 2}
	var kept []any
	fn := console.log
	fn, n := getFn(&kept)
	fn(x, arr)
	arr[0] = 99
	_, ok := kept[0].(MyInt)
	println(ok, kept[1].([2]int)[0], n)
}`);
	assertEqual(runJs(js), "true 1 1");
});

test("a stored browser function written through a pointer is called as Go calls", () => {
	const js = compiled(`type MyInt int

func main() {
	var x MyInt = 5
	arr := [2]int{1, 2}
	var kept []any
	fn := console.log
	p := &fn
	*p = func(a ...any) { kept = a }
	fn(x, arr)
	arr[0] = 99
	_, ok := kept[0].(MyInt)
	println(ok, kept[1].([2]int)[0])
}`);
	assertEqual(runJs(js), "true 1");
});

test("a declared function with an optional parameter, stored and assigned a Go function, needs the argument", () => {
	const dts = "declare function foo(a?: number): void;\n";
	const ok = compileDts(
		dts,
		body(`import "js:./types.d.ts"

func main() {
	fn := foo
	fn()
}`),
	);
	assertEqual(ok.errors.map((e) => e.message).join(), "");
	const { errors } = compileDts(
		dts,
		body(`import "js:./types.d.ts"

func main() {
	fn := foo
	fn = func(a float64) { println(a) }
	fn()
}`),
	);
	assertErrorContains(errors, "Too few arguments: expected 1, got 0");
});

section("Cross-origin values in any");

// A cross-origin `WindowProxy` throws a SecurityError on property reads,
// `in`, own-key and descriptor probes, and on `isExtensible`.
const crossOrigin = () => {
	const trap = () => {
		throw new Error("SecurityError");
	};
	return new Proxy(
		{},
		{
			get: trap,
			has: trap,
			isExtensible: trap,
			ownKeys: trap,
			getOwnPropertyDescriptor: trap,
		},
	);
};

const crossOriginRun = (src, globals = {}) =>
	runJs(
		compiled(`func take(xs ...any) int { return len(xs) }

${src}`),
		{ window: { opener: crossOrigin() }, ...globals },
	);

test("a nil check of a cross-origin window in an any reads no property", () => {
	assertEqual(
		crossOriginRun(`func main() {
	var a any = window.opener
	println(window.opener == nil, window.opener != nil, a == nil, a != nil)
}`),
		"false true false true",
	);
});

test("a nil slice in an any is still nil", () => {
	assertEqual(
		crossOriginRun(`func main() {
	var s []int
	var a any = s
	var m map[string]int
	var b any = m
	println(a == nil, b == nil, a != nil)
}`),
		"true false false",
	);
});

test("interface equality with a cross-origin window reads no property", () => {
	assertEqual(
		crossOriginRun(
			`func main() {
	var a any = window.opener
	var b any = window.top
	var c any = window.opener
	println(a == a, a == c, a == b)
}`,
			{ window: { opener: crossOrigin(), top: crossOrigin() } },
		),
		"true true false",
	);
});

test("a cross-origin window passes to a variadic Go function", () => {
	assertEqual(
		crossOriginRun(`func main() {
	var a any = window.opener
	println(take(a), take(window.opener), take(a, a))
}`),
		"1 1 2",
	);
});

test("a struct holding a cross-origin window boxes into an any", () => {
	assertEqual(
		crossOriginRun(`type Box struct{ W any }

func main() {
	var a any = Box{W: window.opener}
	_, ok := a.(Box)
	println(a != nil, ok)
}`),
		"true true",
	);
});

test("type assertions on a cross-origin window fail without throwing", () => {
	assertEqual(
		crossOriginRun(`type S interface{ String() string }

func main() {
	var a any = window.opener
	_, ok1 := a.([]int)
	_, ok2 := a.(error)
	_, ok3 := a.(interface{ String() string })
	_, ok4 := a.(S)
	_, ok5 := a.(complex128)
	println(ok1, ok2, ok3, ok4, ok5)
	switch a.(type) {
	case complex128:
		println("complex")
	case []byte:
		println("bytes")
	case error:
		println("error")
	default:
		println("other")
	}
}`),
		"false false false false false\nother",
	);
});

test("assertions still match complex values, errors and interfaces", () => {
	assertEqual(
		crossOriginRun(`type St struct{}

func (St) String() string { return "s" }

type Err struct{}

func (Err) Error() string { return "x" }

func main() {
	var c any = complex(1, 2)
	var e any = Err{}
	var s any = St{}
	_, ok1 := c.(complex128)
	_, ok2 := e.(error)
	_, ok3 := s.(interface{ String() string })
	_, ok4 := c.(error)
	println(ok1, ok2, ok3, ok4)
}`),
		"true true true false",
	);
});

test("a cross-origin window in an any is a map key", () => {
	assertEqual(
		crossOriginRun(`func main() {
	var a any = window.opener
	m := map[any]int{}
	m[a] = 1
	m["x"] = 2
	v, ok := m[a]
	println(v, ok, len(m))
	n := 0
	for k := range m {
		if k == a {
			n++
		}
	}
	delete(m, a)
	_, ok = m[a]
	println(n, ok, len(m))
}`),
		"1 true 2\n1 false 1",
	);
});

test("an unhashable map key in an any still panics", () => {
	assertEqual(
		crossOriginRun(`func main() {
	defer func() { println(recover() != nil) }()
	var a any = []int{1}
	m := map[any]int{}
	m[a] = 1
}`),
		"true",
	);
});

test("a struct or array key holding a cross-origin window keys by identity", () => {
	assertEqual(
		crossOriginRun(
			`type K struct{ W any }

func main() {
	var a any = window.opener
	m := map[K]int{}
	m[K{window.opener}] = 1
	m[K{window.top}] = 2
	m[K{a}] = 3
	v, ok := m[K{a}]
	println(v, ok, len(m))
	n := 0
	for k := range m {
		if k.W == a {
			n++
		}
	}
	delete(m, K{a})
	_, ok = m[K{a}]
	println(n, ok, len(m))
	m2 := map[any]int{}
	m2[K{a}] = 1
	m2[K{window.top}] = 2
	println(m2[K{a}], m2[K{window.top}], len(m2))
	m3 := map[[1]any]int{}
	m3[[1]any{a}] = 1
	m3[[1]any{window.opener}]++
	m3[[1]any{window.top}] = 5
	println(m3[[1]any{a}], len(m3))
}`,
			{ window: { opener: crossOrigin(), top: crossOrigin() } },
		),
		"3 true 2\n1 false 1\n1 2 2\n2 2",
	);
});

test("struct and array keys without a window key by value", () => {
	assertEqual(
		crossOriginRun(`type K struct{ W any }

func main() {
	var a any = window.opener
	m := map[K]int{}
	m[K{1}] = 1
	m[K{"x"}] = 2
	m[K{nil}] = 3
	m[K{K{1}}] = 4
	m[K{a}] = 5
	for i := 0; i < 8; i++ {
		m[K{"\\x01*" + string(rune('0'+i))}] = 9
	}
	println(m[K{1}], m[K{"x"}], m[K{nil}], m[K{K{1}}], m[K{a}], len(m))
	m3 := map[[2]any]int{}
	m3[[2]any{1, "a"}] = 1
	m3[[2]any{1, "a"}]++
	println(m3[[2]any{1, "a"}], len(m3))
}`),
		"1 2 3 4 5 13\n2 1",
	);
});

section("Stored variadic browser functions");

// Runs `src` with `console.log` recording each call's arguments and receiver.
const runStored = (src, dts = null, globals = {}) => {
	const calls = [];
	const mk =
		(name) =>
		(...a) => {
			const show = (x) => {
				try {
					return JSON.stringify(x);
				} catch {
					return "X";
				}
			};
			calls.push(`${name}(${a.map(show).join(",")})`);
		};
	const log = mk("log");
	const g = {
		console: { log },
		...globals(mk, calls),
	};
	const code = body(`${dts ? 'import "js:./types.d.ts"\n' : ""}${src}`);
	const js = dts
		? (() => {
				const r = compileDts(dts, code);
				assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
				return r.js;
			})()
		: compiled(src);
	runJs(js, g);
	return calls.join(" ");
};
const noGlobals = () => ({});

test("a variadic browser function stored in a typed variable spreads", () => {
	assertEqual(
		runStored(
			`func main() {
	xs := []any{"a", "b"}
	var g func(...any) = console.log
	g(xs...)
}`,
			null,
			noGlobals,
		),
		'log("a","b")',
	);
});

test("a typed variable assigned a variadic browser function spreads", () => {
	assertEqual(
		runStored(
			`func main() {
	xs := []any{"a", "b"}
	var h func(...any)
	h = console.log
	h(xs...)
}`,
			null,
			noGlobals,
		),
		'log("a","b")',
	);
});

test("a variadic browser function passed as a callback spreads", () => {
	assertEqual(
		runStored(
			`func pass(f func(...any), xs []any) { f(xs...) }

func main() {
	pass(console.log, []any{"a", "b"})
}`,
			null,
			noGlobals,
		),
		'log("a","b")',
	);
});

test("a stored browser method keeps its receiver when it spreads", () => {
	let thisOk = false;
	const got = [];
	const cl = {
		add(...a) {
			thisOk = this === cl;
			got.push(a.join("|"));
		},
	};
	runJs(
		compiled(`func main() {
	el := document.getElementById("x")
	cls := []string{"a", "b"}
	var add func(...string) = el.classList.add
	add(cls...)
}`),
		{ document: { getElementById: () => ({ classList: cl }) } },
	);
	assertEqual(got.join(), "a|b");
	assert(thisOk, "lost the receiver");
});

test("a variadic browser function in a local alias passes to a typed variable", () => {
	assertEqual(
		runStored(
			`func main() {
	xs := []any{"a", "b"}
	fn := console.log
	var g func(...any) = fn
	g(xs...)
	fn(xs...)
}`,
			null,
			noGlobals,
		),
		'log("a","b") log("a","b")',
	);
});

test("a stored variadic browser function takes a nil slice, plain arguments and a cross-origin window", () => {
	assertEqual(
		runStored(
			`func main() {
	var xs []any
	var g func(...any) = console.log
	g(xs...)
	g("a", "b")
	g(window.opener)
}`,
			null,
			() => ({ window: { opener: crossOrigin() } }),
		),
		'log() log("a","b") log(X)',
	);
});

const hostDts = `
interface Host { cb: (...a: any[]) => void }
declare var host: Host;
declare function makeLog(): (...a: any[]) => void;
declare function myLog(...a: any[]): void;
declare var cbVar: (...a: any[]) => void;
declare function emit(tag: string, ...a: any[]): void;
declare namespace NS { function log(...a: any[]): void }
`;
const hostGlobals = (mk) => ({
	host: { cb: mk("cb") },
	makeLog: () => mk("made"),
	myLog: mk("myLog"),
	cbVar: mk("cbVar"),
	emit: mk("emit"),
	NS: { log: mk("ns") },
});

test("a declared callback property stored in a typed variable spreads", () => {
	assertEqual(
		runStored(
			`func main() {
	xs := []any{"a", "b"}
	var g func(...any) = host.cb
	g(xs...)
}`,
			hostDts,
			hostGlobals,
		),
		'cb("a","b")',
	);
});

test("a declared factory result stored in a typed variable spreads", () => {
	assertEqual(
		runStored(
			`func main() {
	xs := []any{"a", "b"}
	var g func(...any) = makeLog()
	g(xs...)
}`,
			hostDts,
			hostGlobals,
		),
		'made("a","b")',
	);
});

test("a declared namespace function stored in a typed variable spreads", () => {
	assertEqual(
		runStored(
			`func main() {
	xs := []any{"a", "b"}
	var g func(...any) = NS.log
	g(xs...)
}`,
			hostDts,
			hostGlobals,
		),
		'ns("a","b")',
	);
});

test("a declared top-level variadic function stored in a typed variable spreads", () => {
	assertEqual(
		runStored(
			`func main() {
	xs := []any{"a", "b"}
	var g func(...any) = myLog
	g(xs...)
	var e func(string, ...any) = emit
	e("x", xs...)
}`,
			hostDts,
			hostGlobals,
		),
		'myLog("a","b") emit("x","a","b")',
	);
});

test("a Go function assigned to a declared variadic callback property runs", () => {
	assertEqual(
		runStored(
			`func main() {
	host.cb = func(xs ...any) { console.log("go", len(xs)) }
	host.cb("a", "b")
	var f func(...any)
	f, host.cb = host.cb, nil
	console.log(host.cb == nil, f != nil)
}`,
			hostDts,
			hostGlobals,
		),
		'log("go",2) log(true,true)',
	);
});

test("a Go function assigned to a declared variadic variable runs", () => {
	assertEqual(
		runStored(
			`func main() {
	cbVar = func(xs ...any) { console.log("go", len(xs)) }
	cbVar("a")
}`,
			hostDts,
			hostGlobals,
		),
		'log("go",1)',
	);
});

test("a declared variadic callback property written through a pointer runs", () => {
	assertEqual(
		runStored(
			`func main() {
	p := &host.cb
	*p = func(xs ...any) { console.log("go", len(xs)) }
	host.cb("a", "b", "c")
	q := &cbVar
	*q = nil
	console.log(cbVar == nil, p == &host.cb)
}`,
			hostDts,
			hostGlobals,
		),
		'log("go",3) log(true,true)',
	);
});

test("a variadic browser function passed twice to a browser API is the same function", () => {
	const seen = [];
	const r = compileDts(
		hostDts,
		body(`import "js:./types.d.ts"

func main() {
	window.addEventListener("message", myLog)
	window.removeEventListener("message", myLog)
	var g func(...any) = myLog
	var h func(...any) = myLog
	window.addEventListener("message", g)
	window.removeEventListener("message", h)
}`),
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	runJs(r.js, {
		myLog: () => {},
		window: {
			addEventListener: (_, f) => seen.push(f),
			removeEventListener: (_, f) => seen.push(f),
		},
	});
	assertEqual(seen.length, 4);
	assert(seen[0] === seen[1], "a fresh wrapper at each use");
	assert(seen[2] === seen[3], "a fresh wrapper per variable");
});

// Runs `src` against a host whose `addL` and `takeAny` record whether they got
// `onEv` itself, and call what they got with `el` as `this`.
const runHandOver = (src, globals = {}) => {
	const r = compileDts(
		`declare function onEv(...a: any[]): void;
declare function onEv2(t: string, ...a: any[]): void;
declare function addL(t: string, f: (...a: any[]) => void): void;
declare function takeAny(x: any): void;
declare function takeAnyV(...x: any[]): void;
interface Host { cb: (...a: any[]) => void; anyProp: any; m(f: any): void }
declare var host: Host;
declare var anyv: any;
declare var dyn: any;`,
		body(`import "js:./types.d.ts"

${src}`),
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	const el = {};
	const seen = [];
	const onEv = function (...a) {
		seen.push(`this=${this === el}(${a.join(",")})`);
	};
	const onEv2 = function (...a) {
		seen.push(`this2=${this === el}(${a.join(",")})`);
	};
	const hand = (f) => {
		seen.push(`same=${f === onEv || f === onEv2}`);
		f.call(el, "ev");
	};
	const host = { cb: null, m: hand };
	// A JS-dynamic value: callable, with members at any depth.
	const dyn = (...a) => hand(a.at(-1));
	dyn.m = (...a) => hand(a.at(-1));
	dyn.a = { b: dyn.m };
	runJs(r.js, {
		onEv,
		onEv2,
		host,
		dyn,
		addL: (_, f) => hand(f),
		takeAny: hand,
		takeAnyV: (...a) => hand(a.at(-1)),
		...globals,
	});
	seen.push(`cb=${host.cb === onEv}`);
	return seen.join(" ");
};

test("a variadic browser function handed to a browser API is the function itself", () => {
	assertEqual(
		runHandOver(`func main() {
	addL("click", onEv)
	addL("click", (onEv))
	fn := onEv
	addL("click", fn)
	takeAny(onEv)
	host.cb = onEv
}`),
		"same=true this=true(ev) same=true this=true(ev) same=true this=true(ev) same=true this=true(ev) cb=true",
	);
});

test("a stored variadic browser function handed to a browser API keeps the receiver it is called with", () => {
	assertEqual(
		runHandOver(`func main() {
	var g func(...any) = onEv
	addL("click", g)
	fn := onEv
	var h func(...any) = fn
	takeAny(h)
	g([]any{"a", "b"}...)
}`),
		"same=false this=true(ev) same=false this=true(ev) this=false(a,b) cb=false",
	);
});

test("a variadic browser function stored in a browser `any` property is the function itself", () => {
	assertEqual(
		runHandOver(
			`func main() {
	window.opener = onEv
	takeAny(window.opener)
	p := &window.opener
	*p = (onEv)
	takeAny(*p)
}`,
			{ window: {} },
		),
		"same=true this=true(ev) same=true this=true(ev) cb=false",
	);
});

test("a variadic browser function stored in a declared `any` variable or property is the function itself", () => {
	assertEqual(
		runHandOver(`func main() {
	anyv = onEv
	takeAny(anyv)
	host.anyProp = onEv
	takeAny(host.anyProp)
	anyv, host.anyProp = nil, nil
	host.anyProp, anyv = onEv, onEv
	takeAny(host.anyProp)
	takeAny(anyv)
	p := &host.anyProp
	*p = onEv
	takeAny(host.anyProp)
}`),
		"same=true this=true(ev) same=true this=true(ev) same=true this=true(ev) same=true this=true(ev) same=true this=true(ev) cb=false",
	);
});

test("a variadic browser function stored in a Go `any` still spreads once asserted back", () => {
	assertEqual(
		runHandOver(`type Box struct{ V any }

func main() {
	var x any = onEv
	y := any(onEv)
	b := Box{V: onEv}
	takeAny(x)
	for _, v := range []any{x, y, b.V} {
		v.(func(...any))([]any{"a", "b"}...)
	}
}`),
		"same=false this=true(ev) this=false(a,b) this=false(a,b) this=false(a,b) cb=false",
	);
});

test("a variadic browser function handed to any JavaScript callee is the function itself", () => {
	const ok = "same=true this=true(ev)";
	assertEqual(
		runHandOver(`func main() {
	dyn.m(onEv)
	dyn(onEv)
	dyn.a.b(1, onEv)
	dyn["m"](onEv)
	dyn.m((onEv))
	host.m(onEv)
	takeAnyV(1, onEv)
	defer dyn.m(onEv)
	defer takeAny(onEv)
	func() { dyn.m(onEv) }()
}`),
		[...Array(10).fill(ok), "cb=false"].join(" "),
	);
});

test("a browser function with fixed parameters before its variadic one is handed over as it is", () => {
	assertEqual(
		runHandOver(`func main() {
	dyn.m(onEv2)
	takeAny(onEv2)
}`),
		"same=true this2=true(ev) same=true this2=true(ev) cb=false",
	);
});

test("an ECMAScript built-in takes a variadic browser function as it is", () => {
	const r = compileDts(
		"declare function onEv(...a: any[]): void;",
		body(`import "js:./types.d.ts"

func main() {
	Promise.resolve(1).then(onEv).catch(onEv)
	_ = JSON.stringify(1, onEv)
}`),
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	assertContains(r.js, ".then(onEv).catch(onEv)");
	assertContains(r.js, "JSON.stringify(1, onEv)");
	absent(r.js, "__hva");
});

test("a function literal handed to JavaScript returns a variadic browser function as it is", () => {
	const r = compileDts(
		`declare function onEv(...a: any[]): void;
declare function give(f: () => any): void;
declare var dyn: any;`,
		body(`import "js:./types.d.ts"

func main() {
	give(func() any { return onEv })
	dyn.m((func() any { return onEv }))
	f := func() any { return onEv }
	f().(func(...any))([]any{"a", "b"}...)
}`),
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	const seen = [];
	const onEv = (...a) => seen.push(a.join(","));
	const check = (f) => seen.push(`same=${f() === onEv}`);
	runJs(r.js, { onEv, give: check, dyn: { m: check } });
	assertEqual(seen.join(" "), "same=true same=true a,b");
});

test("a variadic browser function given to Go code still spreads", () => {
	assertEqual(
		runHandOver(`func pass(f func(...any), xs []any) { f(xs...) }

func id[T any](f T) T { return f }

func main() {
	xs := []any{"a", "b"}
	pass(onEv, xs)
	var h func(...any) = id(onEv)
	h(xs...)
	func(f func(...any)) { f(xs...) }(onEv)
	fs := append([]func(...any){}, onEv)
	fs[0](xs...)
	var as []any
	as = append(as, onEv)
	as[0].(func(...any))(xs...)
	var g func(...any) = onEv
	dyn.m(g)
}`),
		"this=false(a,b) this=false(a,b) this=false(a,b) this=false(a,b) this=false(a,b) same=false this=true(ev) cb=false",
	);
});

test("a variadic browser function a type argument is inferred from still spreads", () => {
	assertEqual(
		runHandOver(`type Box[T any] struct{ F T }

func (b Box[T]) Get() T { return b.F }

func apply[T any](x T, f func(T)) { f(x) }

func apply2[T, U any](x T, u U, f func(T)) { f(x) }

func first[T any](x ...T) T { return x[0] }

func mk[T any](x T) Box[T] { return Box[T]{F: x} }

func main() {
	xs := []any{"a", "b"}
	apply(onEv, func(g func(...any)) { g(xs...) })
	apply2[func(...any)](onEv, 1, func(g func(...any)) { g(xs...) })
	g := first(onEv, onEv)
	g(xs...)
	b := mk(onEv)
	h := b.Get()
	h(xs...)
	k := Box[func(...any)]{F: onEv}.F
	k(xs...)
}`),
		Array(5).fill("this=false(a,b)").concat("cb=false").join(" "),
	);
});

test("a variadic browser function converted to a Go func type still spreads", () => {
	assertEqual(
		runHandOver(`type H func(...any)

func (h H) Call(xs ...any) { h(xs...) }

func main() {
	xs := []any{"a", "b"}
	h := (func(...any))(onEv)
	h(xs...)
	k := H(onEv)
	k(xs...)
	var g func(...any) = H(onEv)
	g(xs...)
	var p func(...any) = (H)((onEv))
	p(xs...)
	H(onEv).Call("a", "b")
	a := any(H(onEv))
	a.(H)(xs...)
	addL("click", (func(...any))(onEv))
	takeAny(any(onEv))
	host.cb = H((onEv))
}`),
		[
			...Array(6).fill("this=false(a,b)"),
			"same=true this=true(ev)",
			"same=true this=true(ev)",
			"cb=true",
		].join(" "),
	);
});

test("a converted variadic browser function asserted or type-switched to a Go func type still spreads", () => {
	assertEqual(
		runHandOver(`func main() {
	xs := []any{"a", "b"}
	x := any(onEv).(func(...any))
	x(xs...)
	y, ok := any(onEv).(func(...any))
	_ = ok
	y(xs...)
	var z, ok2 = (any((onEv))).(func(...any))
	_ = ok2
	z(xs...)
	switch v := any(onEv).(type) {
	case func(...any):
		v(xs...)
	}
	a := (any)((func(...any))(onEv))
	a.(func(...any))(xs...)
}`),
		[...Array(5).fill("this=false(a,b)"), "cb=false"].join(" "),
	);
});

test("a converted variadic browser function handed to a JS-dynamic value is the function itself", () => {
	assertEqual(
		runHandOver(`func main() {
	dyn.m(any(onEv))
	dyn.m((func(...any))(onEv))
	dyn((func(...any))(onEv))
	dyn["m"]((func(...any))(onEv))
	dyn.a.b(any((func(...any))((onEv))))
	dyn.m((any)(onEv))
	dyn.m(any(onEv).(func(...any)))
	h := dyn.m
	h(any(onEv))
	func() { defer dyn.m((func(...any))(onEv)) }()
	dyn.f = onEv
	if dyn.f == any(onEv) && any((func(...any))(onEv)) == dyn.f {
		takeAny(onEv)
	}
}`),
		[...Array(10).fill("same=true this=true(ev)"), "cb=false"].join(" "),
	);
});

test("a variadic browser function converted to an interface type and handed to JavaScript is the function itself", () => {
	assertEqual(
		runHandOver(`type A any
type I interface{}

func main() {
	dyn.m(interface{}(onEv))
	dyn(interface{}(onEv))
	dyn.m((interface{})(onEv))
	dyn.m(A(onEv))
	dyn.m(I((func(...any))(onEv)))
	takeAny(interface{}(onEv))
	host.m(I(onEv))
	func() { defer dyn.m(interface{}(onEv)) }()
	dyn.f = onEv
	if dyn.f == interface{}(onEv) && A(onEv) == dyn.f {
		takeAny(onEv)
	}
}`),
		[...Array(9).fill("same=true this=true(ev)"), "cb=false"].join(" "),
	);
});

test("a variadic browser function converted to an interface type for Go code still spreads", () => {
	assertEqual(
		runHandOver(`type I interface{}
type J interface{ M() }
type H func(...any)

func (H) M() {}

func callJ(j J, xs ...any) { j.(H)(xs...) }

func main() {
	xs := []any{"a", "b"}
	var a = interface{}(onEv)
	a.(func(...any))(xs...)
	b := I(onEv)
	b.(func(...any))(xs...)
	j := J(H(onEv))
	j.(H)(xs...)
	callJ(J(H(onEv)), xs...)
}`),
		[...Array(4).fill("this=false(a,b)"), "cb=false"].join(" "),
	);
});

test("a direct call of a variadic browser function stays unwrapped", () => {
	const js = compiled(`func main() {
	xs := []any{"a", "b"}
	console.log(xs...)
}`);
	absent(js, "__hva");
});

section("Slices of variadic browser functions");

// Runs `src` against a host whose `hs` holds two functions that record what
// they are called with.
const runHostSlice = (src) => {
	const r = compileDts(
		`declare var hs: ((...a: any[]) => void)[];
declare function check(hs: ((...a: any[]) => void)[]): void;
declare function note(n: number): void;`,
		body(`import "js:./types.d.ts"

${src}`),
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	const seen = [];
	const mk =
		(name) =>
		(...a) =>
			seen.push(`${name}${JSON.stringify(a)}`);
	const fns = [mk("f0"), mk("f1")];
	const host = [...fns];
	runJs(r.js, {
		hs: host,
		note: (n) => seen.push(`kept=${n}`),
		check: (h) => seen.push(`same=${h[0] === fns[0]} ${h[1] === fns[0]}`),
	});
	return seen.join(" ");
};

test("a variadic browser function read from a Go slice of func values receives its spread arguments", () => {
	assertEqual(
		runHostSlice(`func call(gs []func(...any), xs []any) {
	for _, g := range gs {
		g(xs...)
	}
	h := gs[1]
	h(xs...)
}

func main() { call(hs, []any{"a", "b"}) }`),
		'f0["a","b"] f1["a","b"] f1["a","b"]',
	);
});

test("a variadic browser function of a slice passed for a type parameter receives its spread arguments", () => {
	assertEqual(
		runHostSlice(`func run[T any](h []T, f func(T)) { f(h[0]) }

func main() {
	xs := []any{"a", "b"}
	run(hs, func(g func(...any)) { g(xs...) })
}`),
		'f0["a","b"]',
	);
});

test("a write through a Go slice of func values is seen through the host slice", () => {
	assertEqual(
		runHostSlice(`func set(gs []func(...any), f func(...any)) {
	gs[1] = gs[0]
	gs[0] = f
}

func main() {
	var kept []any
	set(hs, func(a ...any) { kept = a })
	check(hs)
	hs[0]("x")
	note(float64(len(kept)))
}`),
		"same=false true kept=1",
	);
});

section("Assignment to a browser method");

test("a Go function is stored to a method a declaration file lists", () => {
	const r = compileDts(
		`declare namespace NS { function fn(...a: any[]): void }
declare function note(s: string): void;`,
		body(`import "fmt"
import "js:./types.d.ts"

func main() {
	n := 0
	NS.fn = func(a ...any) { n++ }
	NS.fn()
	NS.fn()
	note(fmt.Sprint("go ", n))
}`),
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	absent(r.js, "?.bind(NS) =");
	const seen = [];
	const NS = { fn: () => seen.push("host") };
	runJs(r.js, { NS, note: (s) => seen.push(s) });
	assertEqual(seen.join(), "go 2");
});

section("Browser functions in interfaces");

test("a browser function in an interface is uncomparable as a Go func is", () => {
	const r = compileDts(
		`declare function onEv(...a: any[]): void;
declare function note(s: string): void;`,
		body(`import "fmt"
import "js:./types.d.ts"

type I interface{}

func try(f func() bool) {
	defer func() {
		if r := recover(); r != nil {
			note(fmt.Sprint(r))
		}
	}()
	note(fmt.Sprint(f()))
}

func main() {
	var a interface{} = onEv
	try(func() bool { return a == interface{}(onEv) })
	try(func() bool { return a != I(onEv) })
	try(func() bool {
		switch a {
		case I(onEv):
			return true
		}
		return false
	})
	try(func() bool { return a == nil })
}`),
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	const seen = [];
	runJs(r.js, { onEv: () => {}, note: (s) => seen.push(s) });
	const panic =
		"runtime error: comparing uncomparable type func(...interface {})";
	assertEqual(seen.join("\n"), [panic, panic, panic, "false"].join("\n"));
});

section("Maps keyed by browser objects");

// Runs `src` against a host with two distinct objects of one declared type.
const runObjectKeys = (src) => {
	const r = compileDts(
		`interface Plain { a: number }
declare namespace dom { interface Element { id: string } }
declare var plainObj: Plain;
declare var e1: dom.Element;
declare var e2: dom.Element;
declare function note(s: string): void;`,
		body(`import "fmt"
import "maps"
import "js:./types.d.ts"

var _ = maps.Clone[map[int]int]

${src}`),
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	const seen = [];
	runJs(r.js, {
		plainObj: { a: 1, [Symbol.toStringTag]: "Plain" },
		e1: { id: "x" },
		e2: { id: "x" },
		note: (s) => seen.push(s),
	});
	return seen.join("|");
};

test("a map keyed by a declared object type prints and keeps the object as its key", () => {
	assertEqual(
		runObjectKeys(`func main() {
	m := map[Plain]string{plainObj: "v"}
	note(fmt.Sprintf("%v", m))
	for k := range m {
		note(fmt.Sprint(k == plainObj))
	}
}`),
		"map[[object Plain]:v]|true",
	);
});

test("two distinct objects of a declared type are distinct map keys", () => {
	assertEqual(
		runObjectKeys(`func main() {
	m := map[dom.Element]string{e1: "a", e2: "b"}
	note(fmt.Sprint(len(m), m[e1], m[e2]))
	m[e1] = "c"
	delete(m, e2)
	for k, v := range m {
		note(fmt.Sprint(k == e1, v, k.id))
	}
	c := maps.Clone(map[dom.Element]string{e1: "a", e2: "b"})
	note(fmt.Sprint(len(c)))
	for k := range c {
		note(fmt.Sprint(k == e1 || k == e2))
	}
}`),
		"2ab|truecx|2|true|true",
	);
});

test("a struct or array key holding a declared object keeps distinct objects distinct", () => {
	assertEqual(
		runObjectKeys(`type K struct{ E dom.Element }

func main() {
	m := map[K]int{{e1}: 1, {e2}: 2}
	a := map[[1]dom.Element]int{{e1}: 1, {e2}: 2}
	note(fmt.Sprint(len(m), len(a)))
	for k := range m {
		note(fmt.Sprint(k.E == e1 || k.E == e2))
	}
}`),
		"2 2|true|true",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
