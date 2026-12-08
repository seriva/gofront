// GoFront test suite — `.d.ts` namespace scope
//
// A name inside `declare namespace N { … }` refers to a member of `N` first,
// the members of a namespace are types Go code can name and convert to, and
// a namespace member belongs to the package that declares it.

import { fileURLToPath } from "node:url";
import { mergeDeclaration, parseDts } from "../../../src/dts-parser.js";
import { Lexer } from "../../../src/lexer/lexer.js";
import { Parser } from "../../../src/parser/index.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import {
	assertEqual,
	assertErrorContains,
	compileDir,
	compileDts,
	parseDeclarationPackage,
	section,
	summarize,
	test,
	toCompileResult,
	withTempDir,
} from "../helpers.js";

const compile = (body, dts, extra = "") =>
	compileDts(
		dts,
		`package main

import "js:./types.d.ts"
${extra}
${body}
`,
	);

section(".d.ts — names inside a namespace");

const NS_DTS = `
declare namespace N {
	interface NPlain { id: number; }
	type NList = NPlain[];
	interface Holder { p: NPlain; }
	interface Ext extends NPlain { more: string; }
	function mk(): NPlain;
	function mk2(): N.NPlain;
	function h(): Holder;
	function l(): NList;
	function ext(): Ext;
	const v: NPlain;
}
`;

test("an unqualified name in a namespace function result is its member", () => {
	const { errors } = compile(`func main() { _ = N.mk()[0] }`, NS_DTS);
	assertErrorContains(errors, "Cannot index type NPlain");
	assertEqual(errors.length, 1);
});

test("an unqualified name in a namespace property is its member", () => {
	const { errors } = compile(`func main() { _ = N.h().p[0] }`, NS_DTS);
	assertErrorContains(errors, "Cannot index type NPlain");
	assertEqual(errors.length, 1);
});

test("an unqualified name in a namespace type alias is its member", () => {
	const { errors } = compile(`func main() { _ = N.l()[0][0] }`, NS_DTS);
	assertErrorContains(errors, "Cannot index type NPlain");
	assertEqual(errors.length, 1);
});

test("an unqualified name in a namespace extends clause is its member", () => {
	const { errors } = compile(`func main() { _ = N.ext()[0] }`, NS_DTS);
	assertErrorContains(errors, "Cannot index type Ext");
	assertEqual(errors.length, 1);
});

test("a qualified and an unqualified reference agree (control)", () => {
	const { errors } = compile(`func main() { _ = N.mk2()[0] }`, NS_DTS);
	assertErrorContains(errors, "Cannot index type NPlain");
	assertEqual(errors.length, 1);
});

test("an unqualified name in a namespace constant is its member (control)", () => {
	const { errors } = compile(`func main() { _ = N.v[0] }`, NS_DTS);
	assertErrorContains(errors, "Cannot index type NPlain");
	assertEqual(errors.length, 1);
});

section(".d.ts — naming a namespace type from Go");

test("a namespace type is a struct field, variable, parameter and pointer", () => {
	const { errors } = compile(
		`type S struct{ A N.NPlain }
var l N.NList
func f(p N.NPlain) {}
func g() {
	var p *N.NPlain
	_ = p
	_ = l
	_ = S{}
}
func main() { g() }`,
		NS_DTS,
	);
	assertEqual(errors.length, 0);
});

test("a namespace type is not an expression", () => {
	const { errors } = compile(`func main() { _ = N.NPlain }`, NS_DTS);
	assertErrorContains(errors, "N.NPlain (type) is not an expression");
});

test("a value converts to a namespace type", () => {
	const { errors } = compile(
		`func main() {
	x := N.mk2()
	y := N.NPlain(x)
	_ = y
}`,
		NS_DTS,
	);
	assertEqual(errors.length, 0);
});

section(".d.ts — namespace member identity");

test("a namespace type is not a top-level type of the same name", () => {
	const dts = `interface Foo { top: number; }
declare namespace N { interface Foo { inner: string; } function mk(): Foo; }
declare function topFoo(): Foo;`;
	const { errors } = compile(
		`func main() {
	var ok N.Foo = N.mk()
	var bad N.Foo = topFoo()
	_, _ = ok, bad
}`,
		dts,
	);
	assertErrorContains(errors, "Foo");
	assertEqual(errors.length, 1);
});

const pkgOf = (name) =>
	parseDeclarationPackage(
		"declare namespace N { interface Foo { a: number; } function getA(): Foo; }\ndeclare function getTop(): N.Foo;\ndeclare function take(f: N.Foo): void;",
		name,
	);

function checkPackages(source, pkgs) {
	const checker = new TypeChecker();
	const text = `package main\n${source}`;
	const ast = new Parser(
		new Lexer(text, "main.go").tokenize(),
		"main.go",
		text,
	).parse();
	ast._source = text;
	for (const pkg of pkgs)
		checker.bindDeclarationPackage(pkg, pkg.name, "main.go");
	return checker.checkAll([ast]);
}

test("a namespace member of a package is not a local type of the same name", () => {
	const errors = checkPackages(
		`type Foo struct{ a float64 }
func takeLocal(f Foo) {}
func main() { takeLocal(pkga.getTop()) }`,
		[pkgOf("pkga")],
	);
	assertErrorContains(errors, "pkga.Foo");
});

test("namespace members of two packages are different types", () => {
	const errors = checkPackages(`func main() { pkgb.take(pkga.getTop()) }`, [
		pkgOf("pkga"),
		pkgOf("pkgb"),
	]);
	assertErrorContains(errors, "pkga.Foo");
});

section(".d.ts — nested namespaces");

const NESTED_DTS = `
declare namespace Outer {
	interface OT { x: number; }
	namespace Inner {
		interface Deep { id: number; }
		function mk(): Deep;
		function ot(): OT;
		function self(): Inner.Deep;
	}
	type Alias = Inner.Deep;
	function mkInner(): Inner.Deep;
	function mkAlias(): Alias;
}
`;

test("a nested namespace names its own type", () => {
	const { errors } = compile(
		`func main() { _ = Outer.Inner.mk()[0] }`,
		NESTED_DTS,
	);
	assertErrorContains(errors, "Cannot index type Deep");
	assertEqual(errors.length, 1);
});

test("a nested namespace names a type of the namespace around it", () => {
	const { errors } = compile(
		`func main() { _ = Outer.Inner.ot()[0] }`,
		NESTED_DTS,
	);
	assertErrorContains(errors, "Cannot index type OT");
	assertEqual(errors.length, 1);
});

test("a nested namespace names its own type through its own name", () => {
	const { errors } = compile(
		`func main() { _ = Outer.Inner.self()[0] }`,
		NESTED_DTS,
	);
	assertErrorContains(errors, "Cannot index type Deep");
	assertEqual(errors.length, 1);
});

test("a namespace names a type of a namespace it holds", () => {
	const { errors } = compile(
		`func main() { _ = Outer.mkInner()[0] }`,
		NESTED_DTS,
	);
	assertErrorContains(errors, "Cannot index type Deep");
	assertEqual(errors.length, 1);
});

test("a nested namespace type is reachable through an alias", () => {
	const { errors } = compile(
		`func main() {
	var d Outer.Alias = Outer.mkAlias()
	_ = d[0]
}`,
		NESTED_DTS,
	);
	assertErrorContains(errors, "Cannot index type Deep");
	assertEqual(errors.length, 1);
});

test("a nested namespace type is not an expression", () => {
	const { errors } = compile(
		`func main() { _ = Outer.Inner.Deep }`,
		NESTED_DTS,
	);
	assertErrorContains(errors, "Outer.Inner.Deep (type) is not an expression");
});

test("nested namespaces of the same name in two namespaces hold different types", () => {
	const dts = `
declare namespace N1 { namespace Inner { interface Deep { a: number; } function mk(): Deep; } }
declare namespace N2 { namespace Inner { interface Deep { a: number; } function take(d: Deep): void; } }
`;
	const { errors } = compile(
		`func main() { N2.Inner.take(N1.Inner.mk()) }`,
		dts,
	);
	assertErrorContains(errors, "Deep");
	assertEqual(errors.length, 1);
});

test("a nested namespace of a package names its own types", () => {
	const np = parseDeclarationPackage(NESTED_DTS, "np");
	const errors = checkPackages(
		`func main() {
	_ = np.Outer.Inner.mk()[0]
	_ = np.Outer.mkAlias()[0]
	_ = np.Outer.mkInner()[0]
}`,
		[np],
	);
	assertEqual(
		errors.filter((e) => e.message.includes("Cannot index type np.Deep"))
			.length,
		3,
	);
	assertEqual(errors.length, 3);
});

section(".d.ts — namespace types are seen only where they are imported");

test("a namespace type of one file is not a member of another file's package", () => {
	const errors = withTempDir(
		{
			"types.d.ts":
				"declare namespace N { interface Foo { a: number; } function mk(): Foo; }",
			"a.go": `package main

import "js:./types.d.ts"

var _ = N.mk()
`,
			"b.go": `package main

import N "./sub"

func main() { _ = N.Foo }
`,
			"sub/sub.go": "package sub\n\nvar Foo = 42\n",
		},
		(dir) => toCompileResult(() => compileDir(dir)).errors,
	);
	assertEqual(errors.length, 0);
});

test("a namespace type of a package is not an expression", () => {
	const errors = checkPackages(`func main() { _ = pkga.N.Foo }`, [
		pkgOf("pkga"),
	]);
	assertErrorContains(errors, "pkga.N.Foo (type) is not an expression");
});

test("a value converts to a namespace type of a package", () => {
	const errors = checkPackages(
		`func main() {
	x := pkga.N.getA()
	_ = pkga.N.Foo(x)
}`,
		[pkgOf("pkga")],
	);
	assertEqual(errors.length, 0);
});

section(".d.ts — an interface value named like a namespace");

const nsAndValue = (body) =>
	withTempDir(
		{
			"ns.d.ts":
				"declare namespace N { interface Foo { a: number; } interface Bar { b: number; } function mk(): Foo; }",
			"iface.d.ts": "interface N { Foo: number; }\ndeclare const x: N;",
			"main.go": `package main

import "js:./ns.d.ts"
import "js:./iface.d.ts"

func main() {
	_ = N.mk()
	${body}
}
`,
		},
		(dir) => toCompileResult(() => compileDir(dir)).errors,
	);

test("a property of a value is not a namespace type of the same name", () => {
	assertEqual(nsAndValue("_ = x.Foo + 1").length, 0);
});

test("a missing property of a value is not a namespace type of the same name", () => {
	const errors = nsAndValue("_ = x.Bar");
	assertErrorContains(errors, "No member 'Bar' in namespace N");
	assertEqual(errors.length, 1);
});

const valuePkg = () =>
	parseDeclarationPackage(
		"interface pkga { Foo: number; }\ndeclare const x: pkga;",
		"pkgb",
	);
const typesPkg = () =>
	parseDeclarationPackage(
		"interface Foo { a: number; }\ninterface Bar { b: number; }",
		"pkga",
	);

test("a property of a value is not a type of a package of the same name", () => {
	const errors = checkPackages(
		`func main() {
	var f pkga.Foo
	_ = f
	_ = pkgb.x.Foo + 1
}`,
		[typesPkg(), valuePkg()],
	);
	assertEqual(errors.length, 0);
});

test("a missing property of a value is not a type of a package of the same name", () => {
	const errors = checkPackages(`func main() { _ = pkgb.x.Bar }`, [
		typesPkg(),
		valuePkg(),
	]);
	assertErrorContains(errors, "No member 'Bar' in namespace pkga");
	assertEqual(errors.length, 1);
});

test("a type of a package is still not an expression (control)", () => {
	const errors = checkPackages(`func main() { _ = pkga.Foo }`, [
		typesPkg(),
		valuePkg(),
	]);
	assertErrorContains(errors, "pkga.Foo (type) is not an expression");
});

section(".d.ts — a name that is both a type and a value (controls)");

test("A1: a top-level interface and a const of one name, either order", () => {
	for (const dts of [
		"interface Foo { a: number; }\ndeclare const Foo: number;",
		"declare const Foo: number;\ninterface Foo { a: number; }",
	]) {
		const { errors } = compile(
			`func main() {
	var f Foo
	_ = f.a
	_ = Foo + 1
}`,
			dts,
		);
		assertEqual(errors.length, 0);
	}
});

test("A1c: a top-level interface and a function of one name", () => {
	const { errors } = compile(
		`func main() {
	var f Foo
	_ = f.a
	_ = Foo(1)
}`,
		"interface Foo { a: number; }\ndeclare function Foo(n: number): number;",
	);
	assertEqual(errors.length, 0);
});

test("B3c: a class then a namespace names the namespace member", () => {
	const { errors } = compile(
		`func main() { _ = N.mk() }`,
		"declare class N { x: number }\ndeclare namespace N { function mk(): number; }",
	);
	assertEqual(errors.length, 0);
});

test("B5c: a const object then a namespace names the namespace member", () => {
	const { errors } = compile(
		`func main() { _ = E.b + 1 }`,
		"declare const E: { a: number };\ndeclare namespace E { const b: number; }",
	);
	assertEqual(errors.length, 0);
});

test("B6c: an enum then a namespace names the namespace member", () => {
	const { errors } = compile(
		`func main() { _ = Color.parse("x") }`,
		"declare enum Color { Red, Green }\ndeclare namespace Color { function parse(s: string): number; }",
	);
	assertEqual(errors.length, 0);
});

section(".d.ts — a namespace body keeps a type and a value per name");

test("A3: a namespace interface and const share one name", () => {
	const { types } = parseDts(
		"declare namespace N { interface Foo { a: number; } const Foo: number; }",
	);
	const ns = types.get("N");
	assertEqual(ns.types.Foo._dtsType, true);
	assertEqual(ns.members.Foo.name, "float64");
	assertEqual(ns._kinds.get("Foo"), "type");
});

test("A3b: a namespace interface and function share one name", () => {
	const { types } = parseDts(
		"declare namespace N { interface Foo { a: number; } function Foo(n: number): number; }",
	);
	const ns = types.get("N");
	assertEqual(ns.types.Foo._dtsType, true);
	assertEqual(ns.members.Foo.kind, "func");
});

test("A3c: a namespace function names the interface its const shadows", () => {
	const { errors } = compile(
		`func main() { _ = N.mk().a[0] }`,
		"declare namespace N { interface Foo { a: number; } const Foo: number; function mk(): Foo; }",
	);
	assertErrorContains(errors, "Cannot index type float64");
});

test("B1: a type alias and a namespace of one name", () => {
	const { errors } = compile(
		`func main() { _ = mat4.create()[0] }`,
		"type mat4 = number[];\ndeclare namespace mat4 { function create(): mat4; }",
	);
	assertEqual(errors.length, 0);
});

test("B1: the alias still names its type, in either order", () => {
	for (const dts of [
		"type mat4 = number[];\ndeclare namespace mat4 { function create(): mat4; }",
		"declare namespace mat4 { function create(): mat4; }\ntype mat4 = number[];",
	]) {
		const { errors } = compile(
			`func main() {
	var m mat4 = mat4.create()
	_ = m[0]
}`,
			dts,
		);
		assertEqual(errors.length, 0);
	}
});

test("B2: an interface and a namespace of one name", () => {
	const { errors } = compile(
		`func main() { _ = Foo.mk().a + 1 }`,
		"interface Foo { a: number; }\ndeclare namespace Foo { function mk(): Foo; }",
	);
	assertEqual(errors.length, 0);
});

test("B3: a class and a namespace of one name, in both orders", () => {
	for (const dts of [
		"declare class N { x: number }\ndeclare namespace N { function mk(): N; }",
		"declare namespace N { function mk(): N; }\ndeclare class N { x: number }",
	]) {
		const { errors } = compile(
			`func main() {
	var m N
	_ = m.x + 1
	_ = N.mk().x + 1
}`,
			dts,
		);
		assertEqual(errors.length, 0);
	}
});

test("B4: a function and a namespace of one name", () => {
	const { errors } = compile(
		`func main() { _ = f() + f.v }`,
		"declare function f(): number;\ndeclare namespace f { const v: number; }",
	);
	assertEqual(errors.length, 0);
});

test("B5: a const object and a namespace of one name", () => {
	const { errors } = compile(
		`func main() { _ = E.a; _ = E.b + 1 }`,
		"declare const E: { a: number };\ndeclare namespace E { const b: number; }",
	);
	assertEqual(errors.length, 0);
});

test("B6: an enum and a namespace of one name", () => {
	const { errors } = compile(
		`func main() {
	_ = Color.Red
	_ = Color.parse("x")
}`,
		"declare enum Color { Red, Green }\ndeclare namespace Color { function parse(s: string): number; }",
	);
	assertEqual(errors.length, 0);
});

test("B7: a class and a namespace of one name inside a namespace", () => {
	const { errors } = compile(
		`func main() {
	var n O.N
	_ = n.x + 1
	_ = O.N.mk() + 1
}`,
		"declare namespace O { class N { x: number } namespace N { function mk(): number; } }",
	);
	assertEqual(errors.length, 0);
});

section(".d.ts — mergeDeclaration");

test("two namespaces of one name union their members without changing either", () => {
	const a = parseDts(
		"declare namespace N { function a(): number; }",
	).values.get("N");
	const b = parseDts(
		"declare namespace N { function b(): number; }",
	).values.get("N");
	const merged = mergeDeclaration({ type: a, value: a }, { type: b, value: b });
	assertEqual(Object.keys(merged.value.members).sort().join(), "a,b");
	assertEqual(Object.keys(a.members).join(), "a");
	assertEqual(Object.keys(b.members).join(), "b");
});

test("nested namespaces of one name merge recursively", () => {
	const { values } = parseDts(
		`declare namespace A { namespace B { function x(): number; } }
declare namespace A { namespace B { function y(): number; } }`,
	);
	assertEqual(
		Object.keys(values.get("A").members.B.members).sort().join(),
		"x,y",
	);
});

section(".d.ts — selectors are resolved by position");

test("A3: N.Foo is the type in a type position and the value in an expression", () => {
	const { errors } = compile(
		`func main() {
	var f N.Foo
	_ = f.a
	_ = N.Foo + 1
}`,
		"declare namespace N { interface Foo { a: number; } const Foo: number; }",
	);
	assertEqual(errors.length, 0);
});

test("A3b: N.Foo is called as the function and names the type", () => {
	const { errors } = compile(
		`func main() {
	var f N.Foo
	_ = f.a
	_ = N.Foo(1) + 1
}`,
		"declare namespace N { interface Foo { a: number; } function Foo(n: number): number; }",
	);
	assertEqual(errors.length, 0);
});

test("a namespace type with no value of its name is still not an expression", () => {
	const { errors } = compile(
		`func main() { _ = N.Foo + 1 }`,
		"declare namespace N { interface Foo { a: number; } const Bar: number; }",
	);
	assertErrorContains(errors, "N.Foo (type) is not an expression");
});

test("E1: a package interface and const of one name", () => {
	const pkg = parseDeclarationPackage(
		"interface Foo { a: number; }\ndeclare const Foo: number;",
		"pkga",
	);
	const errors = checkPackages(
		`func main() {
	var f pkga.Foo
	_ = f.a
	_ = pkga.Foo + 1
}`,
		[pkg],
	);
	assertEqual(errors.length, 0);
});

test("E2: a package interface and function of one name", () => {
	const pkg = parseDeclarationPackage(
		"interface Foo { a: number; }\ndeclare function Foo(n: number): number;",
		"pkga",
	);
	const errors = checkPackages(
		`func main() {
	var f pkga.Foo
	_ = f.a
	_ = pkga.Foo(1) + 1
}`,
		[pkg],
	);
	assertEqual(errors.length, 0);
});

test("E3: a package type alias and namespace of one name", () => {
	const pkg = parseDeclarationPackage(
		"type mat4 = number[];\ndeclare namespace mat4 { function create(): mat4; }",
		"pkga",
	);
	const errors = checkPackages(
		`func main() {
	var m pkga.mat4 = pkga.mat4.create()
	_ = m[0]
	_ = pkga.mat4.create()[0]
}`,
		[pkg],
	);
	assertEqual(errors.length, 0);
});

test("a package type with no value of its name is still not an expression", () => {
	const pkg = parseDeclarationPackage(
		"interface Foo { a: number; }\ndeclare const Bar: number;",
		"pkga",
	);
	const errors = checkPackages(`func main() { _ = pkga.Foo + 1 }`, [pkg]);
	assertErrorContains(errors, "pkga.Foo (type) is not an expression");
});

section(
	".d.ts — a namespace keeps its types when another declaration shares its name",
);

const MERGE_NS =
	"declare namespace N { interface T { a: number; } type Opts = number; function g(): T; }";

// Each declaration that may share a name with a namespace.
const MERGE_OTHERS = {
	interface: "interface N { z: number; }",
	alias: "type N = number[];",
	class: "declare class N { z: number }",
	enum: "declare enum N { A }",
	function: "declare function N(): number;",
	const: "declare const N: { z: number };",
};

// Each kind with the namespace, in both orders.
const mergeCases = (ns, others = MERGE_OTHERS) =>
	Object.entries(others).flatMap(([kind, other]) => [
		[`${kind} first`, `${other}\n${ns}`],
		[`namespace first, then ${kind}`, `${ns}\n${other}`],
	]);

// The cases of `cases` (`[label, input]`) `check` reports errors for, each as
// `label: errors`.
const failingCases = (cases, check) =>
	cases
		.map(([label, input]) => [label, check(input)])
		.filter(([, errors]) => errors.length > 0)
		.map(
			([label, errors]) =>
				`${label}: ${errors.map((e) => e.message ?? e).join("; ")}`,
		)
		.join("\n");

// Go code naming the types `T` and `Opts` of namespace `q`: in a declaration,
// or (a path Go cannot write as a type, `O.N.T`) in a conversion.
const nsTypesBody = (q) =>
	q.includes(".")
		? `func main() {
	t := ${q}.T(${q}.g())
	_ = t.a + 1
	o := ${q}.Opts(1)
	_ = o
}`
		: `func main() {
	var t ${q}.T
	_ = t.a + 1
	var o ${q}.Opts = 1
	_ = o
	_ = ${q}.g().a + 1
}`;

test("N.T names the namespace's type whatever else N declares, in either order", () => {
	const failing = failingCases(
		mergeCases(MERGE_NS),
		(dts) => compile(nsTypesBody("N"), dts).errors,
	);
	assertEqual(failing, "");
});

test("O.N.T names the nested namespace's type whatever else O.N declares", () => {
	const nested = Object.fromEntries(
		Object.entries(MERGE_OTHERS).map(([k, v]) => [
			k,
			v.replace(/^declare /, ""),
		]),
	);
	const failing = failingCases(
		mergeCases(MERGE_NS.replace(/^declare /, ""), nested),
		(body) =>
			compile(nsTypesBody("O.N"), `declare namespace O { ${body} }`).errors,
	);
	assertEqual(failing, "");
});

test("pkga.N.T names the namespace's type whatever else N declares", () => {
	const failing = failingCases(mergeCases(MERGE_NS), (dts) =>
		checkPackages(nsTypesBody("pkga.N"), [
			parseDeclarationPackage(dts, "pkga"),
		]),
	);
	assertEqual(failing, "");
});

test("a type of mat4 is named next to the alias mat4, in either order", () => {
	const ns =
		"declare namespace mat4 { type Opts = number; function create(o: Opts): mat4; }";
	for (const dts of [
		`type mat4 = number[];\n${ns}`,
		`${ns}\ntype mat4 = number[];`,
	]) {
		const { errors } = compile(
			`func main() {
	var o mat4.Opts = 1
	var m mat4 = mat4.create(o)
	_ = m[0]
}`,
			dts,
		);
		assertEqual(errors.length, 0);
	}
});

test("E.T names the namespace's type next to an enum E, in either order", () => {
	const ns = "declare namespace E { interface T { a: number; } }";
	for (const dts of [
		`declare enum E { A }\n${ns}`,
		`${ns}\ndeclare enum E { A }`,
	]) {
		const { errors } = compile(
			`func main() {
	var t E.T
	_ = t.a + 1
	_ = E.A
}`,
			dts,
		);
		assertEqual(errors.length, 0);
	}
});

test("a namespace type is still not an expression next to a merged name", () => {
	const { errors } = compile(
		`func main() { _ = N.T }`,
		`interface N { z: number; }\n${MERGE_NS}`,
	);
	assertErrorContains(errors, "N.T (type) is not an expression");
});

// The namespace `ns` and two overloads `f1`, `f2` of a function of its name,
// in each order, as `[label, input]`.
const overloadCases = (ns, f1, f2) => [
	["namespace, then both overloads", `${ns}\n${f1}\n${f2}`],
	["an overload, the namespace, an overload", `${f1}\n${ns}\n${f2}`],
	["both overloads, then the namespace", `${f1}\n${f2}\n${ns}`],
];

const OVERLOAD_1 = "declare function N(a: string): string;";
const OVERLOAD_2 = "declare function N(): number;";

test("N.T names the namespace's type next to two overloads of N, in any order", () => {
	const failing = failingCases(
		overloadCases(MERGE_NS, OVERLOAD_1, OVERLOAD_2),
		(dts) =>
			compile(
				`${nsTypesBody("N").slice(0, -2)}
	_ = N() + 1
}`,
				dts,
			).errors,
	);
	assertEqual(failing, "");
});

test("O.N.T names the nested namespace's type next to two overloads of O.N", () => {
	const strip = (s) => s.replace(/^declare /, "");
	const failing = failingCases(
		overloadCases(strip(MERGE_NS), strip(OVERLOAD_1), strip(OVERLOAD_2)),
		(body) =>
			compile(
				`${nsTypesBody("O.N").slice(0, -2)}
	_ = O.N() + 1
}`,
				`declare namespace O { ${body} }`,
			).errors,
	);
	assertEqual(failing, "");
});

test("pkga.N.T names the namespace's type next to two overloads of N", () => {
	const failing = failingCases(
		overloadCases(MERGE_NS, OVERLOAD_1, OVERLOAD_2),
		(dts) =>
			checkPackages(nsTypesBody("pkga.N"), [
				parseDeclarationPackage(dts, "pkga"),
			]),
	);
	assertEqual(failing, "");
});

test("N.T and N.U name the types of two namespaces next to a function N", () => {
	const ns2 = "declare namespace N { interface U { b: number; } }";
	const failing = failingCases(
		[
			["function first", `${OVERLOAD_2}\n${MERGE_NS}\n${ns2}`],
			["function between", `${MERGE_NS}\n${OVERLOAD_2}\n${ns2}`],
			["function last", `${MERGE_NS}\n${ns2}\n${OVERLOAD_2}`],
		],
		(dts) =>
			compile(
				`func main() {
	var t N.T
	var u N.U
	_ = t.a + u.b + N.g().a + N()
}`,
				dts,
			).errors,
	);
	assertEqual(failing, "");
});

section(".d.ts — declarations merge across the files one file imports");

const twoDts = (a, b, body) =>
	withTempDir(
		{
			"a.d.ts": a,
			"b.d.ts": b,
			"main.go": `package main

import "js:./a.d.ts"
import "js:./b.d.ts"

${body}
`,
		},
		(dir) => toCompileResult(() => compileDir(dir)).errors,
	);

test("C1: a namespace and a class of one name in two files, either order", () => {
	const ns =
		"declare namespace N { interface Foo { a: number; } function mk(): Foo; }";
	const cls = "declare class N { Foo: number }";
	for (const [a, b] of [
		[ns, cls],
		[cls, ns],
	]) {
		const errors = twoDts(
			a,
			b,
			`func main() {
	var m N
	_ = m.Foo + 1
	_ = N.mk().a + 1
}`,
		);
		assertEqual(errors.length, 0);
	}
});

test("C3: a namespace split across two files has the members of both", () => {
	const errors = twoDts(
		"declare namespace N { function a(): number; }",
		"declare namespace N { function b(): number; }",
		`func main() { _ = N.a() + N.b() }`,
	);
	assertEqual(errors.length, 0);
});

test("a namespace and an overload in one file keep N.T next to an overload in another", () => {
	for (const [a, b] of [
		[`${MERGE_NS}\n${OVERLOAD_1}`, OVERLOAD_2],
		[OVERLOAD_1, `${MERGE_NS}\n${OVERLOAD_2}`],
		[
			`${OVERLOAD_1}\n${MERGE_NS}`,
			`declare namespace N { interface U { b: number; } }\n${OVERLOAD_2}`,
		],
	]) {
		const errors = twoDts(
			a,
			b,
			`func main() {
	var t N.T
	_ = t.a + N.g().a + N()
}`,
		);
		assertEqual(errors.map((e) => e.message ?? e).join("; "), "");
	}
});

test("a nested namespace split across two files has the members of both", () => {
	const errors = twoDts(
		"declare namespace A { namespace B { interface T { x: number; } function a(): number; } }",
		"declare namespace A { namespace B { function b(): A.B.T; } }",
		`func main() {
	t := A.B.b()
	_ = A.B.a() + t.x
}`,
	);
	assertEqual(errors.length, 0);
});

test("C2: a namespace in one file and an interface of its name in another (control)", () => {
	const errors = twoDts(
		"declare namespace N { function mk(): number; }",
		"interface N { x: number; }",
		`func main() {
	var m N
	_ = m.x + N.mk()
}`,
	);
	assertEqual(errors.length, 0);
});

test("a name declared in one file stays as it is (control)", () => {
	const errors = twoDts(
		"declare namespace N { function a(): number; }",
		"declare function other(): number;",
		`func main() { _ = N.a() + other() }`,
	);
	assertEqual(errors.length, 0);
});

section(".d.ts — a pointer to an interface value");

const PTR_DTS = `interface N { Foo: number; bar(): string; }
declare const x: N;`;

test("a field of a pointer to a .d.ts interface value is selected", () => {
	const { errors } = compile(
		`func main() {
	y := &x
	_ = y.Foo + 1
}`,
		PTR_DTS,
	);
	assertEqual(errors.length, 0);
});

test("a method of a pointer to a .d.ts interface value is called", () => {
	const { errors } = compile(
		`func main() {
	y := &x
	_ = y.bar() + "s"
}`,
		PTR_DTS,
	);
	assertEqual(errors.length, 0);
});

test("a missing member of a pointer to a .d.ts interface value is an error", () => {
	const { errors } = compile(
		`func main() {
	y := &x
	_ = y.Nope
}`,
		PTR_DTS,
	);
	assertErrorContains(errors, "Nope");
});

test("a field of a pointer to a .d.ts value is the field of the value (control)", () => {
	const { errors } = compile(`func main() { _ = x.Foo + 1 }`, PTR_DTS);
	assertEqual(errors.length, 0);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
