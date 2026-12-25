// Slice-growth, map-len and integer-formatting gate (v2.3.0)
// Times local-slice `append` at N and 2N and fails when the 2N/N time ratio
// exceeds 3, so a quadratic growth path cannot come back. Times map insert
// plus `len` the same way: `len` of a map that is being filled must stay O(1).
// Times `strconv.Itoa` against a plain `String(i)` loop in this process and
// fails when it takes more than 3×, so integer formatting cannot fall back to
// the 64-bit digit path. Times `fmt.Sprint(int)` against `fmt.Sprint(int64)`
// in the same process and fails when it is not clearly faster, so a number
// operand cannot fall back to the int64 description. Struct-field append is printed as a report line
// only: ownership is not provable there, so it stays O(n) per append by design.

import assert from "node:assert";
import { compile } from "../unit/helpers.js";

const N = 10_000;
const RATIO_LIMIT = 3;
// fmt.Sprint(int) must run clearly faster than fmt.Sprint(int64), the
// description a number operand falls back to; a fallback measures ~1.0.
const SPRINT_I64_RATIO = 0.85;
// Best-of samples per timing: the loops run in a fraction of a millisecond,
// so a few samples let GC and JIT noise land above the true minimum.
const REPS = 15;

const source = `package main

import (
	"fmt"
	"strconv"
)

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

func mapFill(n int) int {
	m := make(map[int]int)
	sum := 0
	for i := 0; i < n; i++ {
		m[i] = i
		sum += len(m)
	}
	return sum
}

func itoaSum(n int) int {
	sum := 0
	for i := 0; i < n; i++ {
		sum += len(strconv.Itoa(i))
	}
	return sum
}

func sprintSum(n int) int {
	sum := 0
	for i := 0; i < n; i++ {
		sum += len(fmt.Sprint(i))
	}
	return sum
}

func sprintI64Sum(n int) int {
	sum := 0
	for i := 0; i < n; i++ {
		sum += len(fmt.Sprint(int64(i)))
	}
	return sum
}

func main() {}
`;

const { js, errors } = compile(source, {
	jsRoots: [
		"growLocal",
		"growField",
		"mapFill",
		"itoaSum",
		"sprintSum",
		"sprintI64Sum",
	],
});
assert.strictEqual(
	errors.length,
	0,
	`Compilation errors: ${errors.map((e) => e.message).join("\n")}`,
);

const fn = new Function(
	`${js}\nreturn { growLocal, growField, mapFill, itoaSum, sprintSum, sprintI64Sum };`,
);
const { growLocal, growField, mapFill, itoaSum, sprintSum, sprintI64Sum } =
	fn();

// Warm up the JIT, then sanity-check that both loops really grow to n.
growLocal(1000);
growField(1000);
assert.strictEqual(growLocal(N * 2), N * 2, "growLocal lost elements");
assert.strictEqual(growField(N * 2), N * 2, "growField lost elements");
assert.strictEqual(
	mapFill(1000),
	(1000 * 1001) / 2,
	"mapFill lost entries or miscounted len",
);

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

const mapN = bestOf(mapFill, N);
const map2N = bestOf(mapFill, N * 2);
const mapRatio = map2N / mapN;
console.log(
	`map insert + len: ${N}=${mapN.toFixed(2)}ms ${N * 2}=${map2N.toFixed(2)}ms ratio=${mapRatio.toFixed(2)}`,
);
assert(
	mapRatio <= RATIO_LIMIT,
	`map insert + len grew super-linearly: 2N/N ratio ${mapRatio.toFixed(2)} > ${RATIO_LIMIT}`,
);

// Integer formatting: `strconv.Itoa` against a plain `String(i)` loop, both
// measured in this process.
function refItoa(n) {
	let sum = 0;
	for (let i = 0; i < n; i++) sum += String(i).length;
	return sum;
}

itoaSum(1000);
refItoa(1000);
assert.strictEqual(itoaSum(N), refItoa(N), "Itoa digits differ from String(i)");
const itoaN = bestOf(itoaSum, N);
const refN = bestOf(refItoa, N);
const itoaRatio = itoaN / refN;
console.log(
	`strconv.Itoa: ${N}=${itoaN.toFixed(2)}ms String(i)=${refN.toFixed(2)}ms ratio=${itoaRatio.toFixed(2)}`,
);
assert(
	itoaRatio <= RATIO_LIMIT,
	`strconv.Itoa took more than 3× String(i): ratio ${itoaRatio.toFixed(2)} > ${RATIO_LIMIT}`,
);

// fmt.Sprint(int) against fmt.Sprint(int64) in this process: int64 is the
// description a number operand falls back to, so a ratio near 1 means it fell
// back; the number-backed path must run clearly faster than it.
function refSprintDigits(n) {
	let sum = 0;
	for (let i = 0; i < n; i++) sum += String(i).length;
	return sum;
}

sprintSum(1000);
sprintI64Sum(1000);
assert.strictEqual(
	sprintSum(N),
	refSprintDigits(N),
	"fmt.Sprint(int) digits differ from String(i)",
);
assert.strictEqual(
	sprintSum(N),
	sprintI64Sum(N),
	"fmt.Sprint(int) digits differ from fmt.Sprint(int64)",
);
const sprintN = bestOf(sprintSum, N);
const sprintI64N = bestOf(sprintI64Sum, N);
const sprintRatio = sprintN / sprintI64N;
console.log(
	`fmt.Sprint(int): ${N}=${sprintN.toFixed(2)}ms fmt.Sprint(int64)=${sprintI64N.toFixed(2)}ms ratio=${sprintRatio.toFixed(2)}`,
);
assert(
	sprintRatio <= SPRINT_I64_RATIO,
	`fmt.Sprint(int) did not beat the int64 description: ratio ${sprintRatio.toFixed(2)} > ${SPRINT_I64_RATIO}`,
);

console.log("✓ Growth gates passed");
