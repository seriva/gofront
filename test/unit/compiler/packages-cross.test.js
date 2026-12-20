import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renameDotImportedTypes } from "../../../src/link/type-names.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertErrorContains,
	compileDir,
	compileHybridProject,
	lazyHybridProjectSuite,
	runInDom,
	section,
	summarize,
	test,
	toCompileResult,
	withTempDir,
} from "../helpers.js";

// Compiles `files` in a temp dir and returns the error messages.
function packageErrors(files) {
	return withTempDir(files, (dir) => {
		const { errors } = toCompileResult(() => compileDir(dir));
		return errors;
	});
}

section("dot-imported collision-mangled types");

const dotPkgs = (target, files, mainBody) => ({
	...Object.fromEntries(
		Object.entries(files).map(([path, src]) => [
			path,
			`//gofront:target ${target}\n${src}`,
		]),
	),
	"main.go": `//gofront:target ${target}
package main
import (
	"fmt"
${Object.keys(files)
	.filter((f) => f.endsWith(".go"))
	.map((f) => `\t${f.startsWith("b/") ? "." : ""} "./${f.split("/")[0]}"`)
	.join("\n")}
)
${mainBody}
`,
});

for (const target of ["js", "both", "wasm"]) {
	test(`dot-imported type named after a JS built-in converts (${target})`, async () => {
		const { lines } = await compileHybridProject({
			"util/util.go": `//gofront:target ${target}\npackage util\ntype Map int\n`,
			"main.go": `//gofront:target ${target}
package main
import (
	"fmt"
	. "./util"
)
func main() { fmt.Println(int(Map(3))) }
`,
		});
		assertEqual(lines.join("\n"), "3");
	});

	test(`qualified type named after a JS built-in still converts (${target})`, async () => {
		const { lines } = await compileHybridProject({
			"util/util.go": `//gofront:target ${target}\npackage util\ntype Map int\n`,
			"main.go": `//gofront:target ${target}
package main
import (
	"fmt"
	"./util"
)
func main() { fmt.Println(int(util.Map(3))) }
`,
		});
		assertEqual(lines.join("\n"), "3");
	});

	test(`dot-imported type colliding with another package converts (${target})`, async () => {
		const { lines } = await compileHybridProject(
			dotPkgs(
				target,
				{
					"a/a.go": "package a\ntype Num int\nfunc One() Num { return 1 }\n",
					"b/b.go": "package b\ntype Num int\n",
				},
				"var _ = a.One\nfunc main() { fmt.Println(int(Num(2))) }",
			),
		);
		assertEqual(lines.join("\n"), "2");
	});

	test(`dot-imported type used only in a type position still works (${target})`, async () => {
		const { lines } = await compileHybridProject(
			dotPkgs(
				target,
				{
					"a/a.go": "package a\ntype Num int\nfunc One() Num { return 1 }\n",
					"b/b.go": "package b\ntype Num int\n",
				},
				"var _ = a.One\nfunc main() {\n\tvar x Num = 2\n\tfmt.Println(int(x))\n}",
			),
		);
		assertEqual(lines.join("\n"), "2");
	});
}

for (const target of ["js", "both", "wasm"]) {
	test(`dot-imported colliding struct literal and method survive pruning (${target})`, async () => {
		const { lines } = await compileHybridProject(
			dotPkgs(
				target,
				{
					"a/a.go":
						"package a\ntype Box struct{ V int }\nfunc One() Box { return Box{1} }\n",
					"b/b.go":
						"package b\ntype Box struct{ V int }\nfunc (b Box) Get() int { return b.V }\n",
				},
				"var _ = a.One\nfunc main() {\n\tvar x Box\n\tx.V = 5\n\tfmt.Println(Box{V: 2}.Get(), x.Get())\n}",
			),
		);
		assertEqual(lines.join("\n"), "2 5");
	});

	test(`dot-imported colliding struct as variable, literal and pointer (${target})`, async () => {
		const { lines } = await compileHybridProject(
			dotPkgs(
				target,
				{
					"a/a.go":
						"package a\ntype Box struct{ V int }\nfunc One() Box { return Box{1} }\n",
					"b/b.go":
						"package b\ntype Box struct{ V int }\nfunc (b *Box) Get() int { return b.V }\nfunc Make() Box { return Box{V: 9} }\n",
				},
				`var _ = a.One
type Emb struct{ Box }
func take(b *Box, bs []Box, m map[string]Box) int { return b.Get() + len(bs) + len(m) }
func main() {
	var x Box
	x.V = 5
	p := &Box{V: 7}
	n := new(Box)
	n.V = 3
	fmt.Println(x.V, p.Get(), Make().V, Emb{Box{V: 6}}.V)
	fmt.Println(take(n, []Box{{V: 1}, Box{V: 2}}, map[string]Box{"k": {V: 4}}))
}`,
			),
		);
		assertEqual(lines.join("\n"), "5 7 9 6\n6");
	});

	test(`dot-imported colliding generic struct (${target})`, async () => {
		const { lines } = await compileHybridProject(
			dotPkgs(
				target,
				{
					"a/a.go":
						"package a\ntype Box[T any] struct{ V T }\nfunc One() Box[int] { return Box[int]{V: 1} }\n",
					"b/b.go":
						"package b\ntype Box[T any] struct{ V T }\nfunc (b Box[T]) Get() T { return b.V }\n",
				},
				`var _ = a.One
func wrap[T any](v T) Box[T] { return Box[T]{V: v} }
func main() {
	var x Box[int]
	x.V = 5
	p := &Box[string]{V: "s"}
	fmt.Println(x.V, Box[int]{V: 2}.Get(), p.Get(), wrap(8).Get())
}`,
			),
		);
		assertEqual(lines.join("\n"), "5 2 s 8");
	});
}

const SHADOW_A =
	"package a\ntype Box struct{ V int }\nfunc One() Box { return Box{1} }\n";
const SHADOW_B =
	"package b\ntype Box struct{ V int }\nfunc (b Box) Get() int { return b.V }\n";

for (const target of ["js", "both", "wasm"]) {
	test(`function-local type shadows a dot-imported type only in its block (${target})`, async () => {
		const { lines } = await compileHybridProject(
			dotPkgs(
				target,
				{ "b/b.go": SHADOW_B },
				"func f() int { type Box int; return int(Box(3)) }\nfunc main() {\n\tvar x Box\n\tx.V = 5\n\tfmt.Println(f(), x.V)\n}",
			),
		);
		assertEqual(lines.join("\n"), "3 5");
	});

	// Each program declares the local type once, so it keeps its name until
	// the dot import is resolved.
	for (const [shape, decl, call] of [
		[
			"func literal",
			"var g = func() int { type Box struct{ W int }; return Box{W: 1}.W }",
			"g()",
		],
		[
			"method",
			"type T struct{}\nfunc (T) m() int { type Box struct{ W int }; p := &Box{W: 1}; return p.W }",
			"T{}.m()",
		],
		[
			"nested block",
			"func g() int {\n\ty := Box{V: 2}\n\t{\n\t\ttype Box struct{ W int }\n\t\tz := []Box{{W: 1}}\n\t\treturn z[0].W * y.Get() / 2\n\t}\n}",
			"g()",
		],
	])
		test(`function-local struct in a ${shape} shadowing a colliding dot-imported type (${target})`, async () => {
			const { lines } = await compileHybridProject(
				dotPkgs(
					target,
					{ "a/a.go": SHADOW_A, "b/b.go": SHADOW_B },
					`var _ = a.One\n${decl}\nfunc main() { fmt.Println(${call}, Box{V: 6}.Get()) }`,
				),
			);
			assertEqual(lines.join("\n"), "1 6");
		});

	test(`a later package's local type does not reuse a dot-import shadow's name (${target})`, async () => {
		const { lines } = await compileHybridProject(
			dotPkgs(
				target,
				{
					"b/b.go": SHADOW_B,
					"c/c.go":
						"package c\nfunc C() int { type Box struct{ Z int }; return Box{Z: 7}.Z }\n",
				},
				"func f() int { type Box struct{ W int }; return Box{W: 3}.W }\nfunc main() { fmt.Println(f(), c.C(), Box{V: 1}.Get()) }",
			),
		);
		assertEqual(lines.join("\n"), "3 7 1");
	});

	// The shadow's new name is emitted at the top level, where another file
	// of the package may already declare it as a value.
	for (const sibling of [
		"var Box__L1 = 99",
		"const Box__L1 = 99",
		"func Box__L1() int { return 99 }",
	])
		test(`a dot-import shadow's name avoids a sibling file's \`${sibling.split(" ")[0]}\` (${target})`, async () => {
			const use = sibling.startsWith("func") ? "Box__L1()" : "Box__L1";
			const { lines } = await compileHybridProject({
				...dotPkgs(
					target,
					{ "a/a.go": SHADOW_A, "b/b.go": SHADOW_B },
					"var _ = a.One\nfunc f() int { type Box struct{ W int }; return Box{W: 3}.W }\nfunc main() { fmt.Println(f(), Box{V: 5}.Get(), GetL1()) }",
				),
				"f2.go": `//gofront:target ${target}\npackage main\n${sibling}\nfunc GetL1() int { return ${use} }\n`,
			});
			assertEqual(lines.join("\n"), "3 5 99");
		});
}

test("diagnostics spell a renamed type the way the source does", () => {
	const errors = packageErrors({
		"b/b.go": "package b\ntype Num int\n",
		"main.go": `package main
import . "./b"
func f() { type Num string; var n int = Num("x"); _ = n }
func main() { var s string = Num(3); _ = s }
`,
	});
	assertErrorContains(errors, 'cannot use Num("x") (constant "x" of type Num)');
	assertErrorContains(errors, "cannot use Num(3) (constant 3 of type b.Num)");
});

section("collision-mangled types in .templ expressions");

// Builds the project, mounts `View()` into #app and returns its text.
function templText(files) {
	const { js } = withTempDir(files, (dir) => compileDir(dir));
	const { lines } = runInDom(js, '<div id="app"></div>');
	return lines.join("\n");
}

const TEMPL_A =
	"package a\ntype Box[T any] struct{ V T }\nfunc One() Box[int] { return Box[int]{V: 1} }\n";
const TEMPL_B =
	"package b\ntype Box[T any] struct{ V T }\nfunc (b Box[T]) Get() T { return b.V }\n";

const templMain = (mount = "View()", imports = "") => `package main
import (
	"./a"
${imports})
var _ = a.One
func main() {
	gom.Mount("#app", ${mount})
	println(document.querySelector("#app").textContent)
}
`;

test("a dot-imported colliding generic type in every .templ expression position", () => {
	const text = templText({
		"a/a.go": TEMPL_A,
		"b/b.go": TEMPL_B,
		"main.go": templMain(),
		"view.templ": `package main
import (
	"strconv"
	. "./b"
)
func mk(n int) Box[int] { return Box[int]{V: n} }
templ View() {
	for _, it := range []Box[int]{mk(2)} {
		<i>{ strconv.Itoa(it.Get()) }</i>
	}
	if new(Box[int]).Get() == 0 {
		<b>3</b>
	} else if new(Box[int]).Get() == 9 {
		<b>9</b>
	}
	switch mk(4).Get() {
	case new(Box[int]).Get(), Box[int](mk(4)).Get():
		<s>4</s>
	}
	<p title={ strconv.Itoa(Box[int](mk(5)).V) }>{ strconv.Itoa(func() int { var x Box[int]; x.V = 6; return x.Get() }()) }</p>
	<div>
		@Item(*new(Box[int]))
	</div>
}
templ Item(b Box[int]) {
	<em>{ strconv.Itoa(b.Get() + 7) }</em>
}`,
	});
	assertEqual(text, "23467");
});

test("a .templ function-local type shadows a dot-imported colliding type", () => {
	const text = templText({
		"a/a.go": TEMPL_A,
		"b/b.go": TEMPL_B,
		"main.go": templMain(),
		"view.templ": `package main
import (
	"strconv"
	. "./b"
)
templ View() {
	<span>{ strconv.Itoa(func() int { type Box struct{ W int }; return Box{W: 8}.W }()) }</span>
	<span>{ strconv.Itoa(func() int { var x Box[int]; x.V = 9; return x.Get() }()) }</span>
}`,
	});
	assertEqual(text, "89");
});

test("a package's own .templ file uses its collision-mangled type", () => {
	const text = templText({
		"a/a.go": TEMPL_A,
		"b/b.go": TEMPL_B,
		"b/view.templ": `package b
import "strconv"
templ View() {
	<span>{ strconv.Itoa(func() int { var x Box[int]; x.V = 42; return x.Get() }()) }</span>
}`,
		"main.go": templMain("b.View()", '\t"./b"\n'),
	});
	assertEqual(text, "42");
});

test("a .templ function-local type does not replace a package-level type", () => {
	const text = templText({
		"main.go": `package main
type T struct{ A int }
func main() {
	gom.Mount("#app", View())
	println(T{A: 1}.A, document.querySelector("#app").textContent)
}
`,
		"view.templ": `package main
import "strconv"
templ View() {
	<span>{ strconv.Itoa(func() int { type T struct{ W int }; return T{W: 4}.W }()) }</span>
}`,
	});
	assertEqual(text, "1 4");
});

test("a type the file declares itself is not renamed by a dot import", () => {
	const program = {
		decls: [
			{ kind: "TypeDecl", name: "Box", type: { kind: "StructType" } },
			{
				kind: "VarDecl",
				decls: [{ names: ["x"], type: { kind: "TypeName", name: "Box" } }],
			},
			{
				kind: "VarDecl",
				decls: [{ names: ["y"], type: { kind: "TypeName", name: "Num" } }],
			},
		],
	};
	renameDotImportedTypes(
		program,
		new Map([
			["Box", "Box$$b"],
			["Num", "Num$$b"],
		]),
	);
	assertEqual(program.decls[0].name, "Box");
	assertEqual(program.decls[1].decls[0].type.name, "Box");
	assertEqual(program.decls[2].decls[0].type.name, "Num$$b");
});

test("a function-local type shadowing a dot import takes a name no other type uses", () => {
	const local = {
		kind: "TypeDecl",
		name: "Box",
		type: { kind: "TypeName", name: "int" },
	};
	const localUse = { kind: "TypeName", name: "Box" };
	const program = {
		decls: [
			{
				kind: "FuncDecl",
				name: "f",
				params: [],
				body: [
					local,
					{ kind: "VarDecl", decls: [{ names: ["y"], type: localUse }] },
				],
			},
			{
				kind: "VarDecl",
				decls: [{ names: ["x"], type: { kind: "TypeName", name: "Box" } }],
			},
		],
	};
	const owners = new Map([
		["Box", "/main"],
		["Box__L1", "/c"],
	]);
	renameDotImportedTypes(
		program,
		new Map([["Box", "Box$$b"]]),
		owners,
		"/main",
	);
	assertEqual(local.name, "Box__L2");
	assertEqual(localUse.name, "Box__L2");
	assertEqual(program.decls[1].decls[0].type.name, "Box$$b");
	assertEqual(owners.get("Box__L2"), "/main");
});

test("a renamed type is exported under its declared name in every export table", () => {
	withTempDir(
		{
			"util/util.go":
				"package util\ntype Map int\nfunc One() Map { return 1 }\n",
		},
		(dir) => {
			const res = compileDir(join(dir, "util"));
			for (const table of [
				res.exportedTypes,
				res.exportedSymbols,
				res.exportedKinds,
			])
				assert(table.has("Map"), "export table is missing 'Map'");
			assertEqual(res.exportedKinds.get("Map"), "type");
			assertEqual(res.exportedSymbols.get("Map"), res.exportedTypes.get("Map"));
		},
	);
});

section("generated Go: types of other local packages");

// Every file of the project carries the target directive of `target`.
const onTarget = (target, files) =>
	Object.fromEntries(
		Object.entries(files).map(([path, src]) => [
			path,
			target === "js" ? src : `//gofront:target ${target}\n${src}`,
		]),
	);

const SUB_MYINT = "package sub\ntype MyInt int\n";
const JSON_IMPORTS = '"fmt"\n"encoding/json"';

for (const target of ["js", "both", "wasm"]) {
	const run = async (files) =>
		(await compileHybridProject(onTarget(target, files))).lines.join("\n");

	const decode = (imports, decls, body) => `package main
import (
${JSON_IMPORTS}
${imports}
)
${decls}
func main() {
${body}
}
`;

	test(`json.Unmarshal into a struct holding an imported type (${target})`, async () => {
		const out = await run({
			"sub/sub.go": SUB_MYINT,
			"main.go": decode(
				'"./sub"',
				"type Wrap struct{ B sub.MyInt }",
				'var w Wrap\n\terr := json.Unmarshal([]byte(`{"B":3}`), &w)\n\tfmt.Println(w.B, err)',
			),
		});
		assertEqual(out, "3 <nil>");
	});

	test(`json.Unmarshal into an imported struct whose field has its package's type (${target})`, async () => {
		const out = await run({
			"sub/sub.go": "package sub\ntype MyInt int\ntype W struct{ N MyInt }\n",
			"main.go": decode(
				'"./sub"',
				"",
				'var w sub.W\n\terr := json.Unmarshal([]byte(`{"N":4}`), &w)\n\tfmt.Println(w.N, err)',
			),
		});
		assertEqual(out, "4 <nil>");
	});

	test(`json.Unmarshal into an imported type reached through an alias (${target})`, async () => {
		const out = await run({
			"sub/sub.go": SUB_MYINT,
			"main.go": decode(
				's "./sub"',
				"type Wrap struct{ B s.MyInt; P *s.MyInt }",
				'var w Wrap\n\terr := json.Unmarshal([]byte(`{"B":3,"P":9}`), &w)\n\tfmt.Println(w.B, *w.P, err)',
			),
		});
		assertEqual(out, "3 9 <nil>");
	});

	test(`json.Unmarshal into types two files import under different aliases (${target})`, async () => {
		const out = await run({
			"sub/sub.go": SUB_MYINT,
			"a.go": 'package main\nimport s1 "./sub"\ntype A struct{ B s1.MyInt }\n',
			"main.go": decode(
				's2 "./sub"',
				"type Wrap struct{ B s2.MyInt }",
				'var w Wrap\n\tvar a A\n\terr := json.Unmarshal([]byte(`{"B":3}`), &w)\n\tjson.Unmarshal([]byte(`{"B":5}`), &a)\n\tfmt.Println(w.B, a.B, err)',
			),
		});
		assertEqual(out, "3 5 <nil>");
	});

	test(`json.Unmarshal into a dot-imported type (${target})`, async () => {
		const out = await run({
			"sub/sub.go": SUB_MYINT,
			"main.go": decode(
				'. "./sub"',
				"type Wrap struct{ B MyInt }",
				'var w Wrap\n\terr := json.Unmarshal([]byte(`{"B":3}`), &w)\n\tfmt.Println(w.B, err)',
			),
		});
		assertEqual(out, "3 <nil>");
	});

	test(`json.Unmarshal into a type another package declares from a third (${target})`, async () => {
		const out = await run({
			"leaf/leaf.go": "package leaf\ntype Num int\n",
			"mid/mid.go":
				'package mid\nimport "../leaf"\ntype M struct{ N leaf.Num }\n',
			"main.go": decode(
				'"./mid"',
				"",
				'var m mid.M\n\terr := json.Unmarshal([]byte(`{"N":4}`), &m)\n\tfmt.Printf("%v %T %v\\n", m.N, m.N, err)',
			),
		});
		assertEqual(out, "4 leaf.Num <nil>");
	});

	test(`json.Unmarshal when a sibling file's local variable shares the import's name (${target})`, async () => {
		const out = await run({
			"sub/sub.go": SUB_MYINT,
			"a.go": 'package main\nimport s "./sub"\ntype A struct{ B s.MyInt }\n',
			"b.go": "package main\nfunc S() int { s := 99; return s }\n",
			"main.go": decode(
				"",
				"",
				'var a A\n\terr := json.Unmarshal([]byte(`{"B":5}`), &a)\n\tfmt.Println(a.B, S(), err)',
			),
		});
		assertEqual(out, "5 99 <nil>");
	});

	test(`json and fmt keep types of colliding packages apart (${target})`, async () => {
		const a =
			"package a\ntype Box struct{ V int }\ntype Num int\ntype G[T any] struct{ X T }\nfunc MkA() Box { return Box{1} }\n";
		const b =
			"package b\ntype Box struct{ V int }\ntype Num int\ntype G[T any] struct{ X T }\nfunc MkB() Box { return Box{2} }\n";
		const body = `var w W
	err := json.Unmarshal([]byte(\`{"A":{"V":3},"B":{"V":4},"N":5,"M":6,"G":{"X":7},"H":{"X":8}}\`), &w)
	out, _ := json.Marshal(w)
	fmt.Println(w, err, string(out))
	fmt.Printf("%T %T %T %T %T %T\\n", w.A, w.B, w.N, w.M, w.G, w.H)
	fmt.Printf("%+v\\n", w)`;
		const want = `{{3} {4} 5 6 {7} {8}} <nil> {"A":{"V":3},"B":{"V":4},"N":5,"M":6,"G":{"X":7},"H":{"X":8}}
a.Box b.Box a.Num b.Num a.G[int] b.G[int]
{A:{V:3} B:{V:4} N:5 M:6 G:{X:7} H:{X:8}}`;
		assertEqual(
			await run({
				"a/a.go": a,
				"b/b.go": b,
				"main.go": decode(
					'"./a"\n"./b"',
					"type W struct{ A a.Box; B b.Box; N a.Num; M b.Num; G a.G[int]; H b.G[int] }",
					body,
				),
			}),
			want,
		);
		assertEqual(
			await run({
				"a/a.go": a,
				"b/b.go": b,
				"main.go": decode(
					'"./a"\n. "./b"',
					"type W struct{ A a.Box; B Box; N a.Num; M Num; G a.G[int]; H G[int] }\nvar _ = MkB",
					body,
				),
			}),
			want,
		);
	});

	test(`%T names the package clause of a local package (${target})`, async () => {
		const out = await run({
			"mathx/vec.go": "package vec\ntype V struct{ X, Y int }\n",
			"main.go": `package main
import (
	"fmt"
	"./mathx"
)
func main() { fmt.Printf("%T %v\\n", vec.V{1, 2}, vec.V{1, 2}) }
`,
		});
		assertEqual(out, "vec.V {1 2}");
	});

	test(`json.Marshal of a type with an imported type argument (${target})`, async () => {
		const out = await run({
			"sub/sub.go": SUB_MYINT,
			"main.go": decode(
				'"./sub"',
				"type Box[T any] struct{ V T }",
				'b, _ := json.Marshal(Box[sub.MyInt]{4})\n\tfmt.Printf("%s %T\\n", b, Box[sub.MyInt]{4})',
			),
		});
		assertEqual(out, '{"V":4} main.Box[sub.MyInt]');
	});

	test(`fmt and json name an imported generic type its package also aliases an instance of (${target})`, async () => {
		const util =
			"package util\ntype Pair[T any] struct{ A, B T }\ntype IntPair = Pair[int]\n";
		assertEqual(
			await run({
				"util/util.go": util,
				"main.go": `package main
import (
	"fmt"
	"./util"
)
func main() { fmt.Printf("%T %v\\n", util.Pair[int]{1, 2}, util.Pair[int]{1, 2}) }
`,
			}),
			"util.Pair[int] {1 2}",
		);
		assertEqual(
			await run({
				"util/util.go": util,
				"main.go": decode(
					'"./util"',
					"",
					'var p util.IntPair\n\tvar q util.Pair[string]\n\terr := json.Unmarshal([]byte(`{"A":1,"B":2}`), &p)\n\tjson.Unmarshal([]byte(`{"A":"x"}`), &q)\n\tfmt.Printf("%T %v %T %q %v\\n", p, p, q, q.A, err)',
				),
			}),
			'util.Pair[int] {1 2} util.Pair[string] "x" <nil>',
		);
	});

	test(`json and fmt name a renamed type another package imports under an alias (${target})`, async () => {
		const out = await run({
			"leaf/leaf.go":
				"package leaf\ntype Num int\ntype G[T any] struct{ X T }\n",
			"mid/mid.go":
				'package mid\nimport l "../leaf"\ntype M struct{ N l.Num; H l.G[int] }\n',
			"main.go": decode(
				'"./mid"',
				"type Num int\ntype G[T any] struct{ X T }",
				'var m mid.M\n\terr := json.Unmarshal([]byte(`{"N":4,"H":{"X":5}}`), &m)\n\tfmt.Printf("%v %T %v %T %v %v %v\\n", m.N, m.N, m.H, m.H, err, Num(1), G[int]{2})',
			),
		});
		assertEqual(out, "4 leaf.Num {5} leaf.G[int] <nil> 1 {2}");
	});

	test(`errors.As into a renamed type another package imports under an alias (${target})`, async () => {
		const out = await run({
			"leaf/leaf.go":
				'package leaf\ntype MyErr struct{ C int }\nfunc (e *MyErr) Error() string { return "e" }\n',
			"mid/mid.go":
				'package mid\nimport l "../leaf"\nfunc F() error { return &l.MyErr{7} }\nfunc G() *l.MyErr { return nil }\n',
			"main.go": `package main
import (
	"errors"
	"fmt"
	"./mid"
)
type MyErr struct{}
func (MyErr) Error() string { return "m" }
func main() {
	e := mid.G()
	fmt.Println(errors.As(mid.F(), &e), e.C, MyErr{})
}
`,
		});
		assertEqual(out, "true 7 m");
	});

	test(`json and fmt name a renamed type of a package with a non-ASCII name (${target})`, async () => {
		const out = await run({
			"sub/sub.go":
				"package café\ntype MyInt int\ntype G[T any] struct{ X T }\n",
			"main.go": decode(
				'"./sub"',
				"type MyInt int\ntype G[T any] struct{ X T }\ntype W struct{ B café.MyInt; H café.G[int] }",
				'var w W\n\terr := json.Unmarshal([]byte(`{"B":3,"H":{"X":4}}`), &w)\n\tfmt.Printf("%v %T %v %T %v %v %v\\n", w.B, w.B, w.H, w.H, err, MyInt(1), G[int]{2})',
			),
		});
		assertEqual(out, "3 café.MyInt {4} café.G[int] <nil> 1 {2}");
	});
}

section("init() in several packages");

for (const target of ["js", "both", "wasm"]) {
	test(`util and main both declare init, and util declares two (${target})`, async () => {
		const { lines } = await compileHybridProject(
			{
				"util/util.go": `package util


var V = 3

func init() { println("util init", V) }
func init() { println("util init 2") }
`,
				"main.go": `package main

import (
	"fmt"
	"./util"
)

func init() { fmt.Println("main init", util.V) }

func main() { fmt.Println("main") }
`,
			},
			{ target },
		);
		assertEqual(lines.join("|"), "util init 3|util init 2|main init 3|main");
	});
}

section("dot-imported type identity against another package's same-named type");

for (const target of ["js", "both", "wasm"]) {
	const identityFiles = {
		"a/a.go":
			"package a\ntype Box struct{ V int }\nfunc One() Box { return Box{V: 1} }\n",
		"b/b.go":
			"package b\ntype Box struct{ V int }\nfunc Take(x Box) int { return x.V }\n",
	};

	test(`assigning another package's same-named type to a dot-imported type is rejected (${target})`, async () => {
		let msg = "";
		try {
			await compileHybridProject(
				dotPkgs(
					target,
					identityFiles,
					"func main() { var y Box = a.One(); fmt.Println(y.V) }",
				),
			);
		} catch (e) {
			msg = String(e?.message ?? e);
		}
		assert(msg.includes("cannot use"), `expected 'cannot use', got: ${msg}`);
	});

	test(`passing another package's same-named type to a dot-imported function is rejected (${target})`, async () => {
		let msg = "";
		try {
			await compileHybridProject(
				dotPkgs(
					target,
					identityFiles,
					"func main() { fmt.Println(Take(a.One())) }",
				),
			);
		} catch (e) {
			msg = String(e?.message ?? e);
		}
		assert(msg.includes("cannot use"), `expected 'cannot use', got: ${msg}`);
	});
}

section(
	"generic type constraints naming a package only the declaring package imports",
);

for (const target of ["js", "both", "wasm"]) {
	const constraintFiles = (body) => ({
		"lib/lib.go": `//gofront:target ${target}\npackage lib\ntype X int\ntype Num interface{ ~int | ~float64 }\n`,
		"util/util.go": `//gofront:target ${target}\npackage util\nimport "../lib"\ntype N[T lib.Num] struct{ V T }\ntype F[T any] struct{ V T; W lib.X }\n`,
		"main.go": `//gofront:target ${target}\npackage main\nimport (\n\t"fmt"\n\t"./util"\n)\n${body}\n`,
	});

	test(`an imported generic type resolves a constraint naming the declaring package's import (${target})`, async () => {
		const { lines } = await compileHybridProject(
			constraintFiles(
				"func main() { x := util.N[int]{V: 1}; y := util.F[int]{}; fmt.Println(x.V, y.V) }",
			),
		);
		assert(lines.length > 0);
	});

	test(`an imported generic type still enforces that constraint (${target})`, async () => {
		let msg = "";
		try {
			await compileHybridProject(
				constraintFiles(
					"func main() { var x util.N[string]; fmt.Println(x.V) }",
				),
			);
		} catch (e) {
			msg = String(e?.message ?? e);
		}
		assert(msg.includes("does not satisfy"), `got: ${msg}`);
	});
}

section("generic declarations constrained by another package's types");

const constraintOnlyDecls = {
	"a struct": "type N[T lib.Num] struct{ V T }",
	"an alias": "type N[T lib.Num] = []T",
	"an interface": "type N[T lib.Num] interface{ Get() T }",
	"an embedded constraint":
		"type N[T any, U interface{ lib.Num }] struct{ V T }",
};

for (const target of ["js", "both", "wasm"]) {
	const only = (decl, body) => ({
		"lib/lib.go": `//gofront:target ${target}\npackage lib\ntype Num interface{ ~int | ~float64 }\n`,
		"util/util.go": `//gofront:target ${target}\npackage util\nimport "../lib"\n${decl}\n`,
		"main.go": `//gofront:target ${target}\npackage main\nimport "./util"\n${body}\n`,
	});
	const failure = async (files) => {
		try {
			await compileHybridProject(files);
		} catch (e) {
			return String(e?.message ?? e);
		}
		return "";
	};

	for (const [what, decl] of Object.entries(constraintOnlyDecls)) {
		const uses = decl.includes("interface{ Get")
			? "func main() { var x util.N[int]; _ = x }"
			: decl.includes("= []T")
				? "func main() { var x util.N[int]; _ = x }"
				: decl.includes("U interface")
					? "func main() { var x util.N[string, int]; _ = x }"
					: "func main() { x := util.N[int]{V: 1}; _ = x }";
		test(`a package named only in the constraint of ${what} is used (${target})`, async () => {
			const msg = await failure(only(decl, uses));
			assertEqual(msg, "");
		});
	}

	test(`a package named only in a constraint is still reported when unused elsewhere (${target})`, async () => {
		const msg = await failure(
			only(
				"type N[T any] struct{ V T }",
				"func main() { var x util.N[int]; _ = x }",
			),
		);
		assert(msg.includes("'lib' imported and not used"), `got: ${msg}`);
	});

	test(`a constraint-only package type still enforces the constraint (${target})`, async () => {
		const msg = await failure(
			only(
				"type N[T lib.Num] struct{ V T }",
				"func main() { var x util.N[string]; _ = x }",
			),
		);
		assert(msg.includes("does not satisfy"), `got: ${msg}`);
	});

	test(`a generic function constrained by the declaring package's import is callable (${target})`, async () => {
		const files = (call) =>
			only(
				"func Sum[T lib.Num](a, b T) T { return a + b }",
				`func main() { println(${call}) }`,
			);
		assertEqual(await failure(files("util.Sum(1, 2)")), "");
		assertEqual(await failure(files("util.Sum[int](1, 2)")), "");
		const bad = await failure(files('util.Sum("a", "b")'));
		assert(bad.includes("does not satisfy"), `got: ${bad}`);
		const badExplicit = await failure(files('util.Sum[string]("a", "b")'));
		assert(badExplicit.includes("does not satisfy"), `got: ${badExplicit}`);
	});

	for (const order of [
		["u1", "u2"],
		["u2", "u1"],
	]) {
		const two = (body) => ({
			"a/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype X int\ntype Num interface{ ~int }\n`,
			"b/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype X int\ntype Num interface{ ~string }\n`,
			"u1/u1.go": `//gofront:target ${target}\npackage u1\nimport "../a/lib"\ntype N[T lib.Num] struct{ V T; W lib.X }\nfunc Id[T lib.Num](v T) T { return v }\n`,
			"u2/u2.go": `//gofront:target ${target}\npackage u2\nimport "../b/lib"\ntype N[T lib.Num] struct{ V T; W lib.X }\nfunc Id[T lib.Num](v T) T { return v }\n`,
			"main.go": `//gofront:target ${target}\npackage main\nimport (\n${order.map((n) => `\t"./${n}"`).join("\n")}\n)\n${body}\n`,
		});
		test(`two imported packages named lib keep their own constraints (${target}, ${order.join(" then ")})`, async () => {
			assertEqual(
				await failure(
					two(
						'func main() { var a u1.N[int]; var b u2.N[string]; _, _ = a, b; _ = u1.Id(1); _ = u2.Id("s") }',
					),
				),
				"",
			);
			const badA = await failure(
				two("func main() { var a u1.N[string]; _ = a }"),
			);
			assert(badA.includes("does not satisfy"), `got: ${badA}`);
			const badB = await failure(two("func main() { var b u2.N[int]; _ = b }"));
			assert(badB.includes("does not satisfy"), `got: ${badB}`);
			const badFn = await failure(two("func main() { _ = u2.Id(1) }"));
			assert(badFn.includes("does not satisfy"), `got: ${badFn}`);
		});
	}

	test(`two files of one package binding lib to different packages keep their own constraints (${target})`, async () => {
		const files = (body) => ({
			"a/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype Num interface{ ~int }\n`,
			"b/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype Num interface{ ~string }\n`,
			"u1/a.go": `//gofront:target ${target}\npackage u1\nimport "../a/lib"\ntype N[T lib.Num] struct{ V T }\ntype A[T lib.Num] = []T\nfunc Id[T lib.Num](v T) T { return v }\n`,
			"u1/b.go": `//gofront:target ${target}\npackage u1\nimport "../b/lib"\ntype M[T lib.Num] struct{ V T }\ntype B[T lib.Num] = []T\nfunc Jd[T lib.Num](v T) T { return v }\n`,
			"main.go": `//gofront:target ${target}\npackage main\nimport "./u1"\nfunc main() { ${body} }\n`,
		});
		assertEqual(
			await failure(
				files(
					'var a u1.N[int]; var b u1.M[string]; var c u1.A[int]; var d u1.B[string]; _, _, _, _ = a, b, c, d; _ = u1.Id(1); _ = u1.Jd("s")',
				),
			),
			"",
		);
		for (const bad of [
			"var a u1.N[string]; _ = a",
			'_ = u1.Id("s")',
			"var b u1.M[int]; _ = b",
			"_ = u1.Jd(1)",
			"var c u1.A[string]; _ = c",
			"var d u1.B[int]; _ = d",
		]) {
			const msg = await failure(files(bad));
			assert(msg.includes("does not satisfy"), `${bad}: ${msg}`);
		}
	});

	test(`two files of one package binding lib to different packages keep their own constraints, one through a dot import (${target})`, async () => {
		const files = (body) => ({
			"a/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype Num interface{ ~int }\n`,
			"b/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype Num interface{ ~string }\n`,
			"u1/a.go": `//gofront:target ${target}\npackage u1\nimport "../a/lib"\ntype N[T lib.Num] struct{ V T }\ntype A[T lib.Num] = []T\nfunc Id[T lib.Num](v T) T { return v }\n`,
			"u1/b.go": `//gofront:target ${target}\npackage u1\nimport . "../b/lib"\ntype M[T Num] struct{ V T }\ntype B[T Num] = []T\nfunc Jd[T Num](v T) T { return v }\n`,
			"main.go": `//gofront:target ${target}\npackage main\nimport "./u1"\nfunc main() { ${body} }\n`,
		});
		assertEqual(
			await failure(
				files(
					'var a u1.N[int]; var b u1.M[string]; var c u1.A[int]; var d u1.B[string]; _, _, _, _ = a, b, c, d; _ = u1.Id(1); _ = u1.Jd("s")',
				),
			),
			"",
		);
		for (const bad of [
			"var a u1.N[string]; _ = a",
			'_ = u1.Id("s")',
			"var b u1.M[int]; _ = b",
			"_ = u1.Jd(1)",
			"var c u1.A[string]; _ = c",
			"var d u1.B[int]; _ = d",
		]) {
			const msg = await failure(files(bad));
			assert(msg.includes("does not satisfy"), `${bad}: ${msg}`);
		}
	});

	test(`a generic signature of one file keeps its own import when a sibling file binds the name elsewhere (${target})`, async () => {
		const files = (body, extra = "", swap = false) => {
			const a = `//gofront:target ${target}\npackage u1\nimport "../a/lib"\ntype N[T lib.Num] struct{ V T }\nfunc New[T lib.Num](v T) N[T] { return N[T]{V: v} }\nfunc F[T lib.Num](v N[T]) T { return v.V }\ntype A[T lib.Num] = []T\nfunc G[T lib.Num](v A[T]) {}\nfunc (n N[T]) Get() T { return n.V }\n${extra}`;
			const b = `//gofront:target ${target}\npackage u1\nimport "../b/lib"\ntype M[T lib.Num] struct{ V T }\n`;
			return {
				"a/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype Num interface{ ~int }\n`,
				"b/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype Num interface{ ~string }\n`,
				[swap ? "u1/b.go" : "u1/a.go"]: a,
				[swap ? "u1/a.go" : "u1/b.go"]: b,
				"main.go": `//gofront:target ${target}\npackage main\nimport "./u1"\nfunc main() { ${body} }\n`,
			};
		};
		const ok =
			"var n u1.N[int] = u1.New(1); _ = u1.F(n); _ = n.Get(); u1.G([]int{1}); var m u1.M[string]; _ = m";
		assertEqual(await failure(files(ok)), "");
		assertEqual(await failure(files(ok, "", true)), "");
		for (const bad of [
			"var a u1.N[string]; _ = a",
			'_ = u1.New("s")',
			"var m u1.M[int]; _ = m",
			"var a u1.A[string]; _ = a",
		]) {
			const msg = await failure(files(bad));
			assert(msg.includes("does not satisfy"), `${bad}: ${msg}`);
		}
		const inPkg = await failure(
			files("u1.Bad()", 'func Bad() { _ = New("s") }\n'),
		);
		assert(inPkg.includes("does not satisfy"), `inPkg got: ${inPkg}`);
	});

	test(`a declaring package's own import alias is not hidden by the importer's (${target})`, async () => {
		const files = (body) => ({
			"a/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype X int\ntype Num interface{ ~int }\n`,
			"b/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype X int\ntype Num interface{ ~string }\n`,
			"u1/u1.go": `//gofront:target ${target}\npackage u1\nimport l "../a/lib"\ntype N[T l.Num] struct{ V T }\ntype A[T l.Num] = []T\nfunc Id[T l.Num](v T) T { return v }\n`,
			"main.go": `//gofront:target ${target}\npackage main\nimport (\n\tl "./b/lib"\n\t"./u1"\n)\nfunc main() { var z l.X; _ = z; ${body} }\n`,
		});
		assertEqual(
			await failure(
				files("var x u1.N[int]; var a u1.A[int]; _, _ = x, a; _ = u1.Id(1)"),
			),
			"",
		);
		for (const bad of [
			"var x u1.N[string]; _ = x",
			"var a u1.A[string]; _ = a",
			'_ = u1.Id("s")',
		]) {
			const msg = await failure(files(bad));
			assert(msg.includes("does not satisfy"), `${bad}: ${msg}`);
		}
	});

	const shadow = (imports, body) => ({
		"a/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype X int\ntype Num interface{ ~int }\n`,
		"b/lib/lib.go": `//gofront:target ${target}\npackage lib\ntype X int\ntype Num interface{ ~string }\n`,
		"u1/u1.go": `//gofront:target ${target}\npackage u1\nimport "../a/lib"\ntype N[T lib.Num] struct{ V T; W lib.X }\nfunc Id[T lib.Num](v T) T { return v }\n`,
		"main.go": `//gofront:target ${target}\npackage main\nimport (\n${imports.map((n) => `\t${n}`).join("\n")}\n)\n${body}\n`,
	});
	const shadowing = {
		"the importer's own lib": ['"./b/lib"', '"./u1"'],
		"the importer's own lib, imported after": ['"./u1"', '"./b/lib"'],
		"the importer's own lib under an alias": ['l "./b/lib"', '"./u1"'],
		"the same package as the declaring one": ['"./a/lib"', '"./u1"'],
	};
	for (const [what, imports] of Object.entries(shadowing)) {
		const used = imports.some((i) => i.includes("b/lib"))
			? imports.some((i) => i.startsWith("l "))
				? "l.X"
				: "lib.X"
			: "lib.X";
		const use = `var y ${used}; _ = y;`;
		test(`a generic declaration keeps its own constraint when ${what} is imported (${target})`, async () => {
			assertEqual(
				await failure(
					shadow(
						imports,
						`func main() { ${use} var x u1.N[int]; _ = x; _ = u1.Id(1) }`,
					),
				),
				"",
			);
			const badType = await failure(
				shadow(imports, `func main() { ${use} var x u1.N[string]; _ = x }`),
			);
			assert(badType.includes("does not satisfy"), `got: ${badType}`);
			const badFn = await failure(
				shadow(imports, `func main() { ${use} _ = u1.Id("s") }`),
			);
			assert(badFn.includes("does not satisfy"), `got: ${badFn}`);
		});
	}
}

section("address of another package's scalar variable");

const SCALAR_INTERIOR =
	"cannot take the address of a field, element or package-level variable of type";

// Runs `main`'s `body` against the package files on each target: `js` prints
// `want`, `both` and `wasm` reject the program with the scalar-interior error.
async function assertImportedScalar(files, imports, body, want) {
	for (const target of ["js", "both", "wasm"]) {
		const tagged = Object.fromEntries(
			Object.entries(files).map(([f, s]) => [
				f,
				`//gofront:target ${target}\n${s}`,
			]),
		);
		tagged["main.go"] = `//gofront:target ${target}
package main
import "fmt"
${imports}
func main() { ${body} }
`;
		if (target === "js") {
			const { lines } = await compileHybridProject(tagged);
			assertEqual(lines.join("\n"), want);
			continue;
		}
		let message = "";
		try {
			await compileHybridProject(tagged);
		} catch (e) {
			message = String(e?.message ?? e);
		}
		assertContains(message, SCALAR_INTERIOR);
	}
}

const A_X = { "a/a.go": "package a\nvar X = 1\n" };
const LIB_NUM = {
	"lib/lib.go":
		"package lib\ntype Num int\nvar GlobalNum Num\nfunc (n *Num) Inc() { *n++ }\n",
};

test("&a.X points at the live variable of another package", async () => {
	await assertImportedScalar(
		A_X,
		'import "./a"',
		"p := &a.X; *p = 7; a.X++; fmt.Println(*p, a.X, p == &a.X)",
		"8 8 true",
	);
});

test("&a.X and &b.X are distinct pointers, also when b.X is renamed", async () => {
	await assertImportedScalar(
		{ ...A_X, "b/b.go": "package b\nvar X = 2\n" },
		'import ("./a"; "./b")',
		"p, q := &a.X, &b.X; *q = 5; fmt.Println(p == &a.X, p == q, *p, *q, a.X, b.X)",
		"true false 1 5 1 5",
	);
});

test("a dot-imported &X points at the live variable", async () => {
	await assertImportedScalar(
		A_X,
		'import . "./a"',
		"p := &X; *p = 7; X++; fmt.Println(*p, X)",
		"8 8",
	);
});

test("lib.GlobalNum.Inc() mutates the package variable", async () => {
	await assertImportedScalar(
		LIB_NUM,
		'import "./lib"',
		"lib.GlobalNum.Inc(); lib.GlobalNum.Inc(); fmt.Println(lib.GlobalNum)",
		"2",
	);
});

test("a dot-imported GlobalNum.Inc() mutates the package variable", async () => {
	await assertImportedScalar(
		LIB_NUM,
		'import . "./lib"',
		"GlobalNum.Inc(); fmt.Println(GlobalNum)",
		"1",
	);
});

// Runs `main`'s `body` against the package files on js only: the packages take
// the address of their own variables, which `both` and `wasm` reject.
async function assertImportedBoxed(files, imports, body, want) {
	const { lines } = await compileHybridProject({
		...Object.fromEntries(
			Object.entries(files).map(([f, s]) => [f, `//gofront:target js\n${s}`]),
		),
		"main.go": `//gofront:target js
package main
import "fmt"
${imports}
func main() { ${body} }
`,
	});
	assertEqual(lines.join("\n"), want);
}

const A_BOXED = {
	"a/a.go":
		"package a\nvar X = 1\nfunc Inc() { p := &X; *p++ }\nvar V = 1\nvar P = &V\n",
};
const LIB_BOXED = {
	"lib/lib.go":
		"package lib\ntype Num int\nvar G Num\nvar GP = &G\nfunc (n *Num) Inc() { *n++ }\nfunc Bump() { G.Inc() }\n",
};

section("variables their package declares boxed");

test("&a.X points at a variable its package also addresses", async () => {
	await assertImportedBoxed(
		A_BOXED,
		'import "./a"',
		"p := &a.X; *p = 7; a.Inc(); fmt.Println(*p, a.X)",
		"8 8",
	);
});

test("a.X reads and writes go through the box its package declares", async () => {
	await assertImportedBoxed(
		A_BOXED,
		'import "./a"',
		"a.Inc(); a.X++; a.X += 4; fmt.Println(a.X); for i := 0; i < 2; i++ { a.X -= i }; fmt.Println(a.X)",
		"7\n6",
	);
});

test("a stored &V keeps a.V a plain read for importers", async () => {
	await assertImportedBoxed(
		A_BOXED,
		'import "./a"',
		"fmt.Println(a.V, *a.P); a.V = 5; a.V += 2; fmt.Println(*a.P, a.V, a.P == &a.V)",
		"1 1\n7 7 true",
	);
});

test("an aliased import reaches a boxed variable too", async () => {
	await assertImportedBoxed(
		A_BOXED,
		'import z "./a"',
		"z.V++; q := &z.V; *q *= 3; fmt.Println(z.V, *z.P, q == z.P)",
		"6 6 true",
	);
});

test("a dot-imported boxed variable is read and written through its box", async () => {
	await assertImportedBoxed(
		A_BOXED,
		'import . "./a"',
		"V = 5; V++; V *= 2; q := &V; *q += 1; Inc(); X += 2; fmt.Println(*P, V, q == P, X)",
		"13 13 true 4",
	);
});

test("lib.G.Inc() reaches a variable its package also addresses", async () => {
	await assertImportedBoxed(
		LIB_BOXED,
		'import "./lib"',
		"lib.G.Inc(); lib.Bump(); fmt.Println(lib.G, *lib.GP)",
		"2 2",
	);
});

test("a dot-imported G.Inc() reaches a boxed variable", async () => {
	await assertImportedBoxed(
		LIB_BOXED,
		'import . "./lib"',
		"G.Inc(); Bump(); G++; fmt.Println(G, *GP)",
		"3 3",
	);
});

test("&a.St.V and &a.Arr[1] keep working on js", async () => {
	const { lines } = await compileHybridProject({
		"a/a.go":
			"//gofront:target js\npackage a\ntype S struct{ V int }\nvar St S\nvar Arr [3]int\n",
		"main.go": `//gofront:target js
package main
import ("fmt"; "./a")
func main() { p := &a.St.V; *p = 7; q := &a.Arr[1]; *q = 99; s := &a.St; s.V++; fmt.Println(*p, a.St.V, *q, a.Arr) }
`,
	});
	assertEqual(lines.join("\n"), "8 8 99 [0 99 0]");
});

section("package members by binding");

const PKG_MEMBER_CASES = [
	[
		"local named like a member keeps its own value",
		`X := 10; X++; a.X++; fmt.Println(X, a.X)`,
		"11 2",
	],
	[
		"block-local named like the package",
		`{ var a struct{ X int }; a.X = 3; fmt.Println(a.X) }; fmt.Println(a.X, a.Get())`,
		"3\n1 1",
	],
	[
		"parameter named like the package",
		`fmt.Println(f(struct{ X int }{5}), a.X)`,
		"5 1",
		"func f(a struct{ X int }) int { return a.X }",
	],
	[
		"local func named like a member",
		`Get := func() int { return 7 }; fmt.Println(Get(), a.Get())`,
		"7 1",
	],
	[
		"loop variable named like the package",
		`for a := 0; a < 1; a++ { fmt.Println(a) }; fmt.Println(a.X)`,
		"0\n1",
	],
	[
		"address of a local named like a member",
		`X := 10; p := &X; *p = 20; a.X = 5; fmt.Println(X, a.X)`,
		"20 5",
	],
	[
		"qualified stores and compound assignments beside same-named locals",
		`X := 3; a.X *= 7; X += 5; for a.X = range 2 { X += a.X }; fmt.Println(X, a.X)`,
		"9 1",
	],
];

for (const target of ["js", "both", "wasm"]) {
	const suite = lazyHybridProjectSuite({
		"a/a.go": `//gofront:target ${target}\npackage a\nvar X = 1\nfunc Get() int { return X }\n`,
		"main.go": `//gofront:target ${target}
package main
import ("fmt"; "./a")
${PKG_MEMBER_CASES.map(([, , , extra = ""], i) =>
	extra ? `// Case ${i}\n${extra}` : "",
)
	.filter(Boolean)
	.join("\n")}
${PKG_MEMBER_CASES.map(
	([, body], i) => `func CasePkgMember${i}() {
	${body}
}`,
).join("\n\n")}
func main() {}
`,
	});
	for (let i = 0; i < PKG_MEMBER_CASES.length; i++) {
		const [name, , want] = PKG_MEMBER_CASES[i];
		test(`${name} (${target})`, async () => {
			const { lines } = await suite(`CasePkgMember${i}`);
			assertEqual(lines.join("\n"), want);
		});
	}
}

for (const target of ["js", "both", "wasm"]) {
	test(`dot-imported member beside same-named locals (${target})`, async () => {
		const { lines } = await compileHybridProject({
			"a/a.go": `//gofront:target ${target}\npackage a\nvar X = 1\nfunc Get() int { return X }\n`,
			"main.go": `//gofront:target ${target}
package main
import ("fmt"; . "./a")
func main() { X := 10; X++; fmt.Println(X, Get()); { Get := 5; fmt.Println(Get) } }
`,
		});
		assertEqual(lines.join("\n"), "11 1\n5");
	});
}

section("imported member names beside locals");

const SHARED_NAMES_PKG = `package a
var X = 1
var Q = 2
var cnt = 1
var S = "s"
var Map = 1
func Add(v int) int { return v + cnt }
func Error() int { return 1 }
func Set(v int) { println("set", v) }
`;

// [name, main body, want, extra declarations, extra imports]
const SHARED_NAME_CASES = [
	[
		"generic local named like a member main never uses",
		"fmt.Println(g(5), a.Q)",
		"5 2",
		"func g[V any](v V) V { X := v; return X }",
	],
	[
		"generic parameter named like a member main never uses",
		"fmt.Println(g(5), a.Q)",
		"5 2",
		"func g[V any](X V) V { return X }",
	],
	[
		"generic range variable named like a member main never uses",
		"fmt.Println(g([]int{4, 5}), a.Q)",
		"5 2",
		"func g[V any](vs []V) V { var r V; for _, X := range vs { r = X }; return r }",
	],
	[
		"generic method local named like a member main never uses",
		"fmt.Println(B[int]{5}.m(), a.Q)",
		"5 2",
		"type B[V any] struct{ v V }\nfunc (b B[V]) m() V { X := b.v; return X }",
	],
	[
		"generic local named like an unexported member",
		"fmt.Println(g(5), a.Q)",
		"5 2",
		"func g[V any](v V) V { cnt := v; return cnt }",
	],
	[
		"generic locals named like standard library functions",
		'fmt.Println(g(5), a.Q, strings.Join([]string{"x"}, ""))',
		"5 2 x",
		"func g[V any](v V) V { Println := v; Join := Println; return Join }",
		'; "strings"',
	],
	[
		"closure reads a member beside a same-named local",
		"S := 3; g := func() string { return a.S }; fmt.Println(S, g())",
		"3 s",
	],
	[
		"closure calls a member beside a same-named local",
		"Add := 3; g := func() int { return a.Add(4) }; fmt.Println(Add, g())",
		"3 5",
	],
	[
		"closure stores a member beside a same-named local",
		'S := 3; g := func() { a.S = "t" }; g(); fmt.Println(S, a.S)',
		"3 t",
	],
	[
		"deferred member call beside a same-named local",
		"Set := 3; defer fmt.Println(Set); defer a.Set(4)",
		"set 4\n3",
	],
	[
		"nested deferred closure calls a member beside a same-named local",
		'Add := "x"; func() { defer func() { fmt.Println(a.Add(1)) }() }(); fmt.Println(Add)',
		"2\nx",
	],
	[
		"closure in a loop reads a member named like the loop variable",
		"for S := 0; S < 2; S++ { f := func() string { return a.S }; fmt.Println(S, f()) }",
		"0 s\n1 s",
	],
	[
		"local named like a member that shadows a JS global",
		"Map := 10; Map++; fmt.Println(Map, a.Map)",
		"11 1",
	],
	[
		"local func named like a member that shadows a JS global",
		"Error := func() int { return 7 }; fmt.Println(Error(), a.Error())",
		"7 1",
	],
	[
		"member call beside a same-named local that shadows a JS global",
		"Set := 3; a.Set(4); fmt.Println(Set)",
		"set 4\n3",
	],
];

for (const target of ["js", "both", "wasm"]) {
	for (const group of [
		SHARED_NAME_CASES.slice(0, 6).map((c, idx) => [c, idx]),
		SHARED_NAME_CASES.slice(6).map((c, idx) => [c, idx + 6]),
	]) {
		const extraImports = [
			...new Set(
				group
					.map(([[, , , , imp = ""]]) => imp.replace(/^;\s*/, ""))
					.filter(Boolean),
			),
		];
		const suite = lazyHybridProjectSuite({
			"a/a.go": `//gofront:target ${target}\n${SHARED_NAMES_PKG}`,
			"main.go": `//gofront:target ${target}
package main
import ("fmt"; "./a"${extraImports.length ? `; ${extraImports.join("; ")}` : ""})
${group
	.map(([[, , , extra = ""], i]) =>
		extra ? extra.replace(/\bg\b/g, `g${i}`) : "",
	)
	.filter(Boolean)
	.join("\n")}
${group
	.map(
		([[, body, , extra = ""], i]) => `func CaseSharedName${i}() {
	${extra ? body.replace(/\bg\(/g, `g${i}(`) : body}
}`,
	)
	.join("\n\n")}
func main() {}
`,
		});
		for (const [[name, , want], i] of group) {
			test(`${name} (${target})`, async () => {
				const { lines } = await suite(`CaseSharedName${i}`);
				assertEqual(lines.join("\n"), want);
			});
		}
	}
}

section("Slice-element arguments through package-qualified callees");

test("a package-qualified callee that writes a slice element copies the argument (js)", async () => {
	const { lines } = await compileHybridProject({
		"mypkg/a.go": `//gofront:target js
package mypkg

import "fmt"

type S struct{ A int }

func Fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }
`,
		"main.go": `//gofront:target js
package main

import (
	"./mypkg"
)

func main() {
	xs := []mypkg.S{{A: 1}}
	mypkg.Fw(xs[0], xs)
}
`,
	});
	assertEqual(lines.join("\n"), "{1}");
});

test("a package-qualified callee that writes nothing gets no copy (js)", () => {
	const { js } = withTempDir(
		{
			"mypkg/a.go": `//gofront:target js
package mypkg

import "fmt"

type S struct{ A int }

func Gw(s S, xs []S) { fmt.Println(s) }
`,
			"main.go": `//gofront:target js
package main

import (
	"./mypkg"
)

func main() {
	xs := []mypkg.S{{A: 1}}
	mypkg.Gw(xs[0], xs)
}
`,
		},
		(dir) => compileDir(dir),
	);
	assert(
		!/Gw\([^)]*__clone/.test(js),
		"a cross-package callee that writes nothing should not copy its slice-element argument",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
