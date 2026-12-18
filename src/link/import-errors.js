// src/link/import-errors.js
//
// Import diagnostics shared by the layers that report at an import spec:
// compiler.js (the wasm/both target rules), resolver.js (declaration imports)
// and link/stdlib.js (Go-source stdlib). One position node, one errAtImport
// that reports at the spec with the importing file set as current, and the
// rule table the wasm/both import restrictions consult (IMPORT_TARGET_RULES).

// The node an import spec reports at: the spec's parsed line/col, falling
// back to the raw _line/_col of the import declaration.
export function importNode(spec) {
	const { _line, _col, line, col } = spec;
	return { _line, _col, line: line ?? _line, col: col ?? _col ?? 1 };
}

// Runs `fn` with the checker's current file set to the importing program `p`
// (diagnostics and bindings name p's file), then restores the previous file.
export function atImport(checker, p, fn) {
	const saved = [checker._currentFile, checker._currentSource];
	checker._currentFile = p._filename ?? null;
	checker._currentSource = p._source ?? null;
	const out = fn();
	[checker._currentFile, checker._currentSource] = saved;
	return out;
}

// Reports `msg` at an import spec of program `p`.
export function errAtImport(checker, p, spec, msg, hint = null) {
	atImport(checker, p, () => checker.err(msg, importNode(spec), hint));
}

// ── Import target rules ────────────────────────────────────────
//
// One row per import kind a `wasm` or `both` package may not make; the four
// deciders (resolveImports' non-local and local-package checks,
// bindDeclarationImports, errJsOnlyImport) consult the table instead of each
// carrying its own wording. `targets` lists the importer targets the rule
// applies to; `message`, `hint`, `blocker` and `item` are literal text or
// functions of a context { path, pkgName, depName, target }; a missing
// `blocker` records none; `defer` marks a kind the checker reports where the
// name is used, not at the import; `wording` overrides a row per import path.
export const IMPORT_TARGET_RULES = new Map([
	[
		"js-file",
		{
			targets: ["wasm", "both"],
			blocker: "js: import",
			message: "js: imports are not allowed in wasm packages",
		},
	],
	[
		"npm-typed",
		{
			targets: ["wasm", "both"],
			blocker: "js: import",
			message: "js: imports are not allowed in wasm packages",
		},
	],
	[
		"npm-untyped",
		{
			// An npm package without types is a dynamic global: the checker
			// reports it where the name is used, not at the import.
			targets: ["wasm", "both"],
			defer: true,
		},
	],
	[
		"stdlib-js-only",
		{
			targets: ["wasm", "both"],
			blocker: "unsupported stdlib import",
			message: (ctx) =>
				`package '${ctx.path}' is only available in js packages`,
			hint: "move this code to a js package",
			// gom keeps its own wording: a mass-noun blocker and a wasm-named
			// message, no hint.
			wording: new Map([
				[
					"gom",
					{
						blocker: "gom usage",
						message: "package 'gom' is not available in wasm packages",
					},
				],
			]),
		},
	],
	[
		"stdlib-unsupported",
		{
			// Forward-looking: today every builtin is in WASM_SUPPORTED_STDLIB,
			// so no program trips this row until STDLIB_PACKAGES grows a package
			// the wasm backend does not emit.
			targets: ["wasm", "both"],
			blocker: "unsupported stdlib import",
			message: (ctx) => `'${ctx.path}' is not yet available in wasm packages`,
		},
	],
	[
		"shared-both",
		{
			targets: ["both"],
			message:
				"'gofront/shared' requires a wasm-only package (//gofront:target wasm): a both package has no linear memory on the JS side",
		},
	],
	[
		"web-js-only",
		{
			targets: ["wasm", "both"],
			blocker: "js: import",
			message: (ctx) => `'${ctx.path}' is only available in js packages`,
		},
	],
	[
		"local-js",
		{
			targets: ["wasm", "both"],
			blocker: "js package import",
			item: (ctx) => ctx.depName,
			message: (ctx) =>
				`package '${ctx.pkgName}' (${ctx.target}) cannot import '${ctx.depName}' (js)`,
		},
	],
	[
		"local-wasm",
		{
			targets: ["both"],
			blocker: "wasm package import",
			item: (ctx) => ctx.depName,
			message: (ctx) =>
				`package '${ctx.pkgName}' (both) can only import 'both' packages; '${ctx.depName}' is wasm`,
		},
	],
]);

// The row's text for a context: a function resolves against the context,
// anything else is literal.
const ruleText = (value, ctx) =>
	typeof value === "function" ? value(ctx) : value;

// Reports the rule for import `kind` at the spec of program `p`: records the
// row's blocker and reports its message and hint. Returns true when the rule
// fired; false when the kind is allowed for the importer's target or the row
// defers to use.
export function errImportTarget(checker, p, spec, kind, ctx = {}) {
	const row = IMPORT_TARGET_RULES.get(kind);
	if (!row?.targets.includes(checker.target) || row.defer) return false;
	const at = { ...ctx, path: spec.path, target: checker.target };
	const override = row.wording?.get(spec.path);
	const blocker = override?.blocker ?? row.blocker;
	if (blocker)
		checker.recordBlocker(blocker, row.item ? row.item(at) : spec.path);
	errAtImport(
		checker,
		p,
		spec,
		ruleText(override?.message ?? row.message, at),
		ruleText(override ? (override.hint ?? null) : row.hint, at),
	);
	return true;
}
