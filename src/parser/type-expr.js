// Expression → type conversion shared by the parser and the type checker.
//
// A bracket list such as `f[X]` holds expressions that may name types, and Go
// decides afterwards which: `exprToTypeNode` maps an expression that could
// name a type to its type node, and returns null for anything else.

function pos(node, from) {
	if (from._line !== undefined) {
		node._line = from._line;
		node._col = from._col;
	}
	return node;
}

// `a` or `pkg.Name` as a dotted name, or null.
function dottedName(expr) {
	if (expr?.kind === "Ident") return expr.name;
	if (expr?.kind === "SelectorExpr") {
		const base = dottedName(expr.expr);
		return base === null ? null : `${base}.${expr.field}`;
	}
	return null;
}

export function exprToTypeNode(expr) {
	switch (expr?.kind) {
		case "TypeExpr":
			return expr.type;
		case "Ident":
		case "SelectorExpr": {
			const name = dottedName(expr);
			return name === null ? null : pos({ kind: "TypeName", name }, expr);
		}
		case "UnaryExpr": {
			if (expr.op !== "*") return null;
			const base = exprToTypeNode(expr.operand);
			return base && pos({ kind: "PointerType", base }, expr);
		}
		case "IndexExpr": {
			const name = dottedName(expr.expr);
			const arg = exprToTypeNode(expr.index);
			if (name === null || !arg) return null;
			return pos({ kind: "GenericTypeName", name, typeArgs: [arg] }, expr);
		}
		case "InstantiationExpr": {
			const name = dottedName(expr.expr);
			if (name === null) return null;
			return pos(
				{ kind: "GenericTypeName", name, typeArgs: expr.typeArgs },
				expr,
			);
		}
		default:
			return null;
	}
}
