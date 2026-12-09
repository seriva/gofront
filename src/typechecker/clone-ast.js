// Structural clone of a raw parser AST subtree (a struct type written in a
// declaration). Keeps the parser's primitive position keys `_line`/`_col` so
// diagnostics on the copy still point at the source, and drops every other
// `_*` key: those are checker annotations (types, constants, cycles) that are
// recomputed when the copy is collected.
export function cloneStructTypeNode(node) {
	if (Array.isArray(node)) return node.map(cloneStructTypeNode);
	if (node === null || typeof node !== "object") return node;
	const out = {};
	for (const key of Object.keys(node)) {
		if (key.startsWith("_") && key !== "_line" && key !== "_col") continue;
		out[key] = cloneStructTypeNode(node[key]);
	}
	return out;
}
