// GoFront test suite — bracket lists: type arguments, indexes and type parameters

import { exprToTypeNode } from "../../../src/parser/type-expr.js";
import {
	assertEqual,
	assertOutput,
	Lexer,
	Parser,
	section,
	summarize,
	test,
} from "../helpers.js";

function parse(source) {
	const tokens = new Lexer(source, "t.go").tokenize();
	return new Parser(tokens, "t.go", source).parse();
}

section("exprToTypeNode");

const ident = (name) => ({ kind: "Ident", name });

test("Ident and SelectorExpr become TypeName", () => {
	assertEqual(exprToTypeNode(ident("int")).name, "int");
	const sel = { kind: "SelectorExpr", expr: ident("pkg"), field: "T" };
	const t = exprToTypeNode(sel);
	assertEqual(t.kind, "TypeName");
	assertEqual(t.name, "pkg.T");
});

test("a dereference becomes PointerType", () => {
	const t = exprToTypeNode({
		kind: "UnaryExpr",
		op: "*",
		operand: ident("T"),
	});
	assertEqual(t.kind, "PointerType");
	assertEqual(t.base.name, "T");
});

test("IndexExpr and InstantiationExpr become GenericTypeName", () => {
	const box = { kind: "IndexExpr", expr: ident("Box"), index: ident("int") };
	const t = exprToTypeNode(box);
	assertEqual(t.kind, "GenericTypeName");
	assertEqual(t.name, "Box");
	assertEqual(t.typeArgs[0].name, "int");
	const nested = exprToTypeNode({
		kind: "IndexExpr",
		expr: ident("Id"),
		index: box,
	});
	assertEqual(nested.typeArgs[0].kind, "GenericTypeName");
	const inst = exprToTypeNode({
		kind: "InstantiationExpr",
		expr: ident("P"),
		typeArgs: [{ kind: "TypeName", name: "int" }],
	});
	assertEqual(inst.kind, "GenericTypeName");
	assertEqual(inst.typeArgs.length, 1);
});

test("TypeExpr yields its type; other expressions yield null", () => {
	const type = { kind: "SliceType", elem: { kind: "TypeName", name: "int" } };
	assertEqual(exprToTypeNode({ kind: "TypeExpr", type }), type);
	assertEqual(exprToTypeNode({ kind: "BasicLit", value: "1" }), null);
	assertEqual(
		exprToTypeNode({ kind: "UnaryExpr", op: "-", operand: ident("x") }),
		null,
	);
});

section("Generic function values and nested instantiations");

const PRELUDE = `package main
import "fmt"
type Box[T any] struct{ v T }
type myInt int
func Id[T any](x T) T { return x }
`;

test("nested instantiation as a type argument (F146)", async () => {
	await assertOutput(
		`package main
import "fmt"
type G[T any] struct{ v T }
func gen[T any](x int) int { return x }
func main() { fmt.Println(gen[G[[2]int]](3)) }
`,
		"3\n",
	);
});

test("generic type argument as a value (R-ex12)", async () => {
	await assertOutput(
		`${PRELUDE}
func main() {
	g := Id[Box[int]]
	fmt.Println(g(Box[int]{3}).v)
}
`,
		"3\n",
	);
});

test("controls: Id[myInt], Id[*int], Id[Box[int]](…)", async () => {
	await assertOutput(
		`${PRELUDE}
func main() {
	g := Id[myInt]
	fmt.Println(g(3))
	p := new(int)
	h := Id[*int]
	fmt.Println(h(p) == p)
	fmt.Println(Id[Box[int]](Box[int]{3}).v)
}
`,
		"3\ntrue\n3\n",
	);
});

summarize();
