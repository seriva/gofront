// GoFront test suite — `keepSideTables` and the parity serializer
//
// `compileFiles`, `compileDir` and `compileWasm` accept `{ keepSideTables: true }`
// and return each package's side tables (`parsedPrograms`, `loweredPrograms`,
// `info`, `lowerResult`) without changing any output; `test/unit/side-tables-json.js`
// serializes them deterministically so the Go parity stages can diff the same
// format byte-for-byte.

import { join } from "node:path";
import { CodeGen } from "../../../src/backend/js/index.js";
import { monomorphise } from "../../../src/backend/wasm/monomorph.js";
import {
	hasPanicNilUsage,
	panicsWithNil,
} from "../../../src/backend/wasm/prescan.js";
import {
	compileDir,
	compileFiles,
	compileWasm,
} from "../../../src/compiler.js";
import {
	copyLinkPrograms,
	dequalifyBundledRefs,
	lowerStdlibRefs,
} from "../../../src/link/wasm.js";
import { LowerResult } from "../../../src/lower/lower-result.js";
import { cloneAst } from "../../../src/lower/walk.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import { Info } from "../../../src/typechecker/info.js";
import {
	assert,
	assertEqual,
	Lexer,
	Parser,
	runWasm,
	section,
	test,
	withTempDir,
} from "../helpers.js";
import { serializeSideTables } from "../side-tables-json.js";

const MAIN_WITH_SUB = {
	"main.go": `package main

import "./sub"

func Answer() int { return sub.Answer() }
`,
	"sub/sub.go": `package sub

func Answer() int { return 42 }
`,
};

section("keepSideTables — compileFiles");

test("compileFiles returns sideTables per package in build order", () => {
	withTempDir(MAIN_WITH_SUB, (dir) => {
		const res = compileFiles([join(dir, "main.go")], {
			outputDir: dir,
			keepSideTables: true,
		});
		assert(Array.isArray(res.sideTables), "sideTables is an array");
		assertEqual(res.sideTables.length, 2, "the dependency and the package");
		assertEqual(res.sideTables[0].pkgName, "sub", "dependencies come first");
		assertEqual(res.sideTables[1].pkgName, "main", "the package comes last");
		for (const entry of res.sideTables) {
			assert(
				Array.isArray(entry.parsedPrograms) && entry.parsedPrograms.length > 0,
				`${entry.pkgName}: parsedPrograms`,
			);
			assert(
				Array.isArray(entry.loweredPrograms) &&
					entry.loweredPrograms.length > 0,
				`${entry.pkgName}: loweredPrograms`,
			);
			assert(entry.info instanceof Info, `${entry.pkgName}: info shell`);
			assert(
				entry.lowerResult instanceof LowerResult,
				`${entry.pkgName}: lowerResult`,
			);
		}
	});
});

test("parsedPrograms keep the checked originals", () => {
	withTempDir(MAIN_WITH_SUB, (dir) => {
		const res = compileFiles([join(dir, "main.go")], {
			outputDir: dir,
			keepSideTables: true,
		});
		const own = res.sideTables.at(-1);
		for (const p of res.programs)
			assert(
				own.parsedPrograms.includes(p),
				"the checked program is handed out by identity",
			);
		assert(
			own.loweredPrograms !== own.parsedPrograms,
			"lowering runs on a copy, not the originals",
		);
		assert(
			own.loweredPrograms[0] !== own.parsedPrograms[0],
			"lowered nodes are fresh shells",
		);
	});
});

test("a dependency reached twice appears once", () => {
	withTempDir(
		{
			"main.go": `package main

import (
	"./a"
	"./b"
)

func Sum() int { return a.Answer() + b.Answer() }
`,
			"a/a.go": `package a

import "../sub"

func Answer() int { return sub.Answer() }
`,
			"b/b.go": `package b

import "../sub"

func Answer() int { return sub.Answer() * 2 }
`,
			"sub/sub.go": `package sub

func Answer() int { return 42 }
`,
		},
		(dir) => {
			const res = compileFiles([join(dir, "main.go")], {
				outputDir: dir,
				keepSideTables: true,
			});
			const names = res.sideTables.map((entry) => entry.pkgName);
			assertEqual(
				names.filter((n) => n === "sub").length,
				1,
				"the diamond dependency is deduplicated",
			);
			assertEqual(names.at(-1), "main", "the package comes last");
			assert(names.length >= 4, "sub, a, b and main all appear");
		},
	);
});

test("sideTables is absent without the flag", () => {
	withTempDir(MAIN_WITH_SUB, (dir) => {
		const res = compileFiles([join(dir, "main.go")], { outputDir: dir });
		assertEqual(res.sideTables, undefined, "no flag, no side tables");
	});
});

test("keepSideTables does not change output or pollute cache entries", () => {
	withTempDir(MAIN_WITH_SUB, (dir) => {
		const files = [join(dir, "main.go")];
		const plain = compileFiles(files, { outputDir: dir });
		const kept = compileFiles(files, { outputDir: dir, keepSideTables: true });
		const plain2 = compileFiles(files, { outputDir: dir });
		assertEqual(kept.js, plain.js, "the kept compile emits the same JS");
		assertEqual(plain2.js, plain.js, "a later normal build is unchanged");
		assertEqual(plain2.sideTables, undefined, "the later build stays clean");
		assertEqual(kept.wat, plain.wat, "the kept compile emits the same WAT");
	});
});

section("keepSideTables — compileDir");

test("compileDir returns sideTables", () => {
	withTempDir(MAIN_WITH_SUB, (dir) => {
		const res = compileDir(dir, { outputDir: dir, keepSideTables: true });
		assert(Array.isArray(res.sideTables), "sideTables is an array");
		assertEqual(
			res.sideTables.at(-1).pkgName,
			"main",
			"the package comes last",
		);
		assert(
			res.sideTables.some((entry) => entry.pkgName === "sub"),
			"the dependency is included",
		);
	});
});

section("keepSideTables — compileWasm");

const WASM_SRC = `package main

func add(a ...int) int {
	s := 0
	for _, v := range a {
		s += v
	}
	return s
}

//export run
func run() int { return add(1, 2, 3) }
`;

test("compileWasm returns the real lowerResult and loweredPrograms", () => {
	const res = compileWasm(WASM_SRC, { keepSideTables: true });
	assert(res.wasm instanceof Uint8Array, "the module compiled");
	assert(Array.isArray(res.sideTables), "sideTables is an array");
	const entry = res.sideTables.at(-1);
	assert(
		entry.lowerResult instanceof LowerResult,
		"the module's real LowerResult",
	);
	assert(
		Array.isArray(entry.loweredPrograms) && entry.loweredPrograms.length > 0,
		"the lowered programs",
	);
	assert(
		Array.isArray(entry.parsedPrograms) && entry.parsedPrograms.length > 0,
		"the checked programs",
	);
	const plain = compileWasm(WASM_SRC, {});
	assertEqual(
		Buffer.from(res.wasm).toString("hex"),
		Buffer.from(plain.wasm).toString("hex"),
		"the side tables change no output",
	);
});

test("compileWasm has no sideTables without the flag", () => {
	const res = compileWasm(WASM_SRC, {});
	assertEqual(res.sideTables, undefined, "no flag, no side tables");
});

test("compileWasm keeps parsedPrograms pristine and distinct from loweredPrograms", () => {
	const res = compileWasm(WASM_SRC, { keepSideTables: true });
	const entry = res.sideTables[0];
	const parsed = entry.parsedPrograms[0];
	const lowered = entry.loweredPrograms[0];
	assert(parsed !== lowered, "lowering runs on a clone, not parsedPrograms");
	const parsedAdd = parsed.decls.find((d) => d.name === "add");
	const loweredAdd = lowered.decls.find((d) => d.name === "add");
	assertEqual(
		parsedAdd.params[0].variadic,
		true,
		"parsed param stays variadic",
	);
	assertEqual(
		loweredAdd.params[0].variadic,
		false,
		"lowered param is desugared",
	);
	assertEqual(
		loweredAdd.params[0].type.kind,
		"SliceType",
		"lowered param type becomes SliceType",
	);
	const parsedCall = parsed.decls.find((d) => d.name === "run").body.stmts[0]
		.values[0];
	const loweredCall = lowered.decls.find((d) => d.name === "run").body.stmts[0]
		.values[0];
	assertEqual(parsedCall.args.length, 3, "parsed call keeps its 3 arguments");
	assertEqual(
		loweredCall.args[0].kind,
		"CompositeLit",
		"lowered call packs variadic arguments into a slice",
	);
});

test("compileWasm keeps generic parsedPrograms unmutated by monomorphisation", () => {
	const src = `package main

func id[T any](x T) T { return x }

//export run
func run() int { return id(7) }
`;
	const ast = new Parser(
		new Lexer(src, "main.go").tokenize(),
		"main.go",
		src,
	).parse();
	const res = compileWasm(src, { ast, keepSideTables: true });
	const entry = res.sideTables[0];
	assert(
		entry.parsedPrograms[0] === ast,
		"caller-supplied ast identity is preserved in parsedPrograms",
	);
	assert(
		entry.loweredPrograms[0] !== ast,
		"loweredPrograms uses a distinct clone",
	);
	assertEqual(
		entry.parsedPrograms[0].decls.map((d) => d.name).join(","),
		"id,run",
		"parsed decls keep generic template without monomorphised instances",
	);
	assert(
		entry.loweredPrograms[0].decls.some((d) => d.name === "id$int"),
		"lowered decls contain the monomorphised instance",
	);
});

section("keepSideTables — parsedInfo and lowered info");

const intBasic = { kind: "basic", name: "int" };
const boolBasic = { kind: "basic", name: "bool" };
const strBasic = { kind: "basic", name: "string" };

// The two tables answer their own node identities: `parsedInfo` answers the
// checked originals in `parsedPrograms`, the remapped `info` answers the
// lowered clones in `loweredPrograms`, and neither ever answers the other's
// nodes (the cached checker `info` is never mutated by the clone).
function assertDistinctInfoTables(entry, label) {
	assert(entry.parsedInfo instanceof Info, `${label}: parsedInfo shell`);
	assert(entry.info instanceof Info, `${label}: lowered info shell`);
	assert(
		entry.parsedInfo !== entry.info,
		`${label}: parsedInfo and lowered info are distinct`,
	);
	const parsedDecl = entry.parsedPrograms[0].decls[0];
	const loweredDecl = entry.loweredPrograms[0].decls[0];
	assert(
		parsedDecl !== loweredDecl,
		`${label}: parsed and lowered nodes have distinct identities`,
	);
	entry.parsedInfo.setType(parsedDecl, intBasic);
	entry.info.setType(loweredDecl, boolBasic);
	assertEqual(
		entry.parsedInfo.typeOf(parsedDecl),
		intBasic,
		`${label}: parsedInfo answers its own node`,
	);
	assertEqual(
		entry.info.typeOf(loweredDecl),
		boolBasic,
		`${label}: lowered info answers its own node`,
	);
	assertEqual(
		entry.parsedInfo.typeOf(loweredDecl),
		undefined,
		`${label}: parsedInfo never answers lowered nodes`,
	);
	assertEqual(
		entry.info.typeOf(parsedDecl),
		undefined,
		`${label}: lowered info never answers parsed nodes`,
	);
}

test("compileFiles returns distinct parsedInfo and remapped info", () => {
	withTempDir(MAIN_WITH_SUB, (dir) => {
		const res = compileFiles([join(dir, "main.go")], {
			outputDir: dir,
			keepSideTables: true,
		});
		for (const entry of res.sideTables)
			assertDistinctInfoTables(entry, entry.pkgName);
	});
});

test("compileWasm returns distinct parsedInfo and remapped info", () => {
	const res = compileWasm(WASM_SRC, { keepSideTables: true });
	assertDistinctInfoTables(res.sideTables[0], "compileWasm");
});

test("compileWasm generic modules return distinct parsedInfo and remapped info", () => {
	const src = `package main

func id[T any](x T) T { return x }

//export run
func run() int { return id(7) }
`;
	const res = compileWasm(src, { keepSideTables: true });
	const entry = res.sideTables[0];
	assert(entry.parsedInfo instanceof Info, "parsedInfo shell");
	assert(entry.info instanceof Info, "info shell");
	assert(
		entry.parsedInfo !== entry.info,
		"monomorphisation hands back a distinct lowered info",
	);
});

section("keepSideTables — mixed external tests");

test("compileMixedXTest keeps internal package in sideTables when testDriver returns null", () => {
	withTempDir(
		{
			"p.go": "package p\n\nfunc V() int { return 1 }\n",
			"p_test.go": "package p_test\n\nfunc helper() int { return 2 }\n",
		},
		(dir) => {
			const res = compileFiles([join(dir, "p.go"), join(dir, "p_test.go")], {
				outputDir: dir,
				isTest: true,
				keepSideTables: true,
				testDriver: () => null,
			});
			assertEqual(
				res.sideTables.map((e) => e.pkgName).join(","),
				"p,p_test",
				"both internal and external test packages appear in sideTables",
			);
			for (const entry of res.sideTables) {
				assert(entry.info instanceof Info, `${entry.pkgName}: info`);
				assert(
					entry.lowerResult instanceof LowerResult,
					`${entry.pkgName}: lowerResult`,
				);
				assert(
					entry.parsedPrograms[0] !== entry.loweredPrograms[0],
					`${entry.pkgName}: parsedPrograms distinct from loweredPrograms`,
				);
			}
		},
	);
});

test("compileMixedXTest deduplicates shared deps when testDriver returns null", () => {
	withTempDir(
		{
			"sub/sub.go": "package sub\n\nfunc N() int { return 3 }\n",
			"p.go": `package p

import "./sub"

func V() int { return sub.N() }
`,
			"p_test.go": `package p_test

import "./sub"

func helper() int { return sub.N() }
`,
		},
		(dir) => {
			const res = compileFiles([join(dir, "p.go"), join(dir, "p_test.go")], {
				outputDir: dir,
				isTest: true,
				keepSideTables: true,
				testDriver: () => null,
			});
			assertEqual(
				res.sideTables.map((e) => e.pkgName).join(","),
				"sub,p,p_test",
				"shared dependency is kept once before p and p_test",
			);
		},
	);
});

test("compileMixedXTest keeps internal package even if custom testDriver omits it", () => {
	withTempDir(
		{
			"p.go": "package p\n\nfunc V() int { return 1 }\n",
			"p_test.go": "package p_test\n\nfunc Helper() int { return 2 }\n",
		},
		(dir) => {
			const res = compileFiles([join(dir, "p.go"), join(dir, "p_test.go")], {
				outputDir: dir,
				isTest: true,
				keepSideTables: true,
				testDriver: () =>
					`package gofront_testmain\n\nimport _ "./__gofront_xtest_ext__"\n\nfunc main() {}\n`,
			});
			assertEqual(
				res.sideTables.map((e) => e.pkgName).join(","),
				"p,p_test,gofront_testmain",
				"internal, external, and driver packages all appear in sideTables",
			);
		},
	);
});

section("side-tables-json serializer");

test("serialization is byte-identical across five runs", () => {
	withTempDir(MAIN_WITH_SUB, (dir) => {
		const res = compileFiles([join(dir, "main.go")], {
			outputDir: dir,
			keepSideTables: true,
		});
		const first = serializeSideTables(res.sideTables);
		for (let i = 0; i < 4; i++)
			assertEqual(serializeSideTables(res.sideTables), first, `run ${i + 2}`);
	});
});

test("serializeSideTables reads parsedInfo for parsed and info for lowered", () => {
	// The parsed node carries `string` on itself but `int` in `parsedInfo`:
	// the parsed section must print `int` (the table wins over `node._type`).
	// The lowered clone carries no `_type` at all: only `info` can answer it.
	const node = { kind: "Ident", name: "a", _type: strBasic };
	const program = { kind: "Program", _filename: "main.go", decls: [node] };
	const clone = { kind: "Ident", name: "a" };
	const loweredProgram = {
		kind: "Program",
		_filename: "main.go",
		decls: [clone],
	};
	const parsedInfo = new Info();
	parsedInfo.setType(node, intBasic);
	const info = new Info();
	info.setType(clone, boolBasic);
	const doc = JSON.parse(
		serializeSideTables([
			{
				pkgName: "main",
				parsedPrograms: [program],
				loweredPrograms: [loweredProgram],
				parsedInfo,
				info,
			},
		]),
	);
	assertEqual(
		doc.packages[0].parsed["main.go#2:Ident"].type,
		"int",
		"the parsed section reads parsedInfo, not node._type",
	);
	assertEqual(
		doc.packages[0].lowered["main.go#2:Ident"].type,
		"bool",
		"the lowered section reads entry.info",
	);
});

test("serializeSideTables falls back to info when parsedInfo is absent", () => {
	const node = { kind: "Ident", name: "a" };
	const program = { kind: "Program", _filename: "main.go", decls: [node] };
	const info = new Info();
	info.setType(node, intBasic);
	const doc = JSON.parse(
		serializeSideTables([
			{ pkgName: "main", parsedPrograms: [program], loweredPrograms: [], info },
		]),
	);
	assertEqual(
		doc.packages[0].parsed["main.go#2:Ident"].type,
		"int",
		"the parsed section falls back to entry.info",
	);
});

test("keys are <file>#<ordinal>:<kind> and carry no temp-dir paths", () => {
	withTempDir(MAIN_WITH_SUB, (dir) => {
		const res = compileFiles([join(dir, "main.go")], {
			outputDir: dir,
			keepSideTables: true,
		});
		const json = serializeSideTables(res.sideTables);
		assert(!json.includes(dir), "temp-dir paths never leak");
		const doc = JSON.parse(json);
		assert(doc.packages.length === 2, "one section per package");
		for (const pkg of doc.packages) {
			for (const map of [pkg.parsed, pkg.lowered]) {
				assert(Object.keys(map).length > 0, `${pkg.pkgName}: entries exist`);
				for (const key of Object.keys(map))
					assert(
						/^[A-Za-z0-9_.-]+#\d+:[A-Za-z][A-Za-z0-9_]*$/.test(key),
						`key ${key} is <file>#<ordinal>:<kind>`,
					);
			}
		}
	});
});

test("same-kind nodes get unique keys", () => {
	const ident = (name) => ({ kind: "Ident", name });
	const program = {
		kind: "Program",
		_filename: "main.go",
		decls: [ident("a"), ident("b"), ident("c")],
	};
	const doc = JSON.parse(
		serializeSideTables([
			{ pkgName: "main", parsedPrograms: [program], loweredPrograms: [] },
		]),
	);
	const parsed = doc.packages[0].parsed;
	// The root `Program` is #1; the three Idents follow in decl order.
	assert(parsed["main.go#2:Ident"], "first Ident keyed");
	assert(parsed["main.go#3:Ident"], "second Ident keyed distinctly");
	assert(parsed["main.go#4:Ident"], "third Ident keyed distinctly");
});

test("templ hidden nodes are serialized", () => {
	const hidden = (node, name, value) =>
		Object.defineProperty(node, name, {
			value,
			enumerable: false,
			writable: true,
			configurable: true,
		});
	// `expr` is skipped when `exprs` already lists it; a lone `expr` is walked.
	const withExprs = { kind: "TemplExpr" };
	hidden(withExprs, "exprs", [{ kind: "Ident", name: "listed" }]);
	hidden(withExprs, "expr", { kind: "Ident", name: "skipped" });
	const withExpr = { kind: "TemplExpr" };
	hidden(withExpr, "expr", { kind: "Ident", name: "walked" });
	const withFor = { kind: "TemplFor" };
	hidden(withFor, "forStmt", { kind: "ForStmt" });
	const program = {
		kind: "Program",
		_filename: "page.templ",
		decls: [withExprs, withExpr, withFor],
	};
	const doc = JSON.parse(
		serializeSideTables([
			{ pkgName: "main", parsedPrograms: [program], loweredPrograms: [] },
		]),
	);
	// Pre-order: Program #1; withExprs #2, its `exprs` list #3 (the hidden
	// `expr` is skipped because `exprs` already lists it); withExpr #4, its
	// lone hidden `expr` #5; withFor #6, its hidden `forStmt` #7.
	const parsed = doc.packages[0].parsed;
	assert(parsed["page.templ#3:Ident"], "the exprs list is walked");
	assert(
		parsed["page.templ#4:TemplExpr"],
		"expr is skipped when exprs lists it (withExpr lands at #4, not #5)",
	);
	assert(parsed["page.templ#5:Ident"], "a lone hidden expr is walked");
	assert(parsed["page.templ#7:ForStmt"], "the hidden forStmt is walked");
});

test("a real templ template serializes deterministically", () => {
	withTempDir(
		{
			"page.templ": `package main

templ page() {
	<span>{ 1 + 2 }</span>
	for _, v := range []int{1, 2} {
		<span>{ v }</span>
	}
}
`,
		},
		(dir) => {
			const res = compileFiles([join(dir, "page.templ")], {
				outputDir: dir,
				keepSideTables: true,
			});
			const json = serializeSideTables(res.sideTables);
			assert(json.length > 0, "the template serializes");
			assertEqual(serializeSideTables(res.sideTables), json, "deterministic");
		},
	);
});

test("BigInt, rational and complex constants serialize", () => {
	withTempDir(
		{
			"main.go": `package main

import "fmt"

const big = 9223372036854775807
const half = 0.5
const cx = 1 + 2i

func main() { fmt.Println(big, half, cx) }
`,
		},
		(dir) => {
			const res = compileFiles([join(dir, "main.go")], {
				outputDir: dir,
				keepSideTables: true,
			});
			const json = serializeSideTables(res.sideTables);
			assert(json.includes("9223372036854775807"), "the BigInt constant");
			assert(json.includes("0.5"), "the rational constant");
			assert(json.includes("(1 + 2i)"), "the complex constant");
		},
	);
});

test("nodePayload reads const values from info, not the AST", () => {
	// 01-prep/04 Task 2: `_const` / `_cconst` live in `Info`; the serializer
	// reads them from the side table — a node carrying only an info entry
	// serializes its value, and a bare AST `_const` with no info entry does not.
	const node = { kind: "BasicLit", litKind: "INT", value: "7" };
	const bare = {
		kind: "BasicLit",
		litKind: "INT",
		value: "8",
		_const: { k: "INT", v: 8n },
	};
	const program = {
		kind: "Program",
		_filename: "main.go",
		decls: [node, bare],
	};
	const info = new Info();
	info.setConst(node, { k: "INT", v: 7n });
	const doc = JSON.parse(
		serializeSideTables([
			{ pkgName: "main", parsedPrograms: [program], loweredPrograms: [], info },
		]),
	);
	assertEqual(
		doc.packages[0].parsed["main.go#2:BasicLit"].value,
		"7",
		"the info entry serializes its constant",
	);
	assertEqual(
		doc.packages[0].parsed["main.go#3:BasicLit"].value,
		undefined,
		"a bare AST `_const` with no info entry does not serialize",
	);
});

section("Info side-table core");

const ident = (name) => ({ kind: "Ident", name });
const intType = { kind: "IntType" };
const boolType = { kind: "BoolType" };
const stringType = { kind: "StringType" };

test("typeOf and setType round-trip by node identity", () => {
	const info = new Info();
	const node = ident("a");
	assertEqual(info.typeOf(node), undefined, "an unset node reads undefined");
	info.setType(node, intType);
	assert(info.typeOf(node) === intType, "the set type reads back by identity");
	assertEqual(info.typeOf(null), undefined, "a null node reads undefined");
	info.setType(null, boolType);
	assertEqual(info.types.size, 1, "setType(null) is a no-op");
});

test("cloneWithRemap remaps keys without mutating the original", () => {
	const info = new Info();
	const orig = ident("x");
	const copy = ident("x");
	const other = ident("other");
	info.setType(orig, intType);
	info.setType(other, boolType);
	const cloned = info.cloneWithRemap(new Map([[orig, copy]]));
	assert(cloned !== info, "cloneWithRemap allocates a fresh Info");
	assert(cloned.typeOf(copy) === intType, "the remapped key answers the clone");
	assert(cloned.typeOf(other) === boolType, "unseen keys copy as-is");
	assertEqual(
		info.typeOf(copy),
		undefined,
		"the original never learns the copy key",
	);
	const plain = info.cloneWithRemap();
	assert(plain.typeOf(orig) === intType, "without seen, keys copy as-is");
	cloned.setType(copy, boolType);
	assertEqual(
		info.typeOf(copy),
		undefined,
		"clone writes stay local to the clone",
	);
	assertEqual(info.typeOf(orig), intType, "the original entry is untouched");
});

test("cloneWithRemap and mergeFrom resolve AST-holding values through seen", () => {
	const info = new Info();
	const origIdent = ident("k");
	const copyIdent = ident("k");
	const origInit = { kind: "BinaryExpr", op: "+" };
	const copyInit = { kind: "BinaryExpr", op: "+" };
	const seen = new Map([
		[origIdent, copyIdent],
		[origInit, copyInit],
	]);
	info.setComplexInit(origIdent, origInit);
	info.setConst(origIdent, { k: "INT", v: 1n });
	const cloned = info.cloneWithRemap(seen);
	assert(
		cloned.complexInitOf(copyIdent) === copyInit,
		"an AST-holding value resolves to its structural clone",
	);
	assert(
		cloned.constOf(copyIdent).v === 1n,
		"a plain constant value stays by reference",
	);
	assertEqual(
		info.complexInitOf(origIdent),
		origInit,
		"the original entry keeps its own value",
	);
	const merged = new Info();
	merged.mergeFrom(info, seen);
	assert(
		merged.complexInitOf(copyIdent) === copyInit,
		"mergeFrom resolves AST-holding values through seen too",
	);
	assertEqual(merged.constOf(copyIdent).v, 1n, "mergeFrom keeps plain values");
});

test("mergeFrom copies into this, leaves other alone, and survives self-merge", () => {
	const a = new Info();
	const b = new Info();
	const n1 = ident("n1");
	const n2 = ident("n2");
	a.setType(n1, intType);
	b.setType(n2, boolType);
	b.mergeFrom(a);
	assert(b.typeOf(n1) === intType, "the merged entry lands in this");
	assertEqual(a.typeOf(n2), undefined, "merge never writes into other");
	a.setType(n2, stringType);
	b.mergeFrom(a);
	assert(b.typeOf(n2) === stringType, "on collision the merged entry wins");
	const remapped = ident("remapped");
	const c = new Info();
	c.mergeFrom(a, new Map([[n1, remapped]]));
	assert(c.typeOf(remapped) === intType, "seen replaces the key");
	assertEqual(c.typeOf(n1), undefined, "a seen key is remapped, not added");
	a.mergeFrom(a);
	assert(a.typeOf(n1) === intType, "self-merge keeps entries and terminates");
	const d = new Info();
	d.mergeFrom(null);
	assertEqual(d.types.size, 0, "mergeFrom(null) is a no-op");
});

test("copyNode transfers every entry from one node to another", () => {
	const info = new Info();
	const sel = ident("sel");
	const id = ident("id");
	info.setType(sel, intType);
	info.copyNode(sel, id);
	assert(info.typeOf(id) === intType, "the copy answers the new node");
	assert(info.typeOf(sel) === intType, "the source entry stays");
	info.copyNode(null, id);
	info.copyNode(sel, null);
	info.copyNode(sel, sel);
	assertEqual(info.types.size, 2, "copyNode no-ops on null and from === to");
});

test("remapInPlace adds remapped keys in place", () => {
	const info = new Info();
	const orig = ident("orig");
	const copy = ident("copy");
	const untouched = ident("untouched");
	info.setType(orig, intType);
	info.setType(untouched, boolType);
	info.remapInPlace(
		new Map([
			[orig, copy],
			[untouched, ident("elsewhere")],
		]),
	);
	assert(info.typeOf(copy) === intType, "the remapped key answers in place");
	assert(info.typeOf(orig) === intType, "the original entry is kept");
	assert(
		info.typeOf(untouched) === boolType,
		"entries outside seen are untouched",
	);
	info.remapInPlace(null);
	assertEqual(info.types.size, 4, "remapInPlace(null) is a no-op");
});

test("family maps added later participate generically", () => {
	const info = new Info();
	const node = ident("future");
	info.future = new Map();
	info.future.set(node, "value");
	const copy = ident("future-copy");
	const cloned = info.cloneWithRemap(new Map([[node, copy]]));
	assert(cloned.future.get(copy) === "value", "clone remaps the new family");
	const target = new Info();
	target.future = new Map();
	target.mergeFrom(info);
	assert(target.future.get(node) === "value", "merge copies the new family");
	const dest = ident("dest");
	info.copyNode(node, dest);
	assert(info.future.get(dest) === "value", "copyNode covers the new family");
	const fresh = ident("fresh");
	info.remapInPlace(new Map([[node, fresh]]));
	assert(
		info.future.get(fresh) === "value",
		"remapInPlace covers the new family",
	);
});

section("Info — Family 1–3 const, generic and type-ref annotation maps");

// 01-prep/04 Task 1 pins one `Map` per Family 1–3 annotation behind Go-shaped
// accessors.  Value annotations round-trip every value except `null` and
// `undefined` (writes of those delete the entry, `0` survives); boolean flags
// read `false` when unset and their setters delete on falsy writes.

const valueAccessors = [
	["setConst", "constOf"],
	["setCconst", "cconstOf"],
	["setConstInt", "constIntOf"],
	["setConstLen", "constLenOf"],
	["setTypedComplexConst", "typedComplexConstOf"],
	["setComplexInit", "complexInitOf"],
	["setComplexIncDec", "complexIncDecOf"],
	["setTypeArgs", "typeArgsOf"],
	["setGenericFnType", "genericFnTypeOf"],
	["setCoreType", "coreTypeOf"],
	["setConversionTargetType", "conversionTargetTypeOf"],
	["setConvTerms", "convTermsOf"],
	["setAssertType", "assertTypeOf"],
];

const flagAccessors = [
	["setIntConst", "isIntConst"],
	["setFloatConst", "isFloatConst"],
	["setC64Const", "isC64Const"],
	["setF32Const", "isF32Const"],
	["set64Bit", "is64Bit"],
	["setGoDest", "isGoDest"],
	["setAsComplex", "isAsComplex"],
	["setTypeRef", "isTypeRef"],
	["setTypeConversion", "isTypeConversion"],
	["setNilableUnion", "isNilableUnion"],
];

test("value accessors round-trip by node identity across Families 1–3", () => {
	const info = new Info();
	for (const [setter, getter] of valueAccessors) {
		const node = ident(`v-${getter}`);
		const value = { kind: "Marker", name: getter };
		assertEqual(
			info[getter](node),
			undefined,
			`${getter}: unset reads undefined`,
		);
		info[setter](node, value);
		assert(
			info[getter](node) === value,
			`${setter}/${getter} round-trips by identity`,
		);
		assertEqual(
			info[getter](null),
			undefined,
			`${getter}: a null node reads undefined`,
		);
		info[setter](null, value); // no-op, never throws
	}
});

test("value accessors delete on null/undefined writes and preserve 0", () => {
	const info = new Info();
	for (const [setter, getter] of valueAccessors) {
		const node = ident(`d-${getter}`);
		info[setter](node, intType);
		info[setter](node, null);
		assertEqual(
			info[getter](node),
			undefined,
			`${setter}(null) deletes the entry`,
		);
		info[setter](node, intType);
		info[setter](node, undefined);
		assertEqual(
			info[getter](node),
			undefined,
			`${setter}(undefined) deletes the entry`,
		);
	}
	const ci = ident("ci");
	info.setConstInt(ci, 0);
	assertEqual(info.constIntOf(ci), 0, "setConstInt(n, 0) preserves 0");
	const cl = ident("cl");
	info.setConstLen(cl, 0);
	assertEqual(info.constLenOf(cl), 0, "setConstLen(n, 0) preserves 0");
	const c = ident("c");
	info.setConst(c, false);
	assert(info.constOf(c) === false, "setConst(n, false) preserves false");
	info.setConst(c, null);
	assertEqual(
		info.constOf(c),
		undefined,
		"setConst(n, null) deletes the entry",
	);
});

test("flag accessors round-trip true and read false when unset", () => {
	const info = new Info();
	for (const [setter, getter] of flagAccessors) {
		const node = ident(`f-${getter}`);
		assertEqual(info[getter](node), false, `${getter}: unset reads false`);
		info[setter](node, true);
		assertEqual(
			info[getter](node),
			true,
			`${setter}/${getter} round-trips true`,
		);
		assertEqual(
			info[getter](null),
			false,
			`${getter}: a null node reads false`,
		);
		info[setter](null, true); // no-op, never throws
	}
});

test("flag accessors delete on falsy writes", () => {
	const info = new Info();
	for (const [setter, getter] of flagAccessors) {
		const node = ident(`x-${getter}`);
		info[setter](node, true);
		info[setter](node, false);
		assertEqual(
			info[getter](node),
			false,
			`${setter}(false) deletes the entry`,
		);
		info[setter](node, true);
		info[setter](node, undefined);
		assertEqual(
			info[getter](node),
			false,
			`${setter}(undefined) deletes the entry`,
		);
	}
});

test("deleteNode removes every annotation from a node", () => {
	const info = new Info();
	const gone = ident("gone");
	const kept = ident("kept");
	info.setType(gone, intType);
	info.setConst(gone, 42n);
	info.setTypeArgs(gone, [intType]);
	info.set64Bit(gone, true);
	info.setType(kept, boolType);
	info.setGoDest(kept, true);
	info.deleteNode(gone);
	assertEqual(info.typeOf(gone), undefined, "the type entry is deleted");
	assertEqual(info.constOf(gone), undefined, "the const entry is deleted");
	assertEqual(
		info.typeArgsOf(gone),
		undefined,
		"the typeArgs entry is deleted",
	);
	assertEqual(info.is64Bit(gone), false, "the flag entry is deleted");
	assert(info.typeOf(kept) === boolType, "other nodes keep their entries");
	assertEqual(info.isGoDest(kept), true, "other flags keep their entries");
	info.deleteNode(null);
	info.deleteNode(undefined); // no-ops, never throw
});

test("moveNode transfers every annotation and clears the source", () => {
	const info = new Info();
	const from = ident("from");
	const to = ident("to");
	info.setType(from, intType);
	info.setConst(from, 7n);
	info.setConversionTargetType(from, strBasic);
	info.setTypeRef(from, true);
	info.moveNode(from, to);
	assert(info.typeOf(to) === intType, "the type lands on the target");
	assertEqual(info.constOf(to), 7n, "the const lands on the target");
	assert(
		info.conversionTargetTypeOf(to) === strBasic,
		"the conversion target lands on the target",
	);
	assertEqual(info.isTypeRef(to), true, "the flag lands on the target");
	assertEqual(info.typeOf(from), undefined, "the source type is cleared");
	assertEqual(info.constOf(from), undefined, "the source const is cleared");
	assertEqual(info.isTypeRef(from), false, "the source flag is cleared");
	info.moveNode(null, to);
	info.moveNode(from, null);
	info.moveNode(to, to); // no-ops on null and from === to
	assert(info.typeOf(to) === intType, "moveNode no-ops leave entries alone");
});

test("cloneWithRemap, mergeFrom and remapInPlace cover the Family 1–3 maps", () => {
	const info = new Info();
	const orig = ident("orig");
	const copy = ident("copy");
	const args = [intType];
	info.setConst(orig, 5n);
	info.setTypeArgs(orig, args);
	info.setGoDest(orig, true);
	const cloned = info.cloneWithRemap(new Map([[orig, copy]]));
	assertEqual(cloned.constOf(copy), 5n, "the clone remaps the const map");
	assert(cloned.typeArgsOf(copy) === args, "the clone remaps the typeArgs map");
	assertEqual(cloned.isGoDest(copy), true, "the clone remaps the flag map");
	assertEqual(
		cloned.constOf(orig),
		undefined,
		"the clone never answers the original key",
	);
	const merged = new Info();
	merged.mergeFrom(info);
	assertEqual(merged.constOf(orig), 5n, "merge copies the const map");
	assertEqual(merged.isGoDest(orig), true, "merge copies the flag map");
	const fresh = ident("fresh");
	info.remapInPlace(new Map([[orig, fresh]]));
	assertEqual(info.constOf(fresh), 5n, "remapInPlace covers the const map");
	assertEqual(info.isGoDest(fresh), true, "remapInPlace covers the flag map");
});

test("cloneAstValues clones AST-holding annotation values into seen", () => {
	const info = new Info();
	const use = ident("k");
	const init = { kind: "BasicLit", litKind: "FLOAT", value: "0.5" };
	const synthetic = { kind: "AssignStmt", op: "+=", lhs: [use], rhs: [] };
	info.setComplexInit(use, init);
	info.setComplexIncDec(use, synthetic);
	info.setConst(use, 5n);

	// The AST walk clones the use site first; its clone keys the remap.
	const seen = new Map([[use, ident("k-copy")]]);
	info.cloneAstValues(cloneAst, seen);
	assert(
		seen.get(init) && seen.get(init) !== init,
		"the initializer is cloned into seen",
	);
	assert(
		seen.get(synthetic) && seen.get(synthetic) !== synthetic,
		"the synthetic is cloned into seen",
	);
	assert(
		seen.get(synthetic).lhs[0] === seen.get(use),
		"the synthetic's lhs reuses the walk's clone of the use site",
	);

	// A value already cloned by the walk is reused, never cloned twice.
	const info2 = new Info();
	const pre = { kind: "BasicLit", litKind: "INT", value: "1" };
	info2.setComplexInit(ident("x"), pre);
	const seen2 = new Map([
		[pre, { kind: "BasicLit", litKind: "INT", value: "1" }],
	]);
	const existing = seen2.get(pre);
	info2.cloneAstValues(cloneAst, seen2);
	assert(seen2.get(pre) === existing, "an existing clone is reused");

	// The merge resolves both values through `seen` onto the copies.
	const merged = new Info();
	merged.mergeFrom(info, seen);
	assert(
		merged.complexInitOf(seen.get(use)) === seen.get(init),
		"merge answers the clone's initializer",
	);
	assert(
		merged.complexIncDecOf(seen.get(use)) === seen.get(synthetic),
		"merge answers the clone's synthetic",
	);

	info.cloneAstValues(cloneAst, null); // no-op, never throws
});

section("Info — Family 4–6 resolution, call and forwarding annotation maps");

// 01-prep/05 Task 1 pins one `Map` per Family 4–6 annotation behind Go-shaped
// accessors.  Value annotations round-trip every value except `null` and
// `undefined` (writes of those delete the entry, `0` survives — the binding
// IDs `_decl` and `_recvDecl` can legitimately be `0`); boolean flags read
// `false` when unset and their setters delete on falsy writes; the tri-state
// `hasDefer` keeps `false` distinct from unset `undefined`.

const valueAccessors46 = [
	["setDecl", "declOf"],
	["setDecls", "declsOf"],
	["setRecvDecl", "recvDeclOf"],
	["setResolvedName", "resolvedNameOf"],
	["setStdName", "stdNameOf"],
	["setBuiltinName", "builtinNameOf"],
	["setMethodExprRecv", "methodExprRecvOf"],
	["setFwdArgs", "fwdArgsOf"],
	["setFwdIface", "fwdIfaceOf"],
	["setNative", "nativeOf"],
];

const flagAccessors46 = [
	["setImportedVar", "isImportedVar"],
	["setImportBound", "isImportBound"],
	["setBoxedImport", "isBoxedImport"],
	["setBoundLocal", "isBoundLocal"],
	["setNamespace", "isNamespace"],
	["setNamesDeclType", "namesDeclType"],
	["setNamesTypeParam", "namesTypeParam"],
	["setShadowsGlobal", "shadowsGlobal"],
	["setMethodValue", "isMethodValue"],
	["setMethodExpr", "isMethodExpr"],
	["setDerefRecv", "isDerefRecv"],
	["setMultiForward", "isMultiForward"],
];

test("Family 4–6 value accessors round-trip by node identity", () => {
	const info = new Info();
	for (const [setter, getter] of valueAccessors46) {
		const node = ident(`v-${getter}`);
		const value = { kind: "Marker", name: getter };
		assertEqual(
			info[getter](node),
			undefined,
			`${getter}: unset reads undefined`,
		);
		info[setter](node, value);
		assert(
			info[getter](node) === value,
			`${setter}/${getter} round-trips by identity`,
		);
		assertEqual(
			info[getter](null),
			undefined,
			`${getter}: a null node reads undefined`,
		);
		info[setter](null, value); // no-op, never throws
	}
});

test("Family 4–6 value accessors delete on null/undefined writes and preserve 0", () => {
	const info = new Info();
	for (const [setter, getter] of valueAccessors46) {
		const node = ident(`d-${getter}`);
		info[setter](node, intType);
		info[setter](node, null);
		assertEqual(
			info[getter](node),
			undefined,
			`${setter}(null) deletes the entry`,
		);
		info[setter](node, intType);
		info[setter](node, undefined);
		assertEqual(
			info[getter](node),
			undefined,
			`${setter}(undefined) deletes the entry`,
		);
	}
	const d = ident("decl-id");
	info.setDecl(d, 0);
	assertEqual(info.declOf(d), 0, "setDecl(n, 0) preserves 0");
	const r = ident("recv-decl-id");
	info.setRecvDecl(r, 0);
	assertEqual(info.recvDeclOf(r), 0, "setRecvDecl(n, 0) preserves 0");
	info.setDecl(d, null);
	info.setRecvDecl(r, null);
	assertEqual(info.declOf(d), undefined, "setDecl(n, null) deletes the entry");
	assertEqual(
		info.recvDeclOf(r),
		undefined,
		"setRecvDecl(n, null) deletes the entry",
	);
});

test("Family 4–6 flag accessors round-trip true and read false when unset", () => {
	const info = new Info();
	for (const [setter, getter] of flagAccessors46) {
		const node = ident(`f-${getter}`);
		assertEqual(info[getter](node), false, `${getter}: unset reads false`);
		info[setter](node, true);
		assertEqual(
			info[getter](node),
			true,
			`${setter}/${getter} round-trips true`,
		);
		assertEqual(
			info[getter](null),
			false,
			`${getter}: a null node reads false`,
		);
		info[setter](null, true); // no-op, never throws
	}
});

test("Family 4–6 flag accessors delete on falsy writes", () => {
	const info = new Info();
	for (const [setter, getter] of flagAccessors46) {
		const node = ident(`x-${getter}`);
		info[setter](node, true);
		info[setter](node, false);
		assertEqual(
			info[getter](node),
			false,
			`${setter}(false) deletes the entry`,
		);
		info[setter](node, true);
		info[setter](node, undefined);
		assertEqual(
			info[getter](node),
			false,
			`${setter}(undefined) deletes the entry`,
		);
	}
});

test("hasDeferOf keeps true, false and unset distinct", () => {
	const info = new Info();
	const body = ident("defer-body");
	assertEqual(info.hasDeferOf(body), undefined, "unset reads undefined");
	info.setHasDefer(body, true);
	assertEqual(info.hasDeferOf(body), true, "true round-trips");
	info.setHasDefer(body, false);
	assertEqual(
		info.hasDeferOf(body),
		false,
		"false is stored, distinct from unset undefined",
	);
	info.setHasDefer(body, true);
	info.setHasDefer(body, null);
	assertEqual(
		info.hasDeferOf(body),
		undefined,
		"setHasDefer(n, null) deletes the entry",
	);
	info.setHasDefer(body, false);
	info.setHasDefer(body, undefined);
	assertEqual(
		info.hasDeferOf(body),
		undefined,
		"setHasDefer(n, undefined) deletes the entry",
	);
	assertEqual(info.hasDeferOf(null), undefined, "a null node reads undefined");
	info.setHasDefer(null, true); // no-op, never throws
});

test("cloneWithRemap and mergeFrom cover the Family 4–6 maps", () => {
	const info = new Info();
	const orig = ident("orig");
	const copy = ident("copy");
	info.setDecl(orig, 3);
	info.setStdName(orig, "Compare$$cmp");
	info.setImportedVar(orig, true);
	info.setHasDefer(orig, false);
	const cloned = info.cloneWithRemap(new Map([[orig, copy]]));
	assertEqual(cloned.declOf(copy), 3, "the clone remaps the decls map");
	assertEqual(
		cloned.stdNameOf(copy),
		"Compare$$cmp",
		"the clone remaps the stdNames map",
	);
	assertEqual(
		cloned.isImportedVar(copy),
		true,
		"the clone remaps the importedVars flag map",
	);
	assertEqual(
		cloned.hasDeferOf(copy),
		false,
		"the clone remaps the hasDefers tri-state map",
	);
	assertEqual(
		cloned.declOf(orig),
		undefined,
		"the clone never answers the original key",
	);
	const merged = new Info();
	merged.mergeFrom(info);
	assertEqual(merged.declOf(orig), 3, "merge copies the decls map");
	assertEqual(merged.isImportedVar(orig), true, "merge copies the flag map");
	assertEqual(merged.hasDeferOf(orig), false, "merge copies the tri-state map");
	const fresh = ident("fresh");
	info.remapInPlace(new Map([[orig, fresh]]));
	assertEqual(info.declOf(fresh), 3, "remapInPlace covers the decls map");
	assertEqual(
		info.hasDeferOf(fresh),
		false,
		"remapInPlace covers the tri-state map",
	);
});

section("link seams — copyLinkPrograms, mergeFrom and identFromSelector");

// The link copies every unit's programs with a per-unit `seen` and merges the
// units' `Info` tables through it, so the merged table answers the link copies
// while each unit's own table keeps answering its originals.
test("copyLinkPrograms threads seen and mergeFrom answers the link copies", () => {
	const info = new Info();
	const decl = {
		kind: "FuncDecl",
		name: "f",
		body: { kind: "BlockStmt", stmts: [] },
	};
	info.setType(decl, intType);
	info.setType(decl.body, boolType);
	const stray = ident("stray");
	info.setType(stray, stringType);
	const program = { kind: "Program", pkg: { name: "main" }, decls: [decl] };
	const seen = new Map();
	const copies = copyLinkPrograms([program], new Set(), false, null, seen);
	assert(copies[0] !== program, "the link copy is a fresh program");
	assert(copies[0].decls[0] !== decl, "the link copy is a fresh decl");
	const merged = new Info();
	merged.mergeFrom(info, seen);
	assertEqual(
		merged.typeOf(copies[0].decls[0]),
		intType,
		"the merged table answers the decl clone",
	);
	assertEqual(
		merged.typeOf(copies[0].decls[0].body),
		boolType,
		"the merged table answers nested clones",
	);
	assertEqual(info.typeOf(decl), intType, "the unit table keeps its originals");
	assertEqual(
		merged.typeOf(stray),
		stringType,
		"mergeFrom copies entries as-is when seen does not remap them",
	);
});

test("copyLinkPrograms remaps lazily checked stdlib decls through mergeFrom", () => {
	const info = new Info();
	const stored = {
		kind: "FuncDecl",
		name: "f",
		body: { kind: "BlockStmt", stmts: [] },
	};
	const checked = {
		kind: "FuncDecl",
		name: "f$$pkg",
		body: { kind: "BlockStmt", stmts: [] },
	};
	stored._checked = () => checked;
	info.setType(stored, intType);
	info.setType(checked.body, boolType);
	const program = { kind: "Program", pkg: { name: "stdlib" }, decls: [stored] };
	const seen = new Map();
	const copies = copyLinkPrograms(
		[program],
		new Set([stored]),
		true,
		null,
		seen,
	);
	assertEqual(
		copies[0].decls[0].body, // the clone of the checked body
		seen.get(checked.body),
		"the checked body is cloned through the per-unit seen",
	);
	const merged = new Info();
	merged.mergeFrom(info, seen);
	assertEqual(
		merged.typeOf(copies[0].decls[0].body),
		boolType,
		"the merged table answers the checked body's clone",
	);
	assertEqual(
		info.typeOf(stored),
		intType,
		"the unit table keeps its original",
	);
});

test("mergeFrom across two units keeps each unit's clones answerable", () => {
	const u1Decl = { kind: "FuncDecl", name: "a" };
	const u2Decl = { kind: "FuncDecl", name: "b" };
	const u1Info = new Info();
	const u2Info = new Info();
	u1Info.setType(u1Decl, intType);
	u2Info.setType(u2Decl, boolType);
	const u1Seen = new Map();
	const u2Seen = new Map();
	const u1Copies = copyLinkPrograms(
		[{ kind: "Program", pkg: { name: "a" }, decls: [u1Decl] }],
		new Set(),
		false,
		null,
		u1Seen,
	);
	const u2Copies = copyLinkPrograms(
		[{ kind: "Program", pkg: { name: "b" }, decls: [u2Decl] }],
		new Set(),
		false,
		null,
		u2Seen,
	);
	const merged = new Info();
	merged.mergeFrom(u1Info, u1Seen);
	merged.mergeFrom(u2Info, u2Seen);
	assertEqual(
		merged.typeOf(u1Copies[0].decls[0]),
		intType,
		"unit 1's clone answers after the merge",
	);
	assertEqual(
		merged.typeOf(u2Copies[0].decls[0]),
		boolType,
		"unit 2's clone answers after the merge",
	);
	assertEqual(u1Info.typeOf(u2Decl), undefined, "unit tables never cross");
});

test("dequalifyBundledRefs preserves Info entries on the replacement Ident", () => {
	const info = new Info();
	const sel = {
		kind: "SelectorExpr",
		expr: { kind: "Ident", name: "pkg" },
		field: "Two",
		_type: intType,
	};
	info.setType(sel, intType);
	const call = { kind: "CallExpr", func: sel, args: [] };
	const out = dequalifyBundledRefs(call, new Set(["pkg"]), info);
	assertEqual(out.func.kind, "Ident", "the selector becomes an Ident");
	assertEqual(out.func.name, "Two", "the Ident keeps the field name");
	assert(info.typeOf(out.func) === intType, "the Ident answers the type");
	assert(info.typeOf(sel) === intType, "the selector's entry stays");
	// Without an info the rewrite still works (the seam is optional).
	const bare = { kind: "CallExpr", func: { ...sel }, args: [] };
	const bareOut = dequalifyBundledRefs(bare, new Set(["pkg"]));
	assertEqual(bareOut.func.kind, "Ident", "no info, same rewrite");
});

test("lowerStdlibRefs preserves Info entries on the replacement Ident", () => {
	const info = new Info();
	const sel = {
		kind: "SelectorExpr",
		expr: { kind: "Ident", name: "cmp" },
		field: "Compare",
		_stdName: "Compare$$cmp",
		_type: intType,
	};
	info.setType(sel, intType);
	info.setStdName(sel, "Compare$$cmp");
	const call = { kind: "CallExpr", func: sel, args: [] };
	lowerStdlibRefs(call, info);
	assertEqual(call.func.kind, "Ident", "the selector becomes an Ident");
	assertEqual(
		call.func.name,
		"Compare$$cmp",
		"the Ident takes the mangled name",
	);
	assert(info.typeOf(call.func) === intType, "the Ident answers the type");
	assert(info.typeOf(sel) === intType, "the selector's entry stays");
});

section("JS codegen derivation links and the non-mutating type adapter");

// Code generation copies nodes (`_patched`, `_derive`) without ever writing
// the AST; every copy records its origin in `_derivedFrom` so a read of the
// copy can answer from the checker's `Info` (through the chain) or from the
// codegen-local `_localTypes` override, and no write ever lands in the cached
// `PackageCache` `unit.info`.
test("_patched records the derivation link only when it copies", () => {
	const gen = new CodeGen();
	const node = ident("a");
	assert(
		gen._patched(node, { name: "a" }) === node,
		"no changed prop, no copy",
	);
	const copy = gen._patched(node, { name: "b" });
	assert(copy !== node, "a changed prop allocates a copy");
	assert(
		gen._derivedFrom.get(copy) === node,
		"the copy records the node it was copied from",
	);
	assertEqual(
		gen._derivedFrom.get(node),
		undefined,
		"the original itself carries no link",
	);
});

test("_renameDefineNode routes renamed LHS Idents through _patched", () => {
	const gen = new CodeGen();
	// A class binding renames `Foo` to `Foo$`, so the LHS ident changes.
	gen._classBindings.add("Foo");
	const lhs = ident("Foo");
	const node = { kind: "DefineStmt", lhs: [lhs], rhs: [ident("x")] };
	const renamed = gen._renameDefineNode(node);
	assert(renamed !== node, "the DefineStmt is copied");
	const newLhs = renamed.lhs[0];
	assertEqual(newLhs.name, "Foo$", "the LHS ident takes the binding name");
	assert(newLhs !== lhs, "the renamed LHS ident is a copy");
	assert(
		gen._derivedFrom.get(newLhs) === lhs,
		"the renamed LHS keeps its derivation link",
	);
	assertEqual(
		gen._infoNode(newLhs),
		lhs,
		"_infoNode walks the derivation chain to the root",
	);
	// A LHS whose name does not change stays the same node, unlinked.
	const plain = ident("keep");
	const kept = gen._renameDefineNode({
		kind: "DefineStmt",
		lhs: [plain],
		rhs: [ident("y")],
	});
	assertEqual(kept.lhs[0], plain, "an unchanged LHS ident is not copied");
	assertEqual(
		gen._derivedFrom.get(plain),
		undefined,
		"an unchanged LHS ident carries no link",
	);
});

test("_typeOf reads local overrides, then the derivation chain into the checker info", () => {
	const info = new Info();
	const gen = new CodeGen(null, new Map(), new Set(), { info });
	const root = ident("a");
	info.setType(root, intType);
	const copy = gen._patched(root, { name: "b" });
	assertEqual(
		gen._typeOf(copy),
		intType,
		"a derived copy reads through the chain",
	);
	gen._localTypes.set(copy, boolType);
	assertEqual(gen._typeOf(copy), boolType, "the local override wins");
	assertEqual(
		info.typeOf(copy),
		undefined,
		"the override never lands in the checker info",
	);
	const bare = ident("c");
	bare._type = stringType;
	assertEqual(
		gen._typeOf(bare),
		undefined,
		"a node._type annotation alone is not read",
	);
	assertEqual(
		gen._typeOf(ident("d")),
		undefined,
		"nothing at all reads undefined",
	);
});

test("_typeInfo is a non-mutating adapter over the checker info", () => {
	const info = new Info();
	const gen = new CodeGen(null, new Map(), new Set(), { info });
	const root = ident("a");
	info.setType(root, intType);
	assertEqual(
		gen._typeInfo.typeOf(root),
		intType,
		"reads answer from the checker info",
	);
	const copy = gen._patched(root, { name: "b" });
	assertEqual(
		gen._typeInfo.typeOf(copy),
		intType,
		"derived copies read through the chain",
	);
	const result = gen._typeInfo.setType(copy, boolType);
	assert(result === copy, "setType returns the node");
	assertEqual(gen._typeInfo.typeOf(copy), boolType, "the local override wins");
	assertEqual(
		info.typeOf(copy),
		undefined,
		"writes never mutate the checker info",
	);
	assertEqual(
		info.types.size,
		1,
		"the checker info keeps only its original entry",
	);
});

test("_typeOf honors intermediate _localTypes overrides on chained derivations", () => {
	const info = new Info();
	const gen = new CodeGen(null, new Map(), new Set(), { info });
	const ptrType = { kind: "pointer", base: intType };
	const root = ident("a");
	info.setType(root, ptrType);
	const copy1 = gen._derive(root, { _type: intType });
	gen._typeInfo.setType(copy1, intType);
	const copy2 = gen._derive(copy1, { extra: 1 });
	const copy3 = gen._patched(copy2, { name: "a$" });
	assertEqual(
		gen._typeInfo.typeOf(copy2),
		intType,
		"a derived copy reads the intermediate _localTypes override",
	);
	assertEqual(
		gen._typeInfo.typeOf(copy3),
		intType,
		"a patched copy over a derived copy still reads the intermediate override",
	);
	gen._typeInfo.setType(copy2, boolType);
	assertEqual(
		gen._typeInfo.typeOf(copy3),
		boolType,
		"the nearer intermediate override wins",
	);
	assertEqual(
		gen._typeInfo.typeOf(copy1),
		intType,
		"parent override is unchanged",
	);
	assertEqual(
		info.typeOf(root),
		ptrType,
		"checker info keeps the original pointer type",
	);
});

test("_typeInfo.setType and typeOf no-op on null/undefined without throwing", () => {
	const info = new Info();
	const gen = new CodeGen(null, new Map(), new Set(), { info });
	assertEqual(gen._typeInfo.setType(null, intType), null);
	assertEqual(gen._typeInfo.setType(undefined, intType), undefined);
	assertEqual(gen._typeInfo.typeOf(null), undefined);
	assertEqual(gen._typeInfo.typeOf(undefined), undefined);
});

section("keepSideTables — synthetic node info registration");

function collectTypedNodesMissingInfo(root, info) {
	const missing = [];
	const seen = new Set();
	const walk = (n) => {
		if (!n || typeof n !== "object" || seen.has(n)) return;
		seen.add(n);
		if (Array.isArray(n)) {
			for (const item of n) walk(item);
			return;
		}
		if (n.kind && n._type !== undefined && info.typeOf(n) === undefined)
			missing.push(n);
		for (const [k, v] of Object.entries(n)) if (!k.startsWith("_")) walk(v);
	};
	walk(root);
	return missing;
}

test("WASM desugarMethodExprs and desugarVariadics register synthetic nodes in info", () => {
	const src = `package main

type MyBool bool
type S struct{ X int }
type I interface{ Val() }

func (s S) Val() {}
func (s *S) PtrVal() {}
func (s S) Check(b MyBool) {}
func add(xs ...int) int { return len(xs) }

//export run
func run(x, y int) int {
	var s S
	p := &s
	var iface I = s
	mv1 := s.Val
	mv2 := s.PtrVal
	mv3 := p.Val
	mv4 := iface.Val
	me := S.Val
	mv1()
	mv2()
	mv3()
	mv4()
	me(s)
	defer (*S).Val(nil)
	defer S.Check(s, x == y)
	defer add(1, 2, 3)
	defer add()
	return add(1, 2) + add()
}
`;
	const res = compileWasm(src, { keepSideTables: true });
	assertEqual(res.errors?.length ?? 0, 0, "compiles cleanly");
	const entry = res.sideTables[0];
	const missing = collectTypedNodesMissingInfo(
		entry.loweredPrograms,
		entry.info,
	);
	assertEqual(
		missing.length,
		0,
		`every typed lowered node is registered in info (missing: ${missing.map((n) => n.kind).join(",")})`,
	);

	// Capture types for method values (`recv$*`) and variadic defers (`__defarg$*`)
	// are preserved because `lower()` sees their types through `info`.
	const runDecl = entry.loweredPrograms[0].decls.find((d) => d.name === "run");
	const cap = entry.lowerResult.captures.get(runDecl);
	const allCapNames = new Set();
	for (const m of cap.captureTypes.values())
		for (const k of m.keys()) allCapNames.add(k);
	assert(
		allCapNames.has("recv$0"),
		"method value receiver capture type is recorded",
	);
	assert(
		[...allCapNames].some((k) => k.startsWith("__defarg$")),
		"variadic defer temp capture type is recorded",
	);
	// `defer S.Check(s, x == y)` hoists `x == y` as a `VarDecl` typed `MyBool`.
	const hasMyBoolVarDecl = runDecl.body.stmts.some(
		(st) =>
			st.kind === "VarDecl" && st.decls?.some((d) => d.type?.name === "MyBool"),
	);
	assert(
		hasMyBoolVarDecl,
		"method-expr defer hoists comparison with defined bool param via VarDecl",
	);
});

test("WASM defer (*S).Val(nil) panics with a recoverable nil-pointer dereference", () => {
	const src = `package main

type S struct{ X int }

var out int

func (s S) Val() { out = s.X }

//export run
func run() int {
	recovered := 0
	func() {
		defer func() {
			if recover() != nil {
				recovered = 1
			}
		}()
		defer (*S).Val(nil)
	}()
	return recovered
}
`;
	const { wasm, stringTable, errors } = compileWasm(src);
	assertEqual(errors?.length ?? 0, 0, "compiles cleanly");
	const { exports } = runWasm(wasm, { stringTable });
	assertEqual(exports.run(), 1n, "nil-receiver panic is caught by recover()");
});

test("WASM defer S.Check(s, x == y) with defined bool parameter runs cleanly", () => {
	const src = `package main

type MyBool bool
type S struct{}

var got int

func (S) Check(b MyBool) {
	if b {
		got = 1
	}
}

//export run
func run() int {
	var s S
	x, y := 1, 1
	func() {
		defer S.Check(s, x == y)
	}()
	return got
}
`;
	const { wasm, stringTable, errors } = compileWasm(src);
	assertEqual(errors?.length ?? 0, 0, "compiles cleanly");
	const { exports } = runWasm(wasm, { stringTable });
	assertEqual(exports.run(), 1n, "defined bool defer executes with true");
});

test("normalizeDefers registers spread-copied innerCall in lowered info (JS and WASM)", () => {
	const src = `package main

func ping(x int) int { return x }

//export run
func run() int {
	defer ping(1)
	return 0
}
`;
	withTempDir({ "main.go": src }, (dir) => {
		const jsRes = compileFiles([join(dir, "main.go")], {
			outputDir: dir,
			keepSideTables: true,
		});
		const jsEntry = jsRes.sideTables.at(-1);
		const jsMissing = collectTypedNodesMissingInfo(
			jsEntry.loweredPrograms,
			jsEntry.info,
		);
		assertEqual(
			jsMissing.length,
			0,
			`JS lowered defer nodes are all in info (missing: ${jsMissing.map((n) => n.kind).join(",")})`,
		);
	});
	const wasmRes = compileWasm(src, { keepSideTables: true });
	const wasmEntry = wasmRes.sideTables[0];
	const wasmMissing = collectTypedNodesMissingInfo(
		wasmEntry.loweredPrograms,
		wasmEntry.info,
	);
	assertEqual(
		wasmMissing.length,
		0,
		`WASM lowered defer nodes are all in info (missing: ${wasmMissing.map((n) => n.kind).join(",")})`,
	);
});

section(
	"monomorphisation seeds forwarder signatures into the monoChecker info",
);

// A built-in member's forwarder (`lowerBuiltinValues`) carries its resolved
// signature; monomorphisation clones it into every generic instance and keeps
// the uncloned ones as they are.  The fresh monoChecker's `Info` starts empty,
// so both kinds are seeded before the re-check answers them.
test("monomorphise seeds cloned and uncloned forwarders into monoChecker.info", () => {
	const src = `package main

func Id[T any](x T) {}

func main() { Id(1) }
`;
	const ast = new Parser(
		new Lexer(src, "main.go").tokenize(),
		"main.go",
		src,
	).parse();
	const checker = new TypeChecker();
	checker.target = "wasm";
	checker.pkgName = "main";
	assertEqual(checker.check(ast).length, 0, "the program type-checks");

	// The signature a forwarder carries: resolved types, never type nodes.
	const sig = {
		kind: "func",
		params: [],
		returns: [{ kind: "basic", name: "void" }],
	};
	const makeFwd = () => ({
		kind: "FuncLit",
		params: [],
		returnType: null,
		body: { kind: "Block", stmts: [] },
		_type: sig,
		_forwarder: true,
	});
	// `f := <forwarder>; f()` keeps the forwarder used, as lowering leaves it.
	const bind = (decl, name, fwd) => {
		const ident_ = { kind: "Ident", name };
		decl.body.stmts.unshift(
			{ kind: "DefineStmt", lhs: [ident_], rhs: [fwd] },
			{ kind: "ExprStmt", expr: { kind: "CallExpr", func: ident_, args: [] } },
		);
	};
	const inGeneric = makeFwd();
	const inPlain = makeFwd();
	bind(
		ast.decls.find((d) => d.name === "Id"),
		"f",
		inGeneric,
	);
	bind(
		ast.decls.find((d) => d.name === "main"),
		"g",
		inPlain,
	);
	checker.info.setType(inGeneric, sig);
	checker.info.setType(inPlain, sig);

	const mono = monomorphise([ast], checker, checker.info);
	assertEqual(
		mono.checker.errors?.length ?? 0,
		0,
		"the monomorphised programs re-check cleanly",
	);

	const forwards = [];
	const walk = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(walk);
		if (n.kind === "FuncLit" && n._forwarder) forwards.push(n);
		for (const [k, v] of Object.entries(n)) if (!k.startsWith("_")) walk(v);
	};
	for (const p of mono.programs) for (const d of p.decls ?? []) walk(d);

	assert(
		forwards.includes(inPlain),
		"the forwarder outside the generic body stays as it is",
	);
	const cloned = forwards.find((f) => f !== inPlain);
	assert(
		cloned,
		"the forwarder inside the generic body is cloned into the instance",
	);
	for (const f of forwards)
		assertEqual(
			mono.checker.info.typeOf(f),
			sig,
			"every forwarder answers its signature from monoChecker.info",
		);
});

section("keepSideTables — WASM prescan panic and print helpers");

test("compileWasm with keepSideTables matches plain bytes for panic and interface print forms", () => {
	const cases = [
		[
			"panic-int",
			"//gofront:target wasm\npackage main\nfunc Run() int { panic(42); return 1 }\n",
		],
		[
			"panic-struct",
			"//gofront:target wasm\npackage main\ntype S struct { A int }\nfunc Run() int { panic(S{A: 7}); return 1 }\n",
		],
		[
			"panic-named-string",
			'//gofront:target wasm\npackage main\ntype Tag string\nfunc Run() { panic(Tag("hi")) }\n',
		],
		[
			"panic-error",
			'//gofront:target wasm\npackage main\ntype E struct{}\nfunc (E) Error() string { return "e" }\nfunc Run() { var e error = E{}; panic(e) }\n',
		],
		[
			"println-iface",
			"//gofront:target wasm\npackage main\nfunc Run() { var a any = 42; println(a) }\n",
		],
		[
			"print-iface",
			"//gofront:target wasm\npackage main\nfunc Run() { var a any = 42; print(a) }\n",
		],
		[
			"panic-nil",
			"//gofront:target wasm\npackage main\nfunc Run() { panic(nil) }\n",
		],
		[
			"panic-iface",
			"//gofront:target wasm\npackage main\nfunc Run() { var a any; panic(a) }\n",
		],
		[
			"defer-panic-and-print",
			"//gofront:target wasm\npackage main\nfunc Run() { var a any = 7; defer println(a); defer panic(nil); defer panic(42) }\n",
		],
		[
			"panic-plain-string-control",
			'//gofront:target wasm\npackage main\nfunc Run() { panic("plain") }\n',
		],
		[
			"shadowed-builtins-control",
			"//gofront:target wasm\npackage main\nfunc panic(x int) int { return x }\nfunc println(x any) {}\nfunc Run() int { var a any = 1; println(a); return panic(2) }\n",
		],
	];

	for (const [name, src] of cases) {
		for (const boundary of [true, false]) {
			const plain = compileWasm(src, { keepSideTables: false, boundary });
			const kept = compileWasm(src, { keepSideTables: true, boundary });
			assert(
				plain.wasm instanceof Uint8Array,
				`${name} (boundary=${boundary}) plain compiled`,
			);
			assert(
				kept.wasm instanceof Uint8Array,
				`${name} (boundary=${boundary}) keepSideTables compiled`,
			);
			assertEqual(
				Buffer.from(kept.wasm).toString("hex"),
				Buffer.from(plain.wasm).toString("hex"),
				`${name} (boundary=${boundary}) keepSideTables is byte-identical to plain`,
			);
			assertEqual(
				kept.facade,
				plain.facade,
				`${name} (boundary=${boundary}) boundary facade matches plain`,
			);
		}
	}
});

test("panicsWithNil and hasPanicNilUsage prefer passed info over checker.info and fall back when omitted", () => {
	const src = "package main\nfunc Run() { var a any; panic(a) }\n";
	const ast = new Parser(
		new Lexer(src, "main.go").tokenize(),
		"main.go",
		src,
	).parse();
	const checker = new TypeChecker();
	checker.target = "wasm";
	checker.pkgName = "main";
	assertEqual(checker.check(ast).length, 0, "program type-checks");

	const seen = new Map();
	const cloned = cloneAst(ast, {}, seen);
	const remappedInfo = checker.info.cloneWithRemap(seen);
	const origCall = ast.decls[0].body.stmts[1].expr;
	const clonedCall = cloned.decls[0].body.stmts[1].expr;

	assertEqual(
		panicsWithNil(clonedCall, checker, remappedInfo),
		true,
		"panicsWithNil reads remapped info for cloned call",
	);
	assertEqual(
		hasPanicNilUsage([cloned], checker, remappedInfo),
		true,
		"hasPanicNilUsage reads remapped info for cloned program",
	);
	assertEqual(
		panicsWithNil(origCall, checker),
		true,
		"panicsWithNil falls back to checker.info when info is omitted",
	);
	assertEqual(
		hasPanicNilUsage([ast], checker),
		true,
		"hasPanicNilUsage falls back to checker.info when info is omitted",
	);
});
