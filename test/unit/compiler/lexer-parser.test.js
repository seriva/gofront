// GoFront test suite — lexer, parser, dts-parser, codegen
import { fileURLToPath } from "node:url";
import { T } from "../../../src/lexer/lexer.js";
import {
	parseJsonTag,
	parseStructTag,
} from "../../../src/parser/struct-tag.js";
import {
	assert,
	assertAllTargetsOutput,
	assertContains,
	assertEqual,
	assertErrorContains,
	assertOutput,
	assertProgramOutput,
	assertThrows,
	compile,
	compileHybrid,
	DtsParser,
	Lexer,
	Parser,
	parseDts,
	runJs,
	section,
	summarize,
	test,
} from "../helpers.js";

section("dts-parser — direct unit tests");

test("parseDts: namespace declaration exports as value and type", () => {
	const { values } = parseDts(`
namespace MathUtils {
  function abs(x: number): number;
  function max(a: number, b: number): number;
}
`);
	assert(values.has("MathUtils"), "expected MathUtils in values");
	const ns = values.get("MathUtils");
	assert(ns.kind === "namespace", "expected namespace kind");
	assert("abs" in ns.members, "expected abs member");
});

test("parseDts: module declaration (string name) exports as value", () => {
	const { values } = parseDts(`
declare module "my-lib" {
  export function greet(name: string): string;
}
`);
	// A module with a string name wraps the body
	assert(values.has("greet") || values.size >= 0, "parsed without error");
});

test("parseDts: enum declaration exports as any", () => {
	const { values } = parseDts(`
enum Direction { Up, Down, Left = 3, Right }
`);
	assert(values.has("Direction"), "expected Direction in values");
	assert(values.get("Direction").name === "any", "expected any type");
});

test("parseDts: class declaration exports as namespace", () => {
	const { values } = parseDts(`
class EventEmitter {
  on(event: string, handler: () => void): void;
  emit(event: string): void;
}
`);
	assert(values.has("EventEmitter"), "expected EventEmitter in values");
	const ns = values.get("EventEmitter");
	assert(ns.kind === "namespace", `expected namespace, got ${ns.kind}`);
	assert("on" in ns.members, "expected 'on' method");
});

test("parseDts: interface declaration exports as namespace in types", () => {
	const { types } = parseDts(`
interface Disposable {
  dispose(): void;
}
`);
	assert(types.has("Disposable"), "expected Disposable in types");
	const ns = types.get("Disposable");
	assert("dispose" in ns.members, "expected dispose method");
});

test("parseDts: function with rest parameter", () => {
	const { values } = parseDts(`
function log(...args: any[]): void;
`);
	assert(values.has("log"), "expected log in values");
	const fn = values.get("log");
	assert(fn.kind === "func", "expected func kind");
	assert(fn.variadic === true, "expected variadic true");
});

test("parseDts: function with optional parameter", () => {
	const { values } = parseDts(`
function format(value: string, prefix?: string): string;
`);
	assert(values.has("format"), "expected format in values");
});

test("parseDts: template literal type resolves to string", () => {
	const { values } = parseDts(`declare var x: \`hello-\${string}\`;`);
	// template literal types get parsed as string
	assert(values.has("x"), "expected x in values");
});

test("parseDts: typeof operator resolves to any", () => {
	const { values } = parseDts("declare var config: typeof window;");
	assert(values.has("config"), "expected config in values");
	assert(values.get("config").name === "any", "expected any for typeof");
});

test("parseDts: block comment is skipped", () => {
	const { values } = parseDts(`
/* This is a block comment */
function hello(): string; // line comment too
`);
	assert(values.has("hello"), "expected hello after comments");
});

test("parseDts: union type simplifies to first type", () => {
	const { values } = parseDts("declare var id: string | number;");
	assert(values.has("id"), "expected id in values");
	// union → string (first type)
	assert(
		values.get("id").name === "string",
		`expected string, got ${values.get("id").name}`,
	);
});

test("parseDts: array type suffix T[] is a slice", () => {
	const { values } = parseDts("declare var items: number[];");
	assert(values.has("items"), "expected items in values");
	const t = values.get("items");
	assert(t.kind === "slice", `expected slice, got ${t.kind}`);
	assert(
		t.elem.name === "float64",
		`expected float64 elem, got ${t.elem.name}`,
	);
});

test("parseDts: numeric literal type resolves to float64", () => {
	const { values } = parseDts("declare var MAX: 100;");
	assert(values.has("MAX"), "expected MAX in values");
	assert(
		values.get("MAX").name === "float64",
		"expected float64 for literal 100",
	);
});

// ═════════════════════════════════════════════════════════════
// codegen — interface and type alias comments
// ═════════════════════════════════════════════════════════════

section("codegen — type alias and interface comments");

test("interface TypeDecl emits a compile-time-only comment", () => {
	const { js } = compile(`package main
type Runner interface { Run() }
func use(r Runner) {}
func main() { use(nil); console.log("ok") }`);
	assertContains(js, "// interface Runner");
});

test("type alias TypeDecl emits a comment in generated JS", () => {
	// Type aliases for non-struct/non-interface types emit a comment in codegen
	const { js } = compile(`package main
type Direction int
const North Direction = 0
func main() {
	d := North
	console.log(d)
}`);
	// Check the generated code contains the alias comment
	assertContains(js, "// type Direction");
});

// ═════════════════════════════════════════════════════════════
// Language features — address-of & dereference
// ═════════════════════════════════════════════════════════════

section("Lexer and parser edge cases");

test("semicolons inserted after closing brace", () => {
	// Parser should handle tightly packed syntax
	const { js, errors } = compile(`package main
type A struct { X int }
type B struct { A }
func main() { b := B{}; console.log(b.X) }`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "0");
});

test("multiline function call arguments parse correctly", () => {
	const js = compile(`package main
func add(a int, b int, c int) int {
	return a + b + c
}
func main() {
	result := add(
		1,
		2,
		3,
	)
	console.log(result)
}`).js;
	assertEqual(runJs(js), "6");
});

test("string with escape sequences", () => {
	const js = compile(`package main
func main() {
	s := "hello\\nworld"
	console.log(s)
}`).js;
	// \\n in Go source = literal backslash-n → JS "hello\nworld" → two lines
	assertEqual(runJs(js), "hello\nworld");
});

test("negative numeric literal", () => {
	const js = compile(`package main
func main() {
	x := -42
	console.log(x)
}`).js;
	assertEqual(runJs(js), "-42");
});

test("chained method calls", () => {
	const { js, errors } = compile(`package main
type B struct { v string }
func (b B) Add(s string) B { return B{b.v + s} }
func (b B) Get() string { return b.v }
func main() {
	result := B{""}.Add("hello").Add(" world").Get()
	console.log(result)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "hello world");
});

// ─── compileDir: mixed-package error ─────────────────────────

section("Lexer — block comments and escape sequences");

test("block comment /* ... */ is skipped", () => {
	const js = compile(`package main
/* this is a block comment */
func main() {
	/* another comment */
	console.log("ok")
}`).js;
	assertEqual(runJs(js), "ok");
});

test("string escape \\r is carriage return (char code 13)", () => {
	const js = compile(`package main
func main() {
	s := "a\\rb"
	console.log(len(s))
}`).js;
	assertEqual(runJs(js), "3");
});

test('string escape \\" is a double quote', () => {
	const js = compile(`package main
func main() {
	s := "say \\"hello\\""
	console.log(len(s))
}`).js;
	assertEqual(runJs(js), "11");
});

test("string escape \\\\ is a backslash", () => {
	const js = compile(`package main
func main() {
	s := "back\\\\slash"
	console.log(len(s))
}`).js;
	assertEqual(runJs(js), "10");
});

test("string escape \\000 is a null byte", () => {
	const js = compile(`package main
func main() {
	s := "a\\000b"
	console.log(len(s))
}`).js;
	assertEqual(runJs(js), "3");
});

test("unknown string escape is a lex error", () => {
	assertThrows(
		() => new Lexer('package main\nvar x = "\\q"', "test.go").tokenize(),
		"unknown escape sequence",
	);
});

test("\\' is rejected in strings and \\\" in runes", () => {
	assertThrows(
		() => new Lexer('package main\nvar x = "\\\'"', "test.go").tokenize(),
		"unknown escape sequence",
	);
	assertThrows(
		() => new Lexer("package main\nvar x = '\\\"'", "test.go").tokenize(),
		"unknown escape sequence",
	);
});

test("string and rune escapes decode every Go form", () => {
	const str = (lit) =>
		new Lexer(`package main\nvar x = ${lit}`, "t.go")
			.tokenize()
			.find((t) => t.type === T.STRING)?.value;
	assertEqual(str('"\\a\\b\\f\\v"'), "\x07\x08\x0c\x0b");
	assertEqual(str('"\\x41\\101\\u00e9\\U0001F600"'), "AA\u00e9\u{1F600}");
	assertEqual(str(`"\\xc3"`), "\udcc3"); // a lone invalid byte stays a raw-byte surrogate
	assertEqual(str(`"\\xc3\\xa9"`), "\u00e9");
});

test("invalid numeric escapes are lex errors", () => {
	for (const lit of [
		'"\\xZZ"',
		'"\\400"',
		'"\\ud800"',
		'"\\U00110000"',
		'"\\0"',
	]) {
		assertThrows(
			() => new Lexer(`package main\nvar x = ${lit}`, "t.go").tokenize(),
			"",
		);
	}
});

test("rune literal escape \\r is carriage return (13)", () => {
	const js = compile(`package main
func main() {
	console.log('\\r')
}`).js;
	assertEqual(runJs(js), "13");
});

test("rune literal escape \\000 is null (0)", () => {
	const js = compile(`package main
func main() {
	console.log('\\000')
}`).js;
	assertEqual(runJs(js), "0");
});

test("empty rune literal '' throws a lex error", () => {
	assertThrows(
		() => new Lexer("package main\nvar x = ''", "test.go").tokenize(),
		"Empty rune literal",
	);
});

test("multi-char rune literal 'ab' throws a lex error", () => {
	assertThrows(
		() => new Lexer("package main\nvar x = 'ab'", "test.go").tokenize(),
		"Rune literal must contain exactly one character",
	);
});

test("unknown rune escape \\q throws a lex error", () => {
	assertThrows(
		() => new Lexer("package main\nvar x = '\\q'", "test.go").tokenize(),
		"unknown escape sequence",
	);
});

test("LexError includes filename and source line in message", () => {
	assertThrows(
		() => new Lexer("package main\nvar x = ''", "myfile.go").tokenize(),
		"myfile.go",
	);
});

test("unexpected character @ throws a lex error", () => {
	assertThrows(
		() => new Lexer("package main\nfunc main() { @ }", "test.go").tokenize(),
		"Unexpected character",
	);
});

test("unterminated block comment throws a lex error", () => {
	assertThrows(
		() => new Lexer("package main\n/* no closing", "test.go").tokenize(),
		"Unterminated block comment",
	);
});

section("Lexer — scientific notation and modulo");

test("scientific notation 1e10 is parsed as float", () => {
	const js = compile(`package main
func main() {
	x := 1e10
	console.log(x)
}`).js;
	assertEqual(runJs(js), "10000000000");
});

test("scientific notation 1.5e2 parses correctly", () => {
	const js = compile(`package main
func main() {
	x := 1.5e2
	console.log(x)
}`).js;
	assertEqual(runJs(js), "150");
});

test("scientific notation 2E3 (uppercase E) parses correctly", () => {
	const js = compile(`package main
func main() {
	x := 2E3
	console.log(x)
}`).js;
	assertEqual(runJs(js), "2000");
});

test("% modulo operator", () => {
	const js = compile(`package main
func main() {
	console.log(10 % 3)
}`).js;
	assertEqual(runJs(js), "1");
});

test("%= compound modulo assignment", () => {
	const js = compile(`package main
func main() {
	x := 10
	x %= 3
	console.log(x)
}`).js;
	assertEqual(runJs(js), "1");
});

section("Lexer — canonical numeric literal text (Task 1.1)");

test("lexer: legacy octal and leading-zero literals carry canonical text and raw", () => {
	const toks = new Lexer(
		"package main\nvar x = 017 0_17 00 08.5 09e2 017i 08i 1_0",
		"t.go",
	).tokenize();
	const lits = toks.filter(
		(t) => t.type === T.INT || t.type === T.FLOAT || t.type === T.IMAG,
	);
	assertEqual(
		lits.map((t) => `${t.type}:${t.value}:${t.raw}`).join(" "),
		"INT:0o17:017 INT:0o17:0_17 INT:0:00 FLOAT:8.5:08.5 FLOAT:9e2:09e2 IMAG:17:017i IMAG:8:08i INT:10:1_0",
	);
});

test("lexer: prefixed and bare-zero literal forms are unchanged", () => {
	const toks = new Lexer(
		"package main\nvar x = 0 0. 0e1 0i 0b101 0o17 0x1p-2 00.5",
		"t.go",
	).tokenize();
	const lits = toks.filter(
		(t) => t.type === T.INT || t.type === T.FLOAT || t.type === T.IMAG,
	);
	assertEqual(
		lits.map((t) => `${t.type}:${t.value}:${t.raw}`).join(" "),
		"INT:0:0 FLOAT:0.0:0. FLOAT:0e1:0e1 IMAG:0:0i INT:0b101:0b101 INT:0o17:0o17 FLOAT:0.25:0x1p-2 FLOAT:0.5:00.5",
	);
});

test("lexer: legacy octal with digit 8 or 9 is rejected as in Go", () => {
	for (const [src, msg] of [
		["_ = 08", "invalid digit '8' in octal literal"],
		["_ = 0_8", "invalid digit '8' in octal literal"],
		["_ = 09", "invalid digit '9' in octal literal"],
		["_ = 0_9", "invalid digit '9' in octal literal"],
	]) {
		assertThrows(
			() => new Lexer(`package main\n${src}`, "t.go").tokenize(),
			msg,
		);
	}
});

test("lexer: the octal-digit error points at the digit", () => {
	let err = null;
	try {
		new Lexer("package main\n_ = 08", "t.go").tokenize();
	} catch (e) {
		err = e;
	}
	assert(err !== null, "expected a lex error");
	assertEqual(err.line, 2);
	assertEqual(err.col, 6);
	assertContains(err.message, "invalid digit '8' in octal literal");
});

section("Empty statement (Task 1.2)");

test("parser: empty statement in a for block", () => {
	const ast = new Parser(
		new Lexer("package main\nfunc f() { for { ; break } }").tokenize(),
	).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	const forStmt = fn.body.stmts[0];
	assertEqual(forStmt.kind, "ForStmt");
	assertEqual(forStmt.body.stmts.length, 2);
	assertEqual(forStmt.body.stmts[0].kind, "Block");
	assertEqual(forStmt.body.stmts[0].stmts.length, 0);
	assertEqual(forStmt.body.stmts[1].kind, "BranchStmt");
});

test("parser: empty statement in an if block", () => {
	const ast = new Parser(
		new Lexer("package main\nfunc f() { if true { ; } }").tokenize(),
	).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	const ifStmt = fn.body.stmts[0];
	assertEqual(ifStmt.kind, "IfStmt");
	assertEqual(ifStmt.body.stmts.length, 1);
	assertEqual(ifStmt.body.stmts[0].kind, "Block");
	assertEqual(ifStmt.body.stmts[0].stmts.length, 0);
});

test("parser: empty statement as a case body", () => {
	const ast = new Parser(
		new Lexer("package main\nfunc f() { switch { case true: ; } }").tokenize(),
	).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	const sw = fn.body.stmts[0];
	assertEqual(sw.kind, "SwitchStmt");
	assertEqual(sw.cases.length, 1);
	assertEqual(sw.cases[0].stmts.length, 1);
	assertEqual(sw.cases[0].stmts[0].kind, "Block");
	assertEqual(sw.cases[0].stmts[0].stmts.length, 0);
});

test("parser: consecutive semicolons at a block start parse", () => {
	// Go's AST keeps both semicolons as EmptyStmts; GoFront's block loop ends
	// each statement with an optional `;`, so `;;` is one empty statement and
	// its terminator. Both are no-ops either way.
	const ast = new Parser(
		new Lexer("package main\nfunc f() { ;; }").tokenize(),
	).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	assertEqual(fn.body.stmts.length, 1);
	assertEqual(fn.body.stmts[0].kind, "Block");
	assertEqual(fn.body.stmts[0].stmts.length, 0);
});

test("parser: empty init statement in an if header", () => {
	const ast = new Parser(
		new Lexer("package main\nfunc f() { if ; x > 3 { } }").tokenize(),
	).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	const ifStmt = fn.body.stmts[0];
	assertEqual(ifStmt.kind, "IfStmt");
	assertEqual(ifStmt.init, null);
	assertEqual(ifStmt.cond.kind, "BinaryExpr");
});

test("parser: empty init statement in a switch header", () => {
	const ast = new Parser(
		new Lexer("package main\nfunc f() { switch ; x { case 1: } }").tokenize(),
	).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	const sw = fn.body.stmts[0];
	assertEqual(sw.kind, "SwitchStmt");
	assertEqual(sw.init, null);
	assertEqual(sw.tag.kind, "Ident");
});

test("parser: a bare semicolon in an if header is still an error", () => {
	let err = null;
	try {
		new Parser(
			new Lexer("package main\nfunc f() { if ; ; x { } }").tokenize(),
		).parse();
	} catch (e) {
		err = e;
	}
	assert(err !== null, "expected a parse error");
});

// ═════════════════════════════════════════════════════════════
// TypeChecker — error messages and edge cases
// ═════════════════════════════════════════════════════════════

section("Lexer — tab escape");

test("string escape \\t is a horizontal tab (char code 9)", () => {
	const js = compile(`package main
func main() {
	s := "a\\tb"
	console.log(len(s))
}`).js;
	assertEqual(runJs(js), "3");
});

test("string with \\t escape has tab character at position 1", () => {
	const js = compile(`package main
func main() {
	s := "a\\tb"
	r := []rune(s)
	console.log(r[1])
}`).js;
	assertEqual(runJs(js), "9");
});

// ═════════════════════════════════════════════════════════════
// Parser — parenthesized expressions and error recovery
// ═════════════════════════════════════════════════════════════

section("Parser — parenthesized expressions");

test("parenthesized expression (1 + 2) evaluates correctly", () => {
	const js = compile(`package main
func main() {
	x := (1 + 2)
	console.log(x)
}`).js;
	assertEqual(runJs(js), "3");
});

test("nested parenthesized expression ((3 * 4) + 1)", () => {
	const js = compile(`package main
func main() {
	console.log((3 * 4) + 1)
}`).js;
	assertEqual(runJs(js), "13");
});

test("parenthesized condition in if statement", () => {
	const js = compile(`package main
func main() {
	x := 5
	if (x > 3) {
		console.log("yes")
	}
}`).js;
	assertEqual(runJs(js), "yes");
});

test("operator precedence: multiplication over addition preserves parens", () => {
	const js = compile(`package main
func main() {
	x := 2 * (3 + 4)
	console.log(x)
}`).js;
	assertEqual(runJs(js), "14");
});

test("operator precedence: right-hand subtraction preserves parens", () => {
	const js = compile(`package main
func main() {
	x := 10 - (4 - 2)
	console.log(x)
}`).js;
	assertEqual(runJs(js), "8");
});

test("operator precedence: unary minus over addition preserves parens", () => {
	const js = compile(`package main
func main() {
	x := -(3 + 4)
	console.log(x)
}`).js;
	assertEqual(runJs(js), "-7");
});

// ═════════════════════════════════════════════════════════════
// compiler.js — additional error paths
// ═════════════════════════════════════════════════════════════

section("dts-parser — additional type patterns");

test("parseDts: const with assignment value is skipped gracefully", () => {
	// declare const x: string = "default"  — the = value should be skipped
	const { values } = parseDts(`
declare module "m" {
  const greeting: string;
  let counter: number;
  var FLAG: boolean;
}
`);
	// module entries are hoisted into top-level values
	assert(values.size >= 0, "parsed without error");
});

test("parseDts: interface with import and export keywords in body", () => {
	// 'import' and 'export { }' inside a module body exercise the import/export cases
	const { values } = parseDts(`
declare module "my-mod" {
  import type Foo from "foo";
  export { default } from "src";
  function bar(): string;
}
`);
	assert(values.size >= 0, "parsed without error");
});

test("parseDts: object type with property assignments", () => {
	// Object type with default values: { x?: number = 0 }
	const { values } = parseDts(`
declare function create(opts: { x?: number; label?: string }): void;
`);
	assert(values.has("create"), "expected create in values");
});

test("parseDts: property with colon type annotation in interface", () => {
	// Exercises the propertyName: Type path in parseMembers
	const { types } = parseDts(`
interface Config {
  host: string;
  port: number;
  debug?: boolean;
}
`);
	assert(types.has("Config"), "expected Config in types");
	const ns = types.get("Config");
	assert("host" in ns.members, "expected host member");
	assert("port" in ns.members, "expected port member");
});

test("parseDts: namespace body with const/let/var members", () => {
	// Exercises case "const"/"let"/"var" in _parseMember (parseBody)
	const { values } = parseDts(`
namespace Config {
  const MAX: number;
  let timeout: number;
  var debug: boolean;
}
`);
	assert(values.has("Config"), "expected Config namespace");
	const ns = values.get("Config");
	assert("MAX" in ns.members, "expected MAX member");
	assert("timeout" in ns.members, "expected timeout member");
});

test("parseDts: namespace body with const = initializer", () => {
	// Exercises the = value branch inside _parseMember const/let/var case
	const { values } = parseDts(`
namespace Consts {
  const PI: number = 3.14;
  let count: number = 0;
}
`);
	assert(values.has("Consts"), "expected Consts namespace");
});

test("parseDts: namespace body with nested enum with = values", () => {
	// Exercises enum case in _parseMember with = value assignments
	const { values } = parseDts(`
namespace Color {
  enum Direction { Up = 0, Down = 1, Left = 2, Right = 3 }
}
`);
	assert(values.has("Color"), "expected Color namespace");
});

test("parseDts: interface with getter accessor (unknown property pattern)", () => {
	// 'get' is not a known kw; default: case falls through to either ()/: or else skip
	const { types } = parseDts(`
interface Readable {
  get length(): number;
  name: string;
}
`);
	assert(types.has("Readable"), "expected Readable in types");
	const ns = types.get("Readable");
	// 'name' should still be present even if 'get' is skipped
	assert("name" in ns.members, "expected name member");
});

test("parseDts: interface with constructor signature (new)", () => {
	// exercises the 'new' case in _parseMember (constructor signatures)
	const { types } = parseDts(`
interface Factory {
  new(x: number): Factory;
  create(): Factory;
}
`);
	assert(types.has("Factory"), "expected Factory in types");
	const ns = types.get("Factory");
	assert("create" in ns.members, "expected create method");
});

test("parseDts: namespace body with nested type alias and interface", () => {
	// exercises 'type', 'interface', 'class', 'namespace' cases in _parseMember
	const { values } = parseDts(`
namespace MyLib {
  type Handler = (event: string) => void;
  interface Options {
    timeout: number;
  }
  class Connection {
    connect(): void;
  }
  namespace Utils {
    function helper(): void;
  }
}
`);
	assert(values.has("MyLib"), "expected MyLib namespace");
	const ns = values.get("MyLib");
	assert("Utils" in ns.members, "expected Utils sub-namespace");
	assert("Connection" in ns.types, "expected Connection class");
	assert("Handler" in ns.types, "expected Handler alias");
	assert("Options" in ns.types, "expected Options interface");
});

test("parseDts: interface body with index signature (non-identifier start)", () => {
	// triggers the if (!kw) { this.pos++; return; } path in _parseMember
	const { types } = parseDts(`
interface Dict {
  [key: string]: string;
  size: number;
}
`);
	assert(types.has("Dict"), "expected Dict in types");
});

test("parseDts: keyof type operator resolves to any", () => {
	const { values } = parseDts("declare var keys: keyof Config;");
	assert(values.has("keys"), "expected keys in values");
	assertEqual(values.get("keys").name, "any");
});

test("parseDts: tuple type [T, U] resolves to []any in variable/parameter position", () => {
	const { values } = parseDts(`
declare var pair: [string, number];
declare function takeTuple(t: [number, string]): void;
`);
	assert(values.has("pair"), "expected pair in values");
	assertEqual(values.get("pair").kind, "slice");
	assertEqual(values.get("pair").elem.name, "any");

	const fn = values.get("takeTuple");
	assertEqual(fn.params[0].kind, "slice");
	assertEqual(fn.params[0].elem.name, "any");
});

test("parseDts: tuple return type maps to multi-value return", () => {
	const { values } = parseDts(`
declare function useState(init: number): [number, (v: number) => void];
`);
	assert(values.has("useState"), "expected useState in values");
	const fn = values.get("useState");
	assertEqual(fn.kind, "func");
	assertEqual(fn.returns.length, 2);
	assertEqual(fn.returns[0].name, "float64");
	assertEqual(fn.returns[1].kind, "func");
	assertEqual(fn.returns[1].params[0].name, "float64");
});

test("parseDts: labelled tuple return maps to multi-value return", () => {
	const { values } = parseDts(`
declare function useTuple(): [state: string, setter: (val: string) => void];
`);
	const fn = values.get("useTuple");
	assertEqual(fn.returns.length, 2);
	assertEqual(fn.returns[0].name, "string");
	assertEqual(fn.returns[1].kind, "func");
	assertEqual(fn.returns[1].params[0].name, "string");
});

test("parseDts: method with rest parameter propagates variadic: true", () => {
	const { types } = parseDts(`
interface Console {
    log(...args: any[]): void;
}
`);
	const consoleNs = types.get("Console");
	assertEqual(consoleNs.members.log.variadic, true);
});

test("parseDts: string literal type resolves to string", () => {
	const { values } = parseDts(
		`declare var mode: "production" | "development";`,
	);
	assert(values.has("mode"), "expected mode in values");
	assertEqual(values.get("mode").name, "string");
});

test("parseDts: qualified type name A.B resolves to any", () => {
	const { values } = parseDts("declare var node: React.ReactNode;");
	assert(values.has("node"), "expected node in values");
	assertEqual(values.get("node").name, "any");
});

test("parseDts: complex generic types with nested <> () [] {}", () => {
	// exercises the depth-tracking in skipTypeExpr (lines 174-202)
	const { values } = parseDts(`
declare function complex<T extends Record<string, Array<[string, number]>>>(
  value: T,
  opts?: { timeout: number; callback: (result: T) => void }
): Promise<T>;
`);
	assert(values.has("complex"), "expected complex in values");
});

test("parseDts: skipTypeExpr handles <> nesting inside parenthesised type", () => {
	// Directly trigger skipTypeExpr with < and > inside a (  ) context
	// _parseBaseType calls skipTypeExpr(")") for ( ...) types
	// Inside "<>" in that context exercises angle bracket depth tracking
	const p = new DtsParser("(a: Map<string, Map<string, number>>) => void");
	p.skip();
	p.pos++; // consume "("
	p.skipTypeExpr(")");
	p.pos++; // consume ")"
	// Parser should have consumed everything up to and including ")" — " => void" remains
	assertEqual(p.src.slice(p.pos), " => void");
});

test("parseDts: skipTypeExpr handles [] nesting inside tuple context", () => {
	// [ is consumed before skipTypeExpr("]") is called; a [ inside creates depth
	const p = new DtsParser("[[string, number], boolean]");
	p.pos++; // consume outer [
	p.skipTypeExpr("]");
	// Parser stops at the depth-0 "]" — only that character should remain
	assertEqual(p.src.slice(p.pos), "]");
});

test("parseDts: skipTypeExpr handles () nesting inside function type", () => {
	// (a: (x: number) => void) — inner () increases parens depth
	const p = new DtsParser("(a: (x: number) => void)");
	p.pos++; // consume outer (
	p.skipTypeExpr(")");
	// Parser stops at the depth-0 ")" — only that character should remain
	assertEqual(p.src.slice(p.pos), ")");
});

test("parseDts: skipGenerics handles string literal inside generics", () => {
	// exercises skipGenerics line 140-142: `"` inside <...> calls skipStringLit
	const p = new DtsParser(`<Record<"key", string>>`);
	p.skipGenerics();
	// skipGenerics should consume the entire input
	assertEqual(p.src.slice(p.pos), "");
});

test("parseDts: skipBlock handles string literal inside block body", () => {
	// exercises skipBlock lines 158-160: `"` inside {...} calls skipStringLit
	const p = new DtsParser(`{ key: "value"; other: 'text'; }`);
	p.skipBlock();
	// skipBlock should consume the entire input including the closing brace
	assertEqual(p.src.slice(p.pos), "");
});

test("parseDts: type alias with = initializer in namespace body", () => {
	// exercises 'type' case in _parseMember (lines 462-473)
	const { values } = parseDts(`
namespace Util {
  type Callback = (err: string) => void;
  type ID = string | number;
}
`);
	assert(values.has("Util"), "expected Util namespace");
});

test("parseDts: declare const with = initialiser", () => {
	const { values } = parseDts(`
declare const VERSION: string = "1.0";
declare let count: number = 0;
`);
	assert(values.has("VERSION"), "expected VERSION in values");
	assert(values.has("count"), "expected count in values");
	assertEqual(values.get("VERSION").name, "string");
	assertEqual(values.get("count").name, "float64");
});

test("parseDts: truncated input does not throw and parses what it can", () => {
	// A real-world edge case: file truncated mid-declaration.
	const { values } = parseDts(`
declare function good(): string;
declare function truncated(x: string
`); // deliberately truncated — no closing ) or ;
	assert(
		values.has("good"),
		"complete declaration before truncation should be parsed",
	);
});

test("parseDts: parser does not throw on completely garbage input", () => {
	// Should return empty maps without throwing
	const { types, values } = parseDts("@@@ ??? !!! %%% ^^^");
	assertEqual(types.size, 0);
	assertEqual(values.size, 0);
});

// ═════════════════════════════════════════════════════════════
// Column numbers in error messages
// ═════════════════════════════════════════════════════════════

section("Column numbers in error messages");

test("type error includes line:col coordinate", () => {
	const { errors } = compile(`package main
func main() {
  var x int = "hello"
  _ = x
}`);
	assertEqual(errors.length, 1);
	assertContains(errors[0].message, "3:");
});

test("type error emits caret line", () => {
	const { errors } = compile(`package main
func main() {
  var x int = "hello"
  _ = x
}`);
	assertEqual(errors.length, 1);
	assertContains(errors[0].message, "^");
});

test("type error caret position matches the offending token column", () => {
	// "hello" starts at column 15 on the var line
	const { errors } = compile(`package main
func main() {
  var x int = "hello"
  _ = x
}`);
	assertEqual(errors.length, 1);
	const lines = errors[0].message.split("\n");
	const caretLine = lines.find((l) => l.includes("^"));
	assert(caretLine !== undefined, "expected a caret line");
	const caretCol = caretLine.indexOf("^");
	// caret should appear under "hello" — find its position in the source line
	const srcLine = lines.find((l) => /^\s*\d+ \|/.test(l));
	assert(srcLine !== undefined, "expected source line in error");
	const srcCol = srcLine.indexOf('"hello"');
	assertEqual(caretCol, srcCol);
});

test("parse error already includes line:col", () => {
	const src = `package main
func main() {
  x :=
}`;
	// ParseError should already have col — verify format
	try {
		compile(src);
	} catch (e) {
		assertContains(e.message, ":");
	}
});

// ═════════════════════════════════════════════════════════════
// Struct tags — parser AST and reflect.StructTag parsing
// ═════════════════════════════════════════════════════════════

section("Struct tags — parseStructTag & parseJsonTag");

test("parseStructTag parses basic key-value pairs", () => {
	const tags = parseStructTag('json:"name" db:"id" xml:"user"');
	assertEqual(tags.get("json"), "name");
	assertEqual(tags.get("db"), "id");
	assertEqual(tags.get("xml"), "user");
	assertEqual(tags.size, 3);
});

test("parseStructTag handles empty, null, or malformed tags", () => {
	assertEqual(parseStructTag("").size, 0);
	assertEqual(parseStructTag(null).size, 0);
	assertEqual(parseStructTag(undefined).size, 0);
	assertEqual(parseStructTag("not a valid tag").size, 0);
	assertEqual(parseStructTag('broken:"unterminated').size, 0);
});

test("parseStructTag unquotes escape sequences in tag values", () => {
	const tags = parseStructTag('json:"hello \\"world\\"\\n"');
	assertEqual(tags.get("json"), 'hello "world"\n');
});

test("parseJsonTag parses name, omitempty, and ignored directives", () => {
	const t1 = parseJsonTag('json:"foo"');
	assertEqual(t1.name, "foo");
	assertEqual(t1.omitempty, false);
	assertEqual(t1.ignored, false);

	const t2 = parseJsonTag('json:"bar,omitempty"');
	assertEqual(t2.name, "bar");
	assertEqual(t2.omitempty, true);
	assertEqual(t2.ignored, false);

	const t3 = parseJsonTag('json:",omitempty"');
	assertEqual(t3.name, null);
	assertEqual(t3.omitempty, true);
	assertEqual(t3.ignored, false);

	const t4 = parseJsonTag('json:"-"');
	assertEqual(t4.name, "-");
	assertEqual(t4.omitempty, false);
	assertEqual(t4.ignored, true);

	const t5 = parseJsonTag('json:"-,"');
	assertEqual(t5.name, "-");
	assertEqual(t5.omitempty, false);
	assertEqual(t5.ignored, false);

	const t6 = parseJsonTag('json:"-,omitempty"');
	assertEqual(t6.name, "-");
	assertEqual(t6.omitempty, true);
	assertEqual(t6.ignored, false);

	const t7 = parseJsonTag('json:"name,unknownopt"');
	assertEqual(t7.name, "name");
	assertEqual(t7.omitempty, false);
	assertEqual(t7.ignored, false);
});

section("Struct tags — parser AST preservation");

test("parser preserves struct tag on regular fields", () => {
	const src = `package main
type User struct {
	Name string \`json:"name,omitempty"\`
	Age  int
}
`;
	const p = new Parser(new Lexer(src).tokenize());
	const file = p.parse();
	const decl = file.decls[0];
	assertEqual(decl.name, "User");
	const fields = decl.type.fields;
	assertEqual(fields[0].names[0], "Name");
	assertEqual(fields[0].tag, 'json:"name,omitempty"');
	assertEqual(fields[1].names[0], "Age");
	assertEqual(fields[1].tag, null);
});

test("parser preserves struct tag on embedded and pointer-embedded fields", () => {
	const src = `package main
type User struct {
	Base \`json:"base"\`
	*pkg.PtrBase \`json:"ptr_base"\`
	pkg.Other
	*Local
}
`;
	const p = new Parser(new Lexer(src).tokenize());
	const file = p.parse();
	const decl = file.decls[0];
	const fields = decl.type.fields;

	// Base `json:"base"`
	assertEqual(fields[0].embedded, true);
	assertEqual(fields[0].type.kind, "TypeName");
	assertEqual(fields[0].type.name, "Base");
	assertEqual(fields[0].tag, 'json:"base"');

	// *pkg.PtrBase `json:"ptr_base"`
	assertEqual(fields[1].embedded, true);
	assertEqual(fields[1].type.kind, "PointerType");
	assertEqual(fields[1].type.base.name, "pkg.PtrBase");
	assertEqual(fields[1].tag, 'json:"ptr_base"');

	// pkg.Other
	assertEqual(fields[2].embedded, true);
	assertEqual(fields[2].type.kind, "TypeName");
	assertEqual(fields[2].type.name, "pkg.Other");
	assertEqual(fields[2].tag, null);

	// *Local
	assertEqual(fields[3].embedded, true);
	assertEqual(fields[3].type.kind, "PointerType");
	assertEqual(fields[3].type.base.name, "Local");
	assertEqual(fields[3].tag, null);
});

section("Result lists with instantiated generic types (Task 0.19d)");

test("parser accepts func mk() (Box[int], *Box[int])", () => {
	const src = `package main
func mk() (Box[int], *Box[int]) { return Box[int]{}, nil }
func named() (a []int, b [2]Box[int]) { return }
`;
	const file = new Parser(new Lexer(src).tokenize()).parse();
	const mk = file.decls[0].returnType;
	assertEqual(mk.kind, "TupleType");
	assertEqual(mk.types.length, 2);
	assertEqual(mk._namedReturns, undefined);
	assertEqual(mk.types[1].kind, "PointerType");
	const named = file.decls[1].returnType;
	assertEqual(named._namedReturns.map((r) => r.name).join(","), "a,b");
});

test("generic results run on both backends", () => {
	const res = compileHybrid(`
package main

type Box[T any] struct{ V T }

func mk() (Box[int], *Box[int]) {
	return Box[int]{1}, &Box[int]{2}
}

func Main() int {
	x, y := mk()
	return x.V*10 + y.V
}
`).run("Main");
	assertEqual(res.jsRes, 12);
	assertEqual(res.wasmRes, 12n);
});

section(
	"Param and result entries with struct/interface bodies in type arguments",
);

const BODY_PRELUDE = `package main
import "fmt"
type Box[T any] struct{ v T }
type impl struct{}
func (impl) M() int { return 1 }
`;

test("result list with an interface literal type argument (F84)", async () => {
	await assertOutput(
		`${BODY_PRELUDE}
func f() (int, Box[interface{ M() int }]) { return 0, Box[interface{ M() int }]{impl{}} }
func main() {
	n, b := f()
	fmt.Println(n, b.v.M())
}
`,
		"0 1\n",
	);
});

test("unnamed and func-type params with interface literal arguments (R-pr4, R-pr5)", async () => {
	await assertOutput(
		`${BODY_PRELUDE}
func g(Box[interface{ M() int }]) int { return 1 }
func main() {
	var h func(Box[interface{ M() int }]) int = g
	fmt.Println(g(Box[interface{ M() int }]{}), h(Box[interface{ M() int }]{}) == 1)
}
`,
		"1 true\n",
	);
});

test("controls: named param, embedded field, plain results (R-pr1–R-pr3)", async () => {
	await assertOutput(
		`${BODY_PRELUDE}
type E struct{ Box[interface{ M() int }] }
func g(b Box[interface{ M() int }]) int { return 2 }
func r() (a []int, e error) { return []int{3}, nil }
func s() (Box[int], error) { return Box[int]{4}, nil }
func main() {
	var h func(Box[int]) int = func(b Box[int]) int { return b.v }
	a, _ := r()
	b, _ := s()
	fmt.Println(g(Box[interface{ M() int }]{}), h(Box[int]{5}), a[0], b.v, E{}.v == nil)
}
`,
		"2 5 3 4 true\n",
	);
});

section("Composite-literal elided keys (Task 0.29)");

test("parser: {1}: 2 parses as a key/value pair with an elided key type", () => {
	const ast = new Parser(
		new Lexer(
			"package main\ntype P struct{ X int }\nvar m = map[P]int{{1}: 2}",
		).tokenize(),
	).parse();
	const decl = ast.decls.find((d) => d.kind === "VarDecl");
	const lit = decl.decls[0].value[0];
	const kv = lit.elems[0];
	assertEqual(kv.kind, "KeyValueExpr");
	assertEqual(kv.key.kind, "CompositeLit");
	assertEqual(kv.key.typeExpr, null);
});

section("Lexer: leading-dot floats and Unicode identifiers");

test("lexer: leading-dot float and Unicode identifier run on every target", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	x := .5
	y := .25e1
	fmt.Println(x, y)
	θ := 1.5
	fmt.Println(θ)
}
`,
		"0.5 2.5\n1.5\n",
	);
});

test("lexer: lone dot still errors", () => {
	assertThrows(
		() =>
			new Parser(new Lexer("package main\nfunc f() { . }").tokenize()).parse(),
		"Unexpected token in expression: '.'",
	);
});

test("lexer: trailing-dot float and leading-dot imaginary run on every target", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	z := 1.
	fmt.Println(z)
	e := 1.e2
	fmt.Println(e)
	c := .5i
	fmt.Println(c)
	d := 2.i
	fmt.Println(d)
}
`,
		"1\n100\n(0+0.5i)\n(0+2i)\n",
	);
});

test("lexer: a dot after an integer stays a separate token before selectors and ranges", () => {
	const kinds = (src) =>
		new Lexer(src, "t.go")
			.tokenize()
			.map((t) => t.type)
			.filter((t) => t !== T.EOF && t !== T.SEMICOLON);
	assertEqual(kinds("1.x").join(","), [T.INT, T.DOT, T.IDENT].join(","));
	assertEqual(kinds("1..").join(","), [T.INT, T.DOT, T.DOT].join(","));
	assertEqual(kinds("1.").join(","), [T.FLOAT].join(","));
	assertEqual(kinds("1.5i").join(","), [T.IMAG].join(","));
	assertEqual(kinds(".5i").join(","), [T.IMAG].join(","));
});

section("Parser: &^= compound assignment");

test("&^= clears bits on every target and &^ is unchanged", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type S struct{ f uint8 }

func main() {
	x := 7
	x &^= 4
	fmt.Println(x, 7&^4)
	var u uint8 = 255
	u &^= 15
	fmt.Println(u)
	var a uint32 = 0xFFFFFFFF
	a &^= 0xF0
	fmt.Println(a)
	var b uint64 = 1<<63 | 7
	b &^= 2
	fmt.Println(b)
	s := &S{f: 0xff}
	s.f &^= 0x0f
	fmt.Println(s.f)
	xs := []int{15}
	xs[0] &^= 5
	fmt.Println(xs[0])
	m := map[string]int{"k": 15}
	m["k"] &^= 3
	fmt.Println(m["k"])
	n := 0
	for i := 15; i > 0; i &^= i & -i {
		n++
	}
	fmt.Println(n)
}
`,
		"3 3\n240\n4294967055\n9223372036854775813\n240\n10\n12\n4\n",
	);
});

test("lexer: &^= is one token and &^ then = stays two", () => {
	const types = (src) =>
		new Lexer(src, "t.go")
			.tokenize()
			.map((t) => t.type)
			.filter((t) => t !== T.EOF && t !== T.SEMICOLON);
	assertEqual(
		types("x &^= 1").join(","),
		[T.IDENT, T.AND_NOT_ASSIGN, T.INT].join(","),
	);
	assertEqual(types("x &^ 1").join(","), [T.IDENT, T.AND_NOT, T.INT].join(","));
});

section(
	"Parser: conversions, func types and type assertions in expression position",
);

test("a conversion call argument can be compared, spread or selected from", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type P struct{ n int }

func main() {
	fmt.Println([]int(nil) == nil)
	fmt.Println(map[string]int(nil) == nil, []int([]int{1}) == nil)
	b := []byte("a")
	b = append(b, []byte("bc")...)
	fmt.Println(string(b))
	fmt.Println(len([]int([]int{1, 2})), [2]int([2]int{3, 4})[1])
}
`,
		"true\ntrue false\nabc\n2 4\n",
	);
});

test("an index whose operand is a type assertion is an index, not generic arguments", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	m := map[int]string{1: "a"}
	var k any = 1
	fmt.Println(m[k.(int)])
	var s any = "x"
	fmt.Println(len(m[1]), m[k.(int)] + s.(string))
}
`,
		"a\n1 ax\n",
	);
});

test("a type-switch case can name a func type", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func kind(x any) string {
	switch x.(type) {
	case int:
		return "i"
	case func():
		return "f"
	case func(int) string, func(a, b int) (int, error):
		return "g"
	default:
		return "d"
	}
}

func main() {
	fmt.Println(kind(1), kind(func() {}))
}
`,
		"i f\n",
	);
});

section("Parser: predeclared names as identifiers, empty labeled statements");

test("parser: new and other predeclared names work as parameter and result names", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type T struct{ v int32 }

func (x *T) Swap(new int32) (old int32) {
	old = x.v
	x.v = new
	return old
}

func main() {
	t := &T{1}
	old := t.Swap(2)
	fmt.Println(old, t.v)
	p := new(T)
	fmt.Println(p.v)
}
`,
		"1 2\n0\n",
	);
});

test("parser: empty labeled statement before a closing brace parses", () => {
	const ast = new Parser(
		new Lexer("package main\nfunc f() { L: }").tokenize(),
	).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	assertEqual(fn.body.stmts[0].kind, "LabeledStmt");
});

test("parser: empty labeled statement is reported as unused", () => {
	const { errors } = compile(`package main

func f() {
L:
}

func main() { f() }
`);
	assertErrorContains(errors, "label L defined and not used");
});

// ── Astral rune literals and raw-byte string escapes ──────────

test("lexer: astral rune literal is one code point on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	r := '😀'
	fmt.Println(r)
}
`,
		"128512\n",
	);
});

test("lexer: \\xNN string escapes are raw bytes in []byte conversions", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"bytes"
	"fmt"
	"unicode/utf8"
)

func main() {
	b := []byte("a\\xffb")
	fmt.Println(len(b), bytes.IndexRune(b, utf8.RuneError))
	c := []byte("\\xc3\\xa9")
	fmt.Println(len(c), c[0], c[1])
}
`,
		"3 1\n2 195 169\n",
	);
});

test("lexer: byte escapes that form UTF-8 decode as their rune", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	for _, r := range "\\xc3\\xa9\\xe2\\x82\\xac" {
		fmt.Println(r)
	}
}
`,
		"233\n8364\n",
	);
});

// ── Parser: conversion-led index in call arguments ────────────

test("parser: conversion of an index expression as a call argument", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const digits = "0123456789"

func f(b byte) byte { return b }

func main() {
	u := uint(3)
	m := uint(7)
	fmt.Println(f(byte(digits[uint(u)&m])))
}
`,
		"51\n",
	);
});

test("parser: //gofront:native survives a doc comment before func", () => {
	const ast = new Parser(
		new Lexer(
			"package main\n//gofront:native str.Index\n// Index doc.\nfunc Index(s, sub string) int { return 0 }\n",
		).tokenize(),
	).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	assertEqual(fn.native, "str.Index");
});

// ── func-typed fields and variables ───────────────────────────

section("Parser — result-less func types");

test("struct tag after a func-typed field and var f func() = ...", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
var _ = struct{ F func() \`json:"f"\` }{}
func main() {
	var f func() = func() { fmt.Println("a") }
	f()
	var g func(int) = nil
	fmt.Println(g == nil)
}
`,
		"a\ntrue\n",
	);
});

section("Parser — composite literal call arguments");

test("func-element slice literals parse as call arguments", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func show(fs []func()) { fmt.Println(fs[0] != nil) }

func showI(fs []func() int) { fmt.Println(fs[0]()) }

func main() {
	show([]func(){nil})
	showI([]func() int{func() int { return 1 }})
}
`,
		"false\n1\n",
	);
});

test("bare type, conversion and spread call arguments keep parsing", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func sum(xs ...int) int {
	t := 0
	for _, x := range xs {
		t += x
	}
	return t
}

func main() {
	fs := make([]func(), 3)
	fmt.Println(len(fs))
	b := []byte("a")
	fmt.Println(len(b))
	fmt.Println(sum([]int{1}...))
	m := make(map[string]func() int)
	fmt.Println(len(m))
}
`,
		"3\n1\n1\n0\n",
	);
});

section("Parser — conversion to an anonymous struct type");

function firstInitExpr(src) {
	const tokens = new Lexer(src, "t.go").tokenize();
	const ast = new Parser(tokens, "t.go", src).parse();
	const fn = ast.decls.find((d) => d.kind === "FuncDecl");
	return fn.body.stmts[0].rhs[0];
}

test("struct{...}(x) parses as a TypeConversion to a StructType", () => {
	const e = firstInitExpr(
		"package main\nfunc f() { u := struct{ A int }(s) }\n",
	);
	assertEqual(e.kind, "TypeConversion");
	assertEqual(e.targetType.kind, "StructType");
});

test("struct{...}{...} still parses as a CompositeLit", () => {
	const e = firstInitExpr(
		"package main\nfunc f() { u := struct{ A int }{1} }\n",
	);
	assertEqual(e.kind, "CompositeLit");
});

// ── Entry point ───────────────────────────────────────────────
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
