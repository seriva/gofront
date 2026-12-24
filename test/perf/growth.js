// Slice-growth gate (v2.3.0)
// Times local-slice `append` at N and 2N and fails when the 2N/N time ratio
// exceeds 3, so a quadratic growth path cannot come back. Struct-field append
// is printed as a report line only: ownership is not provable there, so it
// stays O(n) per append by design.

import assert from "node:assert";
import { compile } from "../unit/helpers.js";

const N = 10_000;
const RATIO_LIMIT = 3;
const REPS = 5;

const source = `package main

type Bag struct {
	items []int
}

func growLocal(n int) int {
	a := make([]int, 0)
	for i := 0; i < n; i++ {
		a = append(a, i)
	}
	return len(a)
}

func growField(n int) int {
	var b Bag
	for i := 0; i < n; i++ {
		b.items = append(b.items, i)
	}
	return len(b.items)
}

func main() {}
`;

const { js, errors } = compile(source, { jsRoots: ["growLocal", "growField"] });
assert.strictEqual(
	errors.length,
	0,
	`Compilation errors: ${errors.map((e) => e.message).join("\n")}`,
);

const fn = new Function(`${js}\nreturn { growLocal, growField };`);
const { growLocal, growField } = fn();

// Warm up the JIT, then sanity-check that both loops really grow to n.
growLocal(1000);
growField(1000);
assert.strictEqual(growLocal(N * 2), N * 2, "growLocal lost elements");
assert.strictEqual(growField(N * 2), N * 2, "growField lost elements");

function bestOf(f, n) {
	let best = Infinity;
	for (let r = 0; r < REPS; r++) {
		const t0 = performance.now();
		f(n);
		best = Math.min(best, performance.now() - t0);
	}
	return best;
}

const localN = bestOf(growLocal, N);
const local2N = bestOf(growLocal, N * 2);
const ratio = local2N / localN;
console.log(
	`local-slice append: ${N}=${localN.toFixed(2)}ms ${N * 2}=${local2N.toFixed(2)}ms ratio=${ratio.toFixed(2)}`,
);
assert(
	ratio <= RATIO_LIMIT,
	`local-slice append grew super-linearly: 2N/N ratio ${ratio.toFixed(2)} > ${RATIO_LIMIT}`,
);

const fieldN = bestOf(growField, N);
const field2N = bestOf(growField, N * 2);
console.log(
	`struct-field append (report only): ${N}=${fieldN.toFixed(2)}ms ${N * 2}=${field2N.toFixed(2)}ms ratio=${(field2N / fieldN).toFixed(2)}`,
);

console.log("✓ Slice-growth gate passed");
