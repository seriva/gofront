// GoFront test suite — structural type identity (`identical`)
//
// Types come from small programs run through the checker, so they have the
// shapes the checker builds: package-level `var` names give the types to
// compare.

import { Lexer } from "../../../src/lexer/lexer.js";
import { renameLocalTypes } from "../../../src/link/type-names.js";
import { renameLocalTypes as renameLocalTypesDirect } from "../../../src/lower/local-types.js";
import { Parser } from "../../../src/parser/index.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import {
	ANY,
	DECLARED_ANY,
	identical,
	TAINTED_ANY,
	typeStr,
} from "../../../src/typechecker/types.js";
import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	compile,
	section,
	test,
} from "../helpers.js";

function check(source) {
	const tokens = new Lexer(source, "test.go").tokenize();
	const ast = new Parser(tokens, "test.go", source).parse();
	renameLocalTypes([ast]);
	const checker = new TypeChecker();
	checker.check(ast);
	if (checker.errors?.length > 0)
		throw new Error(checker.errors.map((e) => e.message ?? e).join("\n"));
	return { checker, ast };
}

// The declared types of package-level vars `a` and `b` in `decls`.
function pair(decls, ta, tb) {
	const { checker } = check(
		`package main\n${decls}\nvar a ${ta}\nvar b ${tb}\nfunc main() {}\n`,
	);
	return [checker.globals.get("a"), checker.globals.get("b")];
}

function differs(name, decls, ta, tb) {
	test(`identical: ${name} differ`, () => {
		const [a, b] = pair(decls, ta, tb);
		assert(!identical(a, b), `${ta} and ${tb} must not be identical`);
		assert(!identical(b, a), `${tb} and ${ta} must not be identical`);
	});
}

function same(name, decls, ta, tb) {
	test(`identical: ${name} match`, () => {
		const [a, b] = pair(decls, ta, tb);
		assert(identical(a, b), `${ta} and ${tb} must be identical`);
		assert(identical(b, a), `${tb} and ${ta} must be identical`);
	});
}

section("Type identity — differing types");

differs("struct field names", "", "struct{ X int }", "struct{ Y int }");
differs("struct field types", "", "struct{ X int }", "struct{ X string }");
differs(
	"struct tags",
	"",
	'struct{ X int `json:"a"` }',
	'struct{ X int `json:"b"` }',
);
differs(
	"struct tag against no tag",
	"",
	'struct{ X int `json:"a"` }',
	"struct{ X int }",
);
differs(
	"struct field order",
	"",
	"struct{ X int; Y int }",
	"struct{ Y int; X int }",
);
differs(
	"embedded field against a named field",
	"type E struct{}",
	"struct{ E }",
	"struct{ E E }",
);
differs("struct field counts", "", "struct{ X int }", "struct{ X, Y int }");
differs(
	"interface method sets",
	"",
	"interface{ Foo() int }",
	"interface{ Bar() int }",
);
differs(
	"interface method signatures",
	"",
	"interface{ Foo() int }",
	"interface{ Foo() string }",
);
differs("func params", "", "func(int)", "func(string)");
differs("func results", "", "func() int", "func() string");
differs("func result counts", "", "func() int", "func() (int, int)");
differs("func variadic flags", "", "func(...int)", "func([]int)");
differs("array lengths", "", "[2]int", "[3]int");
differs("slice and array", "", "[]int", "[2]int");
differs("map value types", "", "map[string]int", "map[string]string");
differs("pointer bases", "", "*int", "*string");
differs(
	"anonymous structs with different element types",
	"",
	"[]struct{ X int }",
	"[]struct{ Y string }",
);
differs(
	"two named struct types with the same fields",
	"type A struct{ X int }\ntype B struct{ X int }",
	"A",
	"B",
);
differs("named type and its underlying type", "type A int", "A", "int");
differs(
	"instances with different type arguments",
	"type Box[V any] struct{ v V }",
	"Box[int]",
	"Box[string]",
);
differs(
	"a named type and an anonymous struct",
	"type A struct{ X int }",
	"A",
	"struct{ X int }",
);

test("identical: a shadowing local type and the package type differ", () => {
	const { ast, checker } = check(
		`package main
type T struct{ A int }
var x T
func main() {
	_ = x
	type T struct{ B string }
	var y T
	_ = y
}
`,
	);
	const found = {};
	const walk = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(walk);
		if (n.kind === "Ident" && (n.name === "x" || n.name === "y")) {
			const t = checker.info.typeOf(n);
			if (t) found[n.name] = t;
		}
		for (const k in n) if (!k.startsWith("_")) walk(n[k]);
	};
	walk(ast);
	assert(found.x && found.y, "both types were resolved");
	assert(found.x !== found.y, "the two T are distinct objects");
	assert(!identical(found.x, found.y), "outer T and inner T__L1 differ");
	assert(identical(found.x, found.x), "T is identical to itself");
});

test("identical: the same type name in two packages differs", () => {
	const decl = "type P struct{ X int }\nvar a P\n";
	const one = check(`package main\n${decl}func main() {}\n`);
	const two = check(`package main\n${decl}func main() {}\n`);
	const p1 = one.checker.globals.get("a");
	const p2 = two.checker.globals.get("a");
	assert(!identical(p1, p2), "two packages' P differ");
});

test("identical: one declaration checked twice gives identical types", () => {
	const src =
		"package main\ntype P struct{ X int }\ntype G[V any] struct{ v V }\nvar a P\nvar g G[int]\nfunc main() {}\n";
	const ast = new Parser(
		new Lexer(src, "t.go").tokenize(),
		"t.go",
		src,
	).parse();
	const one = new TypeChecker();
	one.check(ast);
	const two = new TypeChecker();
	two.check(ast);
	const of = (c, n) => c.globals.get(n);
	assert(of(one, "a") !== of(two, "a"), "two checks build two objects");
	assert(identical(of(one, "a"), of(two, "a")), "P is one declaration");
	assert(identical(of(one, "g"), of(two, "g")), "G[int] is one instance");
});

section("Type identity — identical types");

same("recursive struct type with itself", "type L struct{ next *L }", "L", "L");
same("byte and uint8", "", "byte", "uint8");
same("rune and int32", "", "rune", "int32");
same("empty interface and any", "", "interface{}", "any");
same("equal anonymous structs", "", "struct{ X int }", "struct{ X int }");
same(
	"equal anonymous structs with tags",
	"",
	'struct{ X int `json:"a"` }',
	'struct{ X int `json:"a"` }',
);
same(
	"interfaces with the same methods in another order",
	"",
	"interface{ Foo() int; Bar() string }",
	"interface{ Bar() string; Foo() int }",
);
same(
	"funcs that differ only in parameter names",
	"",
	"func(x int)",
	"func(y int)",
);
same("equal arrays", "", "[3]int", "[3]int");
same("equal maps of slices", "", "map[string][]int", "map[string][]int");
same(
	"equal instances of a generic type",
	"type Box[V any] struct{ v V }",
	"Box[int]",
	"Box[int]",
);
same(
	"anonymous recursive-free nesting",
	"",
	"[]struct{ P *struct{ X int } }",
	"[]struct{ P *struct{ X int } }",
);

test("identical: any in all its spellings", () => {
	assert(identical(DECLARED_ANY, ANY));
	assert(identical(ANY, TAINTED_ANY));
	assert(identical(DECLARED_ANY, TAINTED_ANY));
	const [a, b] = pair("", "interface{}", "any");
	assert(identical(a, DECLARED_ANY) && identical(b, ANY));
});

test("identical: a type is identical to itself and untyped nothing is void", () => {
	const [a] = pair("type R struct{ r *R }", "R", "R");
	assert(identical(a, a));
	assert(identical(undefined, undefined));
	assert(!identical(a, undefined));
});

test("a chain of defined types type-checks in len, range, index, conversion and append", () => {
	check(`package main
type A B
type B C
type C []int
func main() {
	s := A{1, 2}
	_ = len(s)
	for range s {
	}
	_ = s[0]
	_ = []int(s)
	s = append(s, 3)
}
`);
});

// The interface boxing the checker records on each initializer of `var a any
// = …`, by variable name.
function ifaceBoxes(source) {
	const { ast } = check(source);
	const boxes = new Map();
	for (const d of ast.decls) {
		if (d.kind !== "VarDecl") continue;
		for (const spec of d.decls) {
			const v = spec.value?.[0];
			if (v?._ifaceBox) boxes.set(spec.names[0], v);
		}
	}
	return boxes;
}

test("R14.2 a generic type declared over a struct type boxes like the struct", () => {
	const boxes = ifaceBoxes(`package main
type S[T any] struct{ P *T }
type W[T any] S[T]
var s []S[int]
var w []W[int]
var a any = s
var b any = w
func main() {}
`);
	const a = boxes.get("a");
	const b = boxes.get("b");
	assert(a && b, `boxed initializers: ${[...boxes.keys()]}`);
	assertEqual(b._ifaceBox, a._ifaceBox);
	assertEqual(JSON.stringify(b._ifacePtrFields), JSON.stringify(["P"]));
	const t = check(`package main
type S[T any] struct{ P *T }
type W[T any] S[T]
var w W[int]
func main() {}
`).checker.globals.get("w");
	assertEqual(t.underlying?.kind, "struct");
});

section("Type text — unnamed struct and interface types print in full");

function printsAs(decls, type, want) {
	test(`typeStr: ${type}`, () => {
		const { checker } = check(
			`package main\n${decls}\nvar a ${type}\nfunc main() {}\n`,
		);
		assertEqual(typeStr(checker.globals.get("a")), want);
	});
}

printsAs("", "struct{ X int }", "struct{X int}");
printsAs("", "struct{ X, Y int; S string }", "struct{X int; Y int; S string}");
printsAs("type E struct{}", "struct{ E }", "struct{E}");
printsAs("type E struct{}", "struct{ *E }", "struct{*E}");
printsAs("", 'struct{ X int `json:"x"` }', 'struct{X int "json:\\"x\\""}');
printsAs("", "struct{}", "struct{}");
printsAs("", "struct{ P struct{ X int } }", "struct{P struct{X int}}");
printsAs("", "interface{}", "interface{}");
printsAs("", "interface{ M() }", "interface{M()}");
printsAs(
	"",
	"interface{ M(int, ...string) (bool, error); N() int }",
	"interface{M(int, ...string) (bool, error); N() int}",
);
printsAs("", "[]struct{ X int }", "[]struct{X int}");

test("typeStr: a self-referential unnamed struct stops at the repeat", () => {
	const type = { kind: "struct", fields: new Map(), methods: new Map() };
	type._structFields = [
		{ names: ["Next"], type: { kind: "pointer", base: type } },
	];
	assertEqual(typeStr(type), "struct{Next *struct{…}}");
});

test("typeStr: inline union constraints print their terms", () => {
	const { checker } = check(`package main
type Num interface{ ~int | ~float64 }
func F[T interface{ ~int | ~float64 }, U interface{ comparable; ~string }, V Num](a T, b U, c V) {}
func main() {}
`);
	const [t, u, v] = checker.globals.get("F").typeParams;
	const text = (tp) =>
		typeStr(checker.resolveTypeNode(tp.constraint, checker.globals));
	assertEqual(text(t), "interface{~int | ~float64}");
	assertEqual(text(u), "interface{comparable; ~string}");
	assertEqual(text(v), "Num");
});

test("renameLocalTypes (lower layer): same-named local types get distinct names", () => {
	const source = `package main
func f() { type Q struct{ X int }; _ = Q{} }
func g() { type Q struct{ Y string }; _ = Q{} }
func main() {}
`;
	const tokens = new Lexer(source, "test.go").tokenize();
	const ast = new Parser(tokens, "test.go", source).parse();
	assert(renameLocalTypesDirect([ast]), "expected a rename");
	const names = ast.decls
		.filter((d) => d.kind === "FuncDecl" && d.name !== "main")
		.map((d) => d.body.stmts.find((s) => s.kind === "TypeDecl").name);
	assert(
		names.every((n) => /^Q__L\d+$/.test(n)),
		`names ${names} must be Q__L<n>`,
	);
	assert(names[0] !== names[1], `names ${names} must differ`);
});

section("Interface literal elements and defined pointer identity");

test("an embedded interface{} literal is an embed (F50)", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
type E interface { interface{} }
func main() { var x any = 1; fmt.Println(x.(E)) }
`,
		"1\n",
	);
});

test("an embedded interface literal with methods supplies them (R-ms5)", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
type F interface { interface{ M() string } }
type X struct{}
func (X) M() string { return "m" }
func main() { var f F = X{}; fmt.Println(f.M()) }
`,
		"m\n",
	);
});

test("an interface literal with methods in a union is rejected (R-ms6)", () => {
	const { errors } = compile(`package main
type C interface { interface{ M() } | int }
func f[T C](x T) {}
func main() {}
`);
	assertErrorContains(errors, "contains methods");
});

test("a named interface with methods in a union is rejected", () => {
	const { errors } = compile(`package main
type C interface { error | int }
func f[T C](x T) {}
func main() {}
`);
	assertErrorContains(errors, "error in union (error contains methods)");
});

const GENERIC_I = "type I[T any] interface { M(T) }";

for (const [name, decls, want] of [
	["an instantiated", "func f[T I[int] | int](x T) {}", "I[int]"],
	["a type-parameter", "func f[T any, U I[T] | int](x U) {}", "I[T]"],
	["a later type-parameter", "func f[T I[U] | int, U any](x T) {}", "I[U]"],
	["a parenthesized", "func f[T (I[int]) | int](x T) {}", "I[int]"],
	["an interface-element", "type C interface { int | I[string] }", "I[string]"],
	["an aliased", "type A = I[int]\nfunc f[T A | int](x T) {}", "I[int]"],
	[
		"a generic-alias",
		"type A[T any] = I[T]\nfunc f[T A[int] | int](x T) {}",
		"I[int]",
	],
	[
		"a generic type's",
		"type S[T I[int] | int] struct{ x T }\nvar _ S[int]",
		"I[int]",
	],
]) {
	test(`${name} generic interface with methods in a union is rejected`, () => {
		const { errors } = compile(
			`package main\n${GENERIC_I}\n${decls}\nfunc main() {}\n`,
		);
		assertErrorContains(
			errors,
			`cannot use ${want} in union (${want} contains methods)`,
		);
	});
}

test("an unresolved generic union term reports only the unknown type", () => {
	const { errors } = compile(`package main
${GENERIC_I}
func f[T I[Undef] | int](x T) {}
func main() {}
`);
	assertErrorContains(errors, "Unknown type 'Undef'");
	assertEqual(errors.length, 1);
});

test("generic method-free and non-interface union terms keep working", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
${GENERIC_I}
type B[T any] struct{ x T }
type J[T any] interface { ~int | ~string }
type E[T any] interface{}
type X struct{}
func (X) M(int) {}
func f[T B[int] | int](x T) T { return x }
func g[T J[int] | float64](x T) T { return x }
func h[T E[int] | int](x T) T { return x }
func k[T I[int]](x T) { x.M(1) }
func main() { k(X{}); fmt.Println(f(1), g(2), g(2.5), h(3), f(B[int]{4}).x) }
`,
		"1 2 2.5 3 4\n",
	);
});

test("embedding by name, any and a plain union keep working", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
type Empty interface{}
type A interface { Empty }
type B interface { any }
type U interface { ~int | string }
func f[T U](x T) T { return x }
func main() {
	var a A = 1
	var b B = 2
	fmt.Println(a, b, f(3), f("s"))
}
`,
		"1 2 3 s\n",
	);
});

const PTR_DECLS = `package main
type P1 *int
type P2 P1
`;

test("distinct defined pointer types are not assignable (F52)", () => {
	const { errors } = compile(`${PTR_DECLS}
func main() { x := 1; var a P1 = &x; var b P2 = a; _ = b }
`);
	assertErrorContains(
		errors,
		"cannot use a (variable of pointer type P1) as P2 value",
	);
});

test("distinct defined pointer types are not assignable as arguments (R-ms7)", () => {
	const { errors } = compile(`${PTR_DECLS}
func g(p P2) {}
func main() { x := 1; var a P1 = &x; g(a) }
`);
	assertErrorContains(
		errors,
		"cannot use a (variable of pointer type P1) as P2 value in argument to g",
	);
});

test("a defined pointer type is assignable to its unnamed underlying pointer", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
type P1 *int
func main() { x := 1; var a P1 = &x; var b *int = a; fmt.Println(b == &x) }
`,
		"true\n",
	);
});
