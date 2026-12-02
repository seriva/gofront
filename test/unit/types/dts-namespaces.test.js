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
	compileDts,
	parseDeclarationPackage,
	section,
	summarize,
	test,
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
