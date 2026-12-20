// test/unit/language/parity-matrix.test.js
// Conformance and parity matrix generated from docs/language-support.md and
// docs/go-compatibility.md. Walks the Core language, Types, Control flow and
// Expressions tables, compiling and running each fixture as a `both` package,
// and the "What's not implemented" table, checking each row's diagnostic.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CompileError } from "../../../src/compiler.js";
import { ParseError } from "../../../src/parser/index.js";
import {
	assertEqual,
	assertProgramOutput,
	compile,
	compileHybrid,
	compileWasm,
	section,
	test,
} from "../helpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The tracked table sections. Every row must carry a `fixture:` or
// `no-fixture:` annotation; an unannotated row fails the file. `target` is
// the package target the first compile of a diagnostic fixture uses (`null`
// leaves the source's own target); the go-compatibility rows assert on
// `both` packages because the `time.Sleep` row is about `wasm`/`both`
// packages, where `time.Sleep` is js-only.
const SOURCES = [
	{
		doc: "docs/language-support.md",
		startMarker: "### Core language",
		endMarker: "### Standard library shims",
		target: null,
	},
	{
		doc: "docs/go-compatibility.md",
		startMarker: "### What's not implemented",
		endMarker: "### Standard library boundaries",
		target: "both",
	},
];

const parsedRows = [];
const skippedRows = [];

for (const source of SOURCES) {
	const docPath = path.resolve(__dirname, "../../../", source.doc);
	const docContent = fs.readFileSync(docPath, "utf8");
	const startIndex = docContent.indexOf(source.startMarker);
	const endIndex = docContent.indexOf(source.endMarker);
	if (startIndex === -1 || endIndex === -1) {
		throw new Error(`Could not find parity matrix tables in ${source.doc}`);
	}

	const lines = docContent.slice(startIndex, endIndex).split("\n");
	let currentTable = "";

	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith("### ")) {
			currentTable = trimmed.slice(4).trim();
			continue;
		}
		if (!trimmed.startsWith("|") || trimmed.includes("|---|")) {
			continue;
		}
		if (trimmed.toLowerCase().startsWith("| feature |")) continue;
		// The fixture payload may contain `|` (e.g. `||`), so the cells are
		// everything before the annotation comment; the annotation sits in the
		// last cell.
		const match = trimmed.match(
			/^\|\s*(.*?)\s*<!--\s*(fixture|no-fixture):\s*(.*?)\s*-->\s*\|$/,
		);
		if (!match) {
			throw new Error(`Unannotated row in ${currentTable}: ${trimmed}`);
		}
		const cells = match[1].split("|").map((cell) => cell.trim());
		if (!cells[0]) {
			throw new Error(
				`Row without a feature cell in ${currentTable}: ${trimmed}`,
			);
		}
		const [, , kind, rawPayload] = match;
		parsedRows.push({
			table: currentTable,
			feature: cells[0],
			target: source.target,
			kind,
			payload: rawPayload.trim(),
		});
	}
}

// Text of the errors a compile reports. `compileWasm` parses before it
// compiles, so a parse error reaches it as a throw: a user diagnostic
// (`ParseError`, `CompileError`) is the fixture's result, and anything else
// is a compiler crash that fails the test.
function compileErrors(compile) {
	try {
		const res = compile();
		return (res.errors ?? []).map((e) => e.message).join("\n");
	} catch (e) {
		if (e instanceof ParseError || e instanceof CompileError) return e.message;
		throw e;
	}
}

// Group rows by table for section headers
const tables = new Map();
for (const row of parsedRows) {
	if (!tables.has(row.table)) tables.set(row.table, []);
	tables.get(row.table).push(row);
}

for (const [tableName, rows] of tables) {
	section(`Parity Matrix — ${tableName}`);

	for (const row of rows) {
		if (row.kind === "no-fixture") {
			skippedRows.push({
				feature: row.feature,
				table: row.table,
				reason: row.payload || "no-fixture",
			});
			continue;
		}

		let payload = row.payload;
		let isPending = false;
		let pendingReason = "";

		if (payload.startsWith("pending:")) {
			isPending = true;
			const parts = payload.slice("pending:".length).split("|");
			pendingReason = parts[0].trim();
			payload = parts.slice(1).join("|").trim();
		}

		let isDiagnostic = false;
		let expectedDiag = "";
		let code = payload;

		if (code.startsWith("diagnostic:")) {
			isDiagnostic = true;
			const parts = code.slice("diagnostic:".length).split("=>");
			expectedDiag = parts[0].trim();
			code = parts.slice(1).join("=>").trim();
		}

		if (isPending) {
			skippedRows.push({
				feature: row.feature,
				table: row.table,
				reason: `pending (${pendingReason})`,
			});
			if (process.env.TEST_PENDING === "1") {
				test(`[PENDING] ${row.feature}`, () => {
					if (isDiagnostic) {
						const jsErrors = compileErrors(() =>
							compile(code, {
								strict: true,
								...(row.target ? { target: row.target } : {}),
							}),
						);
						const wasmErrors = compileErrors(() => compileWasm(code));
						if (
							!jsErrors.includes(expectedDiag) ||
							!wasmErrors.includes(expectedDiag)
						) {
							throw new Error(
								`Expected diagnostic "${expectedDiag}"\nJS: ${jsErrors}\nWASM: ${wasmErrors}`,
							);
						}
					} else {
						const h = compileHybrid(code);
						h.run("Main");
					}
				});
			}
			continue;
		}

		test(row.feature, () => {
			if (isDiagnostic) {
				const jsErrors = compileErrors(() =>
					compile(code, {
						strict: true,
						...(row.target ? { target: row.target } : {}),
					}),
				);
				const wasmErrors = compileErrors(() => compileWasm(code));
				if (!jsErrors.includes(expectedDiag)) {
					throw new Error(
						`JS did not produce expected diagnostic "${expectedDiag}": ${jsErrors}`,
					);
				}
				if (!wasmErrors.includes(expectedDiag)) {
					throw new Error(
						`WASM did not produce expected diagnostic "${expectedDiag}": ${wasmErrors}`,
					);
				}
				return;
			}

			const h = compileHybrid(code);
			const res = h.run("Main");
			if (res?.jsRes !== undefined && res?.wasmRes !== undefined) {
				assertEqual(
					BigInt(res.jsRes),
					BigInt(res.wasmRes),
					`Return value parity mismatch in ${row.feature}`,
				);
			}
		});
	}
}

section("Parity Matrix — Dynamic types");

test("assertions from named types to predeclared types fail like Go", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type L string
type N int
type F float64
type B bool
type M map[string]int

func (n N) Double() N { return n * 2 }

func show(v any) string {
	switch x := v.(type) {
	case string:
		return "string " + x
	case int:
		return fmt.Sprint("int ", x)
	case N:
		return fmt.Sprint("N ", int(x)+1)
	case F:
		return fmt.Sprint("F ", float64(x)*2)
	case B:
		return fmt.Sprint("B ", bool(x))
	}
	return "other"
}

func main() {
	var a any = L("x")
	_, ok := a.(string)
	l, okl := a.(L)
	fmt.Println(ok, okl, l)
	var b any = N(3)
	_, ok = b.(int)
	n, okn := b.(N)
	fmt.Println(ok, okn, n.Double())
	for _, v := range []any{L("a"), N(2), F(1.5), B(true), "s", 3} {
		fmt.Println(show(v))
	}
	var p any = new(L)
	_, okq := p.(*L)
	fmt.Println(okq)
	var s any = "plain"
	_, ok = s.(L)
	fmt.Println(ok)
	fmt.Println(a.(L) + "!")
}
`,
		"false true x\nfalse true 6\nother\nN 3\nF 3\nB true\nstring s\nint 3\ntrue\nfalse\nx!\n",
	);
});

section("Parity Matrix — Summary");

test("parity matrix completeness: all 59 rows parsed and covered", () => {
	assertEqual(parsedRows.length, 59);
	console.log(
		`\n── Parity Matrix: ${parsedRows.length} rows parsed (${parsedRows.length - skippedRows.length} active, ${skippedRows.length} skipped/pending) ──`,
	);
	for (const skip of skippedRows) {
		console.log(`  - [${skip.table}] ${skip.feature}: ${skip.reason}`);
	}
});
