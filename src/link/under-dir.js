// The one rule the test hooks use to find what a compile cached for a
// directory: a key belongs to `dir` when it is `dir`, a path below it, or a
// package-unit key (`<dir>\0…`) for it.  `/tmp/x-ab` never matches `/tmp/x-abc`.

import { resolve, sep } from "node:path";

export function underDir(dir) {
	const base = resolve(dir);
	const below = base.endsWith(sep) ? base : base + sep;
	return (key) =>
		key !== "" &&
		(key === base || key.startsWith(below) || key.startsWith(`${base}\0`));
}
