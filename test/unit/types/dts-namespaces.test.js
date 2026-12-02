// GoFront test suite — `.d.ts` namespace scope
//
// A name inside `declare namespace N { … }` refers to a member of `N` first,
// the members of a namespace are types Go code can name and convert to, and
// a namespace member belongs to the package that declares it.

import { fileURLToPath } from "node:url";
import {
	assertEqual,
	assertErrorContains,
	compileDts,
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
