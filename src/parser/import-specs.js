// src/parser/import-specs.js
//
// Shared import iteration for every layer above the parser. The parser is the
// only place that builds `Program` and `ImportDecl` (src/parser/index.js), so
// one `importSpecs` walk replaces the hand-repeated
// `for imp / for spec` nesting everywhere else, and the package-reference
// helpers sit next to it.

// The imports of `programs` as [program, spec] pairs, in source order. A
// program or import declaration without an `imports` list yields nothing (the
// defensive `?? []` sites treat a missing list as empty).
export function* importSpecs(programs) {
	for (const p of programs)
		for (const imp of p.imports ?? [])
			for (const spec of imp.imports ?? []) yield [p, spec];
}

// The names `program` imports `path` as: every alias, or `defaultName` for an
// import without one. Blank (`_`) and dot (`.`) imports bind no name and are
// skipped; a dot-imported name is a bare Ident, never the SelectorExpr a
// package reference matches, so skipping `.` changes no output.
export function importAliases(program, path, defaultName) {
	const aliases = new Set();
	for (const [, spec] of importSpecs([program])) {
		if (spec.path !== path) continue;
		if (spec.alias === "_" || spec.alias === ".") continue;
		aliases.add(spec.alias ?? defaultName);
	}
	return aliases;
}

// Whether `node` is the `aliases`-bound package `node.expr` selecting member
// `node.field`: the checker typed `node.expr` as that package's namespace (a
// local shadowing the name never carries the namespace type), so callers hand
// their own member set and this never reads the import table.
export const isPackageMemberRef = (node, aliases, members) =>
	node.kind === "SelectorExpr" &&
	node.expr?.kind === "Ident" &&
	node.expr._type?.kind === "namespace" &&
	aliases.has(node.expr.name) &&
	members.has(node.field);
