import { namedBase } from "./named-underlying.js";

// An element or key literal that elides `&T` (`[]*[]int{{1}}` is
// `[]*[]int{&[]int{1}}`, also for a defined pointer type) as the `&T{…}` it
// stands for: an address-of whose operand is the literal typed `T`.  Both
// backends build it the way they build a written `&T{…}`, so the literal
// is shaped, bounds-checked and boxed from its pointee type.  Null for
// every other literal.  `copy(node, props)` makes the operand: a backend
// that tracks nodes by identity records it as standing for `lit`.  `_info` is
// scaffolding for the `_type` read migration (01-prep/02 Task 9), which reads
// types through it; JS codegen passes its non-mutating `_typeInfo` adapter so
// the cached `PackageCache` `checker.info` is never written through.
export function elidedAddressOf(
	lit,
	checker,
	copy = (node, props) => ({ ...node, ...props }),
	_info = checker?.info ?? null,
) {
	if (lit?.kind !== "CompositeLit" || lit.typeExpr) return null;
	const ptr = namedBase(lit._type, checker);
	if (ptr?.kind !== "pointer" || !ptr.base) return null;
	return {
		kind: "UnaryExpr",
		op: "&",
		operand: copy(lit, { _type: ptr.base }),
		_type: lit._type,
		_line: lit._line,
		_col: lit._col,
	};
}
