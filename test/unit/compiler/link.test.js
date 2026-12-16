// GoFront test suite — src/link/ (source-map merging, wasm unit linking,
// Go-source stdlib name mangling)

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Lexer } from "../../../src/lexer/lexer.js";
import {
	mangleCollidingValues,
	mangleStdlibAst,
	mangleStdlibNames,
	pkgSuffix,
	renameDotImportedValues,
} from "../../../src/link/pkg-names.js";
import { mergeCompilationChunks } from "../../../src/link/sourcemap.js";
import { checkGeneratedGo } from "../../../src/link/stdlib.js";
import {
	checkLinkCollisions,
	copyLinkPrograms,
	dequalifyBundledRefs,
	lowerStdlibRefs,
} from "../../../src/link/wasm.js";
import { reachableStdlibDecls } from "../../../src/lower/reachability.js";
import { forEachChild } from "../../../src/lower/walk.js";
import { Parser } from "../../../src/parser/index.js";
import {
	assert,
	assertEqual,
	assertThrows,
	ROOT,
	section,
	test,
} from "../helpers.js";

// ── Source-map merging ───────────────────────────────────────

section("Link — mergeCompilationChunks");

test("two chunks get offset mappings and a shared source table", () => {
	const merged = mergeCompilationChunks([
		{
			js: "a\nb",
			sourceFiles: ["/p/a.go"],
			sourcesContent: ["A"],
			mappings: [{ genLine: 1, srcLine: 1, srcFileIdx: 0 }],
		},
		{
			js: "c\nd",
			sourceFiles: ["/p/b.go", "/p/a.go"],
			sourcesContent: ["B", "A"],
			mappings: [
				{ genLine: 1, srcLine: 3, srcFileIdx: 0 },
				{ genLine: 2, srcLine: 7, srcFileIdx: 1 },
			],
		},
	]);
	assertEqual(merged.js, "a\nb\nc\nd");
	assertEqual(merged.sourceFiles.join(","), "/p/a.go,/p/b.go");
	assertEqual(merged.sourcesContent.join(","), "A,B");
	assertEqual(
		JSON.stringify(merged.mappings),
		JSON.stringify([
			{ genLine: 1, srcLine: 1, srcFileIdx: 0 },
			{ genLine: 3, srcLine: 3, srcFileIdx: 1 },
			{ genLine: 4, srcLine: 7, srcFileIdx: 0 },
		]),
	);
});

test("string and empty chunks are normalised or dropped", () => {
	const merged = mergeCompilationChunks([
		"x",
		null,
		{ js: "", sourceFiles: [], sourcesContent: [], mappings: [] },
		{
			js: "y",
			sourceFiles: ["/p/a.go"],
			sourcesContent: ["A"],
			mappings: [{ genLine: 1, srcLine: 2, srcFileIdx: 0 }],
		},
	]);
	assertEqual(merged.js, "x\ny");
	assertEqual(merged.mappings[0].genLine, 2);
	assert(
		mergeCompilationChunks([]).js === "",
		"no chunks gives an empty bundle",
	);
});

// ── WASM unit linking ────────────────────────────────────────

section("Link — checkLinkCollisions");

const unit = (pkgName, decls) => ({ pkgName, programs: [{ decls }] });
const fn = (name) => ({ kind: "FuncDecl", name });

test("a duplicate top-level name across two units is rejected", () => {
	assertThrows(
		() =>
			checkLinkCollisions([
				unit("a", [fn("Run"), fn("OnlyA")]),
				unit("b", [fn("Run")]),
			]),
		"cannot link wasm packages: 'Run' is declared in both 'a' and 'b' (linked wasm packages share one namespace)",
	);
});

test("distinct names, `_`, and repeats inside one unit are accepted", () => {
	checkLinkCollisions([
		unit("a", [
			fn("One"),
			fn("One"),
			{ kind: "VarDecl", decls: [{ names: ["_"] }] },
		]),
		unit("b", [fn("Two"), { kind: "VarDecl", decls: [{ names: ["_"] }] }]),
	]);
});

test("methods are keyed by receiver type", () => {
	const m = (recv, name) => ({
		kind: "MethodDecl",
		name,
		recvType: { name: recv },
	});
	checkLinkCollisions([unit("a", [m("T", "Get")]), unit("b", [m("U", "Get")])]);
	assertThrows(
		() =>
			checkLinkCollisions([
				unit("a", [m("T", "Get")]),
				unit("b", [m("T", "Get")]),
			]),
		"'T.Get' is declared in both 'a' and 'b'",
	);
});

test("two units of one package name in different directories collide by directory", () => {
	const keyed = (key, decls) => ({
		key,
		pkgName: "util",
		programs: [{ decls }],
	});
	checkLinkCollisions([
		keyed("/p1/util", [fn("Make")]),
		keyed("/p1/util", [fn("Make")]),
	]);
	assertThrows(
		() =>
			checkLinkCollisions([
				keyed("/p1/util", [fn("Make")]),
				keyed("/p2/util", [fn("Make")]),
			]),
		"'Make' is declared in both '/p1/util' and '/p2/util'",
	);
});

test("every package may declare init", () => {
	checkLinkCollisions([
		unit("a", [fn("init")]),
		unit("b", [fn("init"), fn("init")]),
	]);
});

// ── Package value names ──────────────────────────────────────

section("Link — package value names");

const parseGo = (src) => {
	const ast = new Parser(
		new Lexer(src, "p.go").tokenize(),
		"p.go",
		src,
	).parse();
	return ast;
};

const specNames = (ast) =>
	ast.decls
		.filter((d) => d.kind === "VarDecl" || d.kind === "ConstDecl")
		.flatMap((d) => d.decls.flatMap((s) => s.names));

// The identifier names in the program, in source order.
function identNames(ast) {
	const out = [];
	const visit = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(visit);
		if (n.kind === "Ident") out.push(n.name);
		forEachChild(n, visit);
	};
	visit(ast.decls);
	return out;
}

test("pkgSuffix gives each package directory one suffix", () => {
	const suffixes = new Map();
	assertEqual(pkgSuffix(suffixes, "/p1/util", "util"), "$$util");
	assertEqual(pkgSuffix(suffixes, "/p1/util", "util"), "$$util");
	assertEqual(pkgSuffix(suffixes, "/p2/util", "util"), "$$util__2");
	assertEqual(pkgSuffix(suffixes, "/p3/util", "util"), "$$util__3");
	assertEqual(pkgSuffix(suffixes, "/q/other", "other"), "$$other");
});

const COLLIDING = `package b

type S struct{ helper int }

const K = 3

var Make2 = 1

func helper() int { return K }
func init() {}
func (s S) Get() int { return helper() + s.helper }

func Use(helper int) int {
	k := K
	{
		K := 5
		_ = K
	}
	s := S{helper: 2}
	m := map[int]int{K: helper}
	_ = _unused
	return k + s.helper + m[3]
}

var _unused = Make2
`;

test("only names another package owns are renamed, and every reference follows", () => {
	const ast = parseGo(COLLIDING);
	const owners = new Map([
		["helper", "/a"],
		["K", "/a"],
		["S", "/a"],
	]);
	const renamed = mangleCollidingValues([ast], "/b", "$$b", owners);
	assertEqual(
		[...renamed].map(([k, v]) => `${k}>${v}`).join(" "),
		"K>K$$b helper>helper$$b",
	);
	assertEqual(owners.get("Make2"), "/b");
	assertEqual(specNames(ast).join(" "), "K$$b Make2 _unused");
	const names = ast.decls
		.filter((d) => d.kind === "FuncDecl")
		.map((d) => d.name);
	assertEqual(names.join(" "), "helper$$b init Use");
	const idents = identNames(ast);
	assert(idents.includes("helper$$b"), "the call is renamed");
	// In `Use` the parameter `helper`, the struct key `helper` and the inner
	// block's `K` keep their names; the outer `K` and the map key `K` follow.
	const use = ast.decls.find((d) => d.name === "Use");
	assertEqual(
		identNames({ decls: [use] }).join(" "),
		"k K$$b K _ K s S helper m K$$b helper _ _unused k s m",
	);
});

test("a dot import renames the exported names the importer does not declare", () => {
	const ast = parseGo(`package main

func Use(Make int) int { return Make + K + Own() }
func Own() int { return Make2() }
func Make2() int { return 1 }
func main() { _ = Make(); _ = X }
`);
	renameDotImportedValues(
		ast,
		new Map([
			["Make", "Make$$b"],
			["K", "K$$b"],
			["Own", "Own$$b"],
			["X", "X$$b"],
			["unexported", "unexported$$b"],
		]),
	);
	const idents = identNames(ast);
	assert(idents.includes("K$$b") && idents.includes("Make$$b"));
	assert(idents.includes("X$$b"), "a var is renamed");
	assert(!idents.includes("Own$$b"), "a name the importer declares stays");
	const use = ast.decls.find((d) => d.name === "Use");
	assertEqual(identNames({ decls: [use] }).join(" "), "Make K$$b Own");
});

// ── Go-source stdlib mangling ────────────────────────────────

section("Link — mangleStdlibAst");

const DEMO_SRC = `package demo

type Box struct{ v int }
type T struct{}

func helper() int { return 1 }
func Id[T any](x T) T { return x }
func Make() Box { var b Box; return b }
func Wrap() int { return New() }

var Count = helper()
`;

function parseDemo() {
	const ast = new Parser(
		new Lexer(DEMO_SRC, "demo.go").tokenize(),
		"demo.go",
		DEMO_SRC,
	).parse();
	// Stand-in for the probe check: every identifier naming a package-scope
	// declaration counts as a package reference.
	const refs = new Set();
	const visit = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(visit);
		if (n.kind === "Ident") refs.add(`${ast._filename}:${n._line}:${n._col}`);
		forEachChild(n, visit);
	};
	visit(ast.decls);
	return { ast, refs };
}

const names = (ast) =>
	ast.decls.map((d) =>
		d.kind === "VarDecl" ? d.decls[0].names.join(",") : d.name,
	);

test("top-level declarations get the package suffix", () => {
	const { ast, refs } = parseDemo();
	const values = new Set(["helper", "Id", "Make", "Wrap", "Count"]);
	const types = new Set(["Box", "T"]);
	mangleStdlibAst([ast], {
		suffix: "$$demo",
		values,
		types,
		refs,
	});
	assertEqual(
		names(ast).join(" "),
		"Box$$demo T$$demo helper$$demo Id$$demo Make$$demo Wrap$$demo Count$$demo",
	);
	const make = ast.decls.find((d) => d.name === "Make$$demo");
	assertEqual(make.returnType.name, "Box$$demo");
	const count = ast.decls.find((d) => d.kind === "VarDecl");
	assertEqual(count.decls[0].value[0].func.name, "helper$$demo");
});

test("a type parameter that shadows a package type is left alone", () => {
	const { ast, refs } = parseDemo();
	const values = new Set(["helper", "Id", "Make", "Wrap", "Count"]);
	const types = new Set(["Box", "T"]);
	mangleStdlibAst([ast], {
		suffix: "$$demo",
		values,
		types,
		refs,
	});
	const id = ast.decls.find((d) => d.name === "Id$$demo");
	assertEqual(id.typeParams[0].name, "T");
	assertEqual(id.params[0].type.name, "T");
	assertEqual(id.returnType.name, "T");
});

test("an unknown package-scope name is untouched", () => {
	const { ast, refs } = parseDemo();
	const values = new Set(["helper", "Id", "Make", "Wrap", "Count"]);
	const types = new Set(["Box", "T"]);
	mangleStdlibAst([ast], {
		suffix: "$$demo",
		values,
		types,
		refs,
	});
	const wrap = ast.decls.find((d) => d.name === "Wrap$$demo");
	assertEqual(wrap.body.stmts[0].values[0].func.name, "New");
});

// ── Single-pass stdlib mangling ──────────────────────────────

section("Link — mangleStdlibNames");

const parseStd = (src) =>
	new Parser(new Lexer(src, "demo.go").tokenize(), "demo.go", src).parse();

const stdNames = (ast) =>
	ast.decls.map((d) =>
		d.kind === "VarDecl" || d.kind === "ConstDecl"
			? d.decls.map((s) => s.names.join(",")).join(",")
			: d.name,
	);

test("mangleStdlibNames: top-level types and values get the package suffix", () => {
	const ast = parseStd(`package demo

type Box struct{ v int }

func helper() int { return 1 }
func Make() Box { return Box{} }

var Count = helper()
`);
	const { values, types } = mangleStdlibNames([ast], "$$demo");
	assertEqual([...types].join(" "), "Box");
	assertEqual([...values].join(" "), "helper Make Count");
	assertEqual(
		stdNames(ast).join(" "),
		"Box$$demo helper$$demo Make$$demo Count$$demo",
	);
	const make = ast.decls.find((d) => d.name === "Make$$demo");
	assertEqual(make.returnType.name, "Box$$demo", "a type reference follows");
	const count = ast.decls.find((d) => d.kind === "VarDecl");
	assertEqual(
		count.decls[0].value[0].func.name,
		"helper$$demo",
		"a value reference follows",
	);
});

test("mangleStdlibNames: a local shadowing a package value keeps its name", () => {
	const ast = parseStd(`package demo

var x = 1

func f() int {
	x := 2
	return x
}

func g() int {
	return x
}
`);
	mangleStdlibNames([ast], "$$demo");
	const f = ast.decls.find((d) => d.name === "f$$demo");
	assertEqual(
		f.body.stmts[0].lhs[0].name,
		"x",
		"the local declaration keeps its name",
	);
	assertEqual(
		f.body.stmts[1].values[0].name,
		"x",
		"the local reference keeps its name",
	);
	const g = ast.decls.find((d) => d.name === "g$$demo");
	assertEqual(
		g.body.stmts[0].values[0].name,
		"x$$demo",
		"a reference to the package value is renamed",
	);
	const v = ast.decls.find((d) => d.kind === "VarDecl");
	assertEqual(v.decls[0].names[0], "x$$demo");
});

test("mangleStdlibNames: struct keys stay, map keys naming a package const are renamed", () => {
	const ast = parseStd(`package demo

type T struct{ N int }

const N = 2

func Make() T { return T{N: 1} }
func M() map[int]int { return map[int]int{N: 1} }
`);
	mangleStdlibNames([ast], "$$pkg");
	const make = ast.decls.find((d) => d.name === "Make$$pkg");
	const lit = make.body.stmts[0].values[0];
	assertEqual(lit.typeExpr.name, "T$$pkg");
	assertEqual(lit.elems[0].key.name, "N", "a struct field key is not renamed");
	const m = ast.decls.find((d) => d.name === "M$$pkg");
	const mapLit = m.body.stmts[0].values[0];
	assertEqual(
		mapLit.elems[0].key.name,
		"N$$pkg",
		"a map key naming a package const is renamed",
	);
});

test("mangleStdlibNames: a type parameter shadowing a package type is left alone", () => {
	const ast = parseStd(`package demo

type T struct{}

func Id[T any](x T) T { return x }
`);
	mangleStdlibNames([ast], "$$demo");
	const id = ast.decls.find((d) => d.name === "Id$$demo");
	assertEqual(id.typeParams[0].name, "T");
	assertEqual(id.params[0].type.name, "T");
	assertEqual(id.returnType.name, "T");
	assert(
		ast.decls.some((d) => d.name === "T$$demo"),
		"the package type itself is renamed",
	);
});

test("mangleStdlibNames: methods and init keep their names", () => {
	const ast = parseStd(`package demo

type Box struct{ v int }

func (b Box) Get() int { return b.v }
func init() { helper() }
func helper() int { return 1 }
`);
	const { values } = mangleStdlibNames([ast], "$$demo");
	assert(!values.has("init"), "init is not a package value");
	assertEqual(stdNames(ast).join(" "), "Box$$demo Get init helper$$demo");
	const get = ast.decls.find((d) => d.kind === "MethodDecl");
	assertEqual(get.recvType.name, "Box$$demo", "the receiver type is renamed");
	const init = ast.decls.find((d) => d.name === "init");
	assertEqual(init.body.stmts[0].expr.func.name, "helper$$demo");
});

// ── Generated Go ─────────────────────────────────────────────

section("Link — checkGeneratedGo");

const stubChecker = () => ({
	errors: [],
	pkgName: "main",
	target: "js",
	checked: [],
	checkAll(asts) {
		this.checked.push(...asts);
	},
	recordBlocker() {},
	_setCurrentFile() {},
	bindReachedPackages() {},
	err(message) {
		this.errors.push({ message });
	},
});

const mainProgram = () => ({ _path: "/p/main.go", imports: [], decls: [] });

test("every generator's fragment lands in one gofront_gen.go", () => {
	const checker = stubChecker();
	const linked = [];
	const a = () => ({
		body: "func gfx_a() {}",
		imports: ["strings"],
		diagnostics: [],
		link: () => linked.push("a"),
	});
	const b = () => ({
		body: "func gfx_b() {}",
		imports: ["strings", "sort"],
		diagnostics: [],
	});
	const none = () => null;
	const [ast, ...more] = checkGeneratedGo(
		[mainProgram()],
		checker,
		[],
		{},
		{},
		[a, none, b],
	);
	assertEqual(more.length, 0);
	assertEqual(ast._filename, "gofront_gen.go");
	assertEqual(ast._path, "/p/gofront_gen.go");
	assert(ast._generated, "the program is flagged as generated");
	assertEqual(ast.decls.map((d) => d.name).join(","), "gfx_a,gfx_b");
	assertEqual(ast.imports.flatMap((i) => i.imports).length, 2);
	assertEqual(checker.checked.length, 1);
	assertEqual(linked.join(","), "a");
});

test("no fragment, no file", () => {
	const out = checkGeneratedGo([mainProgram()], stubChecker(), [], {}, {}, [
		() => null,
	]);
	assertEqual(out.length, 0);
});

test("a diagnostic is reported and nothing is generated", () => {
	const checker = stubChecker();
	const gen = () => ({
		body: "func gfx() {}",
		imports: [],
		diagnostics: [{ program: mainProgram(), node: {}, message: "no way" }],
	});
	const out = checkGeneratedGo([mainProgram()], checker, [], {}, {}, [gen]);
	assertEqual(out.length, 0);
	assertEqual(checker.errors[0].message, "no way");
	assertEqual(checker.checked.length, 0);
});

section("Link — lowerStdlibRefs");

test("a selector carrying _genEntry becomes a call of the generated function", () => {
	const call = {
		kind: "CallExpr",
		func: {
			kind: "SelectorExpr",
			expr: { kind: "Ident", name: "errors" },
			field: "As",
			_genEntry: "gfe_main_as_0",
		},
		args: [],
	};
	lowerStdlibRefs({ kind: "Program", decls: [call] });
	assertEqual(call.func.kind, "Ident");
	assertEqual(call.func.name, "gfe_main_as_0");
	assert(call.func.expr === undefined, "the package qualifier is dropped");
});

test("a stream method's receiver becomes the first argument", () => {
	const recv = { kind: "Ident", name: "enc" };
	const call = {
		kind: "CallExpr",
		func: {
			kind: "SelectorExpr",
			expr: recv,
			field: "Encode",
			_genEntry: "gfj_main_encode",
			_jsonStream: true,
		},
		args: [{ kind: "Ident", name: "v" }],
	};
	lowerStdlibRefs(call);
	assertEqual(call.func.name, "gfj_main_encode");
	assert(call.args[0] === recv, "receiver first");
	assertEqual(call.args.length, 2);
});

section(
	"Link — rewrites replace the parent slot instead of mutating the selector",
);

const TYPE = { kind: "basic", name: "int" };
const sel = (extra) => ({
	kind: "SelectorExpr",
	expr: { kind: "Ident", name: "pkg" },
	field: "F",
	_type: TYPE,
	_line: 3,
	_col: 7,
	...extra,
});

function assertReplacedIdent(original, replacement, name) {
	assertEqual(original.kind, "SelectorExpr", "the original stays a selector");
	assert(original.expr !== undefined, "the original keeps its operand");
	assertEqual(replacement.kind, "Ident");
	assertEqual(replacement.name, name);
	assert(!("expr" in replacement), "no expr key");
	assert(!("field" in replacement), "no field key");
	assert(replacement._type === TYPE, "_type survives");
	assertEqual(replacement._line, 3);
	assertEqual(replacement._col, 7);
}

test("lowerStdlibRefs swaps a _stdName selector for an Ident in its parent slot", () => {
	const original = sel({ _stdName: "cmp_Compare" });
	const call = { kind: "CallExpr", func: original, args: [] };
	lowerStdlibRefs(call);
	assertReplacedIdent(original, call.func, "cmp_Compare");
	assert(!("_stdName" in call.func), "consumed tag is dropped");
});

test("lowerStdlibRefs swaps a _genEntry selector in an array slot", () => {
	const original = sel({ _genEntry: "gfe_main_as_0" });
	const list = [original];
	lowerStdlibRefs(list);
	assertReplacedIdent(original, list[0], "gfe_main_as_0");
	assert(!("_genEntry" in list[0]), "consumed tag is dropped");
});

test("lowerStdlibRefs swaps a json stream method selector and moves its receiver", () => {
	const recv = { kind: "Ident", name: "dec" };
	const original = sel({
		expr: recv,
		_genEntry: "gfj_main_decode",
		_jsonStream: true,
	});
	const call = { kind: "CallExpr", func: original, args: [] };
	lowerStdlibRefs({ kind: "Program", decls: [call] });
	assertReplacedIdent(
		{ ...original, expr: recv },
		call.func,
		"gfj_main_decode",
	);
	assertEqual(original.kind, "SelectorExpr");
	assert(call.args[0] === recv, "receiver first");
	assert(!("_jsonStream" in call.func), "consumed tag is dropped");
});

test("lowerStdlibRefs renames an existing Ident in place", () => {
	const id = { kind: "Ident", name: "Compare", _stdName: "cmp_Compare" };
	const call = { kind: "CallExpr", func: id, args: [] };
	lowerStdlibRefs(call);
	assert(call.func === id, "same node");
	assertEqual(id.name, "cmp_Compare");
});

test("dequalifyBundledRefs swaps a bundled-package selector for an Ident in its parent slot", () => {
	const original = sel({
		expr: { kind: "Ident", name: "pkg" },
		field: "Helper",
	});
	const call = { kind: "CallExpr", func: original, args: [] };
	dequalifyBundledRefs({ kind: "Program", decls: [call] }, new Set(["pkg"]));
	assertReplacedIdent(original, call.func, "Helper");
});

section("Link — copyLinkPrograms");

// One program holding `decls`, the shape `copyLinkPrograms` and the reach
// operate on.
function programOf(decls) {
	return { kind: "Program", pkg: { name: "p" }, imports: [], decls };
}

test("only the reached stdlib declarations are copied into the link", () => {
	// A mangled stdlib package: the user file selects `Println` by its mangled
	// name, the way a linked user program references stdlib declarations.
	const std = programOf([
		{ kind: "FuncDecl", name: "Println", params: [], body: null },
		{ kind: "FuncDecl", name: "Unused", params: [], body: null },
		{ kind: "TypeDecl", name: "Dead", type: { kind: "StructType" } },
	]);
	mangleStdlibAst(
		[std],
		{
			suffix: "$$fmt",
			values: new Set(["Println", "Unused"]),
			types: new Set(["Dead"]),
			refs: new Map(),
		},
		{ lazy: false },
	);
	const user = programOf([
		{
			kind: "FuncDecl",
			name: "main",
			params: [],
			body: {
				kind: "BlockStmt",
				stmts: [
					{
						kind: "CallExpr",
						func: { kind: "Ident", name: "Println$$fmt" },
						args: [],
					},
				],
			},
		},
	]);
	const programs = [user, std];
	const reached = reachableStdlibDecls([user], [std]);
	const preDropped = new Set();
	const copies = copyLinkPrograms(programs, reached, true, preDropped);
	assertEqual(reached.size, 1, "Println is the only reached stdlib decl");
	const stdCopy = copies[1];
	assertEqual(
		stdCopy.decls.map((d) => d.name).join(","),
		"Println$$fmt",
		"unreached decls are filtered out before the copy",
	);
	assert(stdCopy.decls[0] !== std.decls[0], "the copy is a fresh AST");
	assert(stdCopy !== std, "the program itself is copied");
	assert(copies[0] !== user, "the user program is copied too");
	assert(preDropped.has("Dead$$fmt"), "the dropped TypeDecl name is recorded");
});

test("user programs are copied whole when they are not stdlib", () => {
	const user = programOf([{ kind: "FuncDecl", name: "main", params: [] }]);
	const copies = copyLinkPrograms([user], new Set(user.decls), false);
	assertEqual(copies[0].decls.length, 1);
	assert(copies[0] !== user, "the user program is copied too");
});

test("a checked lazy body keeps its checked copy in the link", () => {
	const user = programOf([
		{
			kind: "FuncDecl",
			name: "main",
			params: [],
			body: {
				kind: "BlockStmt",
				stmts: [
					{ kind: "CallExpr", func: { kind: "Ident", name: "f" }, args: [] },
				],
			},
		},
	]);
	const std = programOf([
		{ kind: "FuncDecl", name: "f", params: [] },
		{ kind: "FuncDecl", name: "g", params: [] },
	]);
	let ensured = 0;
	std.decls[0]._ensure = () => {
		ensured++;
		return null;
	};
	std.decls[0]._checked = () => ({
		...std.decls[0],
		kind: "FuncDecl",
		checked: true,
	});
	const reached = reachableStdlibDecls([user], [std]);
	assertEqual(ensured, 1, "the reach lazily checked the reached decl");
	const copies = copyLinkPrograms([user, std], reached, true);
	const fCopy = copies[1].decls.find((d) => d.name === "f");
	assertEqual(fCopy.checked, true, "checkedDecl hands out the checked copy");
	assertEqual(
		std.decls[0].checked,
		undefined,
		"the stored decl stays unchecked",
	);
});

section("Link — child iteration routes through src/lower/walk.js");

test("link/wasm.js and backend/wasm/prescan.js have no hand-rolled Object.keys child loops", () => {
	for (const rel of ["src/link/wasm.js", "src/backend/wasm/prescan.js"]) {
		const source = readFileSync(join(ROOT, rel), "utf8");
		assert(
			!/Object\.keys\((node|n)\)/.test(source),
			`${rel} still iterates children with an Object.keys loop`,
		);
	}
	const linkSource = readFileSync(join(ROOT, "src/link/wasm.js"), "utf8");
	assert(
		!linkSource.includes("visitSlots"),
		"visitSlots is gone; mapChildren from walk.js replaces it",
	);
});

test("lowerStdlibRefs rewrites a selector nested two slots deep through mapChildren", () => {
	const original = sel({ _stdName: "cmp_Option" });
	const bin = {
		kind: "BinaryExpr",
		op: "+",
		left: original,
		right: { kind: "Ident", name: "y" },
	};
	const call = {
		kind: "CallExpr",
		func: { kind: "Ident", name: "use" },
		args: [bin],
	};
	lowerStdlibRefs(call);
	assertReplacedIdent(original, call.args[0].left, "cmp_Option");
});

test("dequalifyBundledRefs rewrites a bundled selector nested in an array slot through mapChildren", () => {
	const original = sel({
		expr: { kind: "Ident", name: "pkg" },
		field: "Helper",
	});
	const list = { kind: "ArrayLit", elements: [original] };
	const call = {
		kind: "CallExpr",
		func: { kind: "Ident", name: "use" },
		args: [list],
	};
	dequalifyBundledRefs(call, new Set(["pkg"]));
	assertReplacedIdent(original, call.args[0].elements[0], "Helper");
});
