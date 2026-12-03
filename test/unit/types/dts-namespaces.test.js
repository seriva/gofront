// GoFront test suite — `.d.ts` namespace scope
//
// A name inside `declare namespace N { … }` refers to a member of `N` first,
// the members of a namespace are types Go code can name and convert to, and
// a namespace member belongs to the package that declares it.

import { fileURLToPath } from "node:url";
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
