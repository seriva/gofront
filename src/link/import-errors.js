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
