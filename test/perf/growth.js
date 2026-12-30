// Slice-growth, map-len, integer-formatting and Builder gate (v2.3.0)
// Times local-slice `append` against a plain `a.push(i)` loop at the same
// length in this process and fails when it takes more than 3×, so a quadratic
// growth path cannot come back. Times map insert plus `len` at N and 2N and
// fails when the 2N/N time ratio exceeds 3: `len` of a map that is being filled
// must stay O(1).
// Times `strconv.Itoa` against a plain `String(i)` loop in this process and
// fails when it takes more than 3×, so integer formatting cannot fall back to
// the 64-bit digit path. Times `fmt.Sprint(int)` against `fmt.Sprint(int64)`
// in the same process and fails when it is not clearly faster, so a number
// operand cannot fall back to the int64 description. Times `strings.Builder`
// `WriteString` against a plain `s += x` loop in this process and fails when it
// takes more than 3×, so the Builder cannot fall back to re-encoding every
// write to bytes. Times `strings.Builder` `Write` against a plain byte-append
// loop of the same payload in this process and fails when it takes more than
// 3×, so the ASCII write path cannot regress to super-linear accumulation.
// Struct-field append is printed as a report line
// only: ownership is not provable there, so it stays O(n) per append by design.

import assert from "node:assert";
import { compile } from "../unit/helpers.js";

const N = 10_000;
const LOCAL_N = N * 2;
const RATIO_LIMIT = 3;
// fmt.Sprint(int) must run clearly faster than fmt.Sprint(int64), the
// description a number operand falls back to; a fallback measures ~1.0.
const SPRINT_I64_RATIO = 0.85;
// Best-of samples per timing: the loops run in a fraction of a millisecond,
// so a few samples let GC and JIT noise land above the true minimum.  The
// Builder gates use more samples and warm-up: their ratio to the reference is
// the tightest gate here, and a loaded machine must not push it over the limit.
const REPS = 15;
const BUILDER_REPS = 30;
const BUILDER_WARMUP = 6;
// The payload for the `Write` gate: 36 bytes, the size the quadratic
// regression was measured at.  A short payload hides the difference under the
// per-call constant.
const WRITE_PAYLOAD = "abcdefghijklmnopqrstuvwxyz0123456789";
// The `Write` gate runs at a larger N than the other gates: at N=10k both the
// fixed path and a regressed one are close to the byte-append reference in
// absolute terms, while at WRITE_N a regressed path measures 6–13× it.
const WRITE_N = 40_000;
const WRITE_REPS = 5;

const source = `package main

import (
	"fmt"
	"strconv"
	"strings"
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

func builderSum(n int) int {
	var b strings.Builder
	for i := 0; i < n; i++ {
		b.WriteString("abcdefgh")
	}
	return b.Len()
}

func builderWriteSum(n int) int {
	p := []byte("${WRITE_PAYLOAD}")
	var b strings.Builder
	for i := 0; i < n; i++ {
		b.Write(p)
	}
	return b.Len()
}

func writeRefSum(n int) int {
	p := []byte("${WRITE_PAYLOAD}")
	buf := make([]byte, 0)
	for i := 0; i < n; i++ {
		buf = append(buf, p...)
	}
	return len(buf)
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
		"builderSum",
		"builderWriteSum",
		"writeRefSum",
	],
});
assert.strictEqual(
	errors.length,
	0,
	`Compilation errors: ${errors.map((e) => e.message).join("\n")}`,
);

const fn = new Function(
	`${js}\nreturn { growLocal, growField, mapFill, itoaSum, sprintSum, sprintI64Sum, builderSum, builderWriteSum, writeRefSum };`,
);
const {
	growLocal,
	growField,
	mapFill,
	itoaSum,
	sprintSum,
	sprintI64Sum,
	builderSum,
	builderWriteSum,
	writeRefSum,
} = fn();

// Warm up the JIT, then sanity-check that the loops really grow to n.
// growField is checked and timed last: it allocates O(n²) bytes, and that
// garbage would make the GC fire inside the Builder timing below.
assert.strictEqual(
	mapFill(1000),
	(1000 * 1001) / 2,
	"mapFill lost entries or miscounted len",
);

function bestOf(f, n, reps = REPS) {
	let best = Infinity;
	for (let r = 0; r < reps; r++) {
		const t0 = performance.now();
		f(n);
		best = Math.min(best, performance.now() - t0);
	}
	return best;
}

// strings.Builder: `WriteString` against a plain `s += x` loop, both measured
// in this process; the Builder must keep its content as a JS string instead of
// re-encoding every write to bytes.  This gate runs before the allocation-heavy
// ones below so GC pressure from their garbage cannot inflate its timing.
function refBuilder(n) {
	let s = "";
	for (let i = 0; i < n; i++) s += "abcdefgh";
	return s.length;
}

for (let w = 0; w < BUILDER_WARMUP; w++) {
	builderSum(N);
	refBuilder(N);
	builderWriteSum(1000);
	writeRefSum(1000);
}
assert.strictEqual(
	builderSum(N),
	refBuilder(N),
	"Builder content differs from s += x",
);
assert.strictEqual(
	builderWriteSum(1000),
	WRITE_PAYLOAD.length * 1000,
	"Write byte count differs from the payload length",
);
assert.strictEqual(
	writeRefSum(1000),
	WRITE_PAYLOAD.length * 1000,
	"byte-append reference lost bytes",
);
const builderN = bestOf(builderSum, N, BUILDER_REPS);
const refBuilderN = bestOf(refBuilder, N, BUILDER_REPS);
const builderRatio = builderN / refBuilderN;
console.log(
	`strings.Builder.WriteString: ${N}=${builderN.toFixed(2)}ms s+=x=${refBuilderN.toFixed(2)}ms ratio=${builderRatio.toFixed(2)}`,
);
assert(
	builderRatio <= RATIO_LIMIT,
	`strings.Builder.WriteString took more than 3× s += x: ratio ${builderRatio.toFixed(2)} > ${RATIO_LIMIT}`,
);

// Builder `Write` against a plain byte-append loop of the same payload, both
// measured in this process: the byte append is what `Write` did before the
// JS-string fast path, so a regressed accumulation — super-linear chunk
// building, or per-write re-encoding — falls well below it.  The fixed path
// measures ~0.7×; the quadratic regression measured 6–13× at this N.  The
// reference is timed first: a regressed `Write` floods the heap with chunk
// garbage that would slow the reference too and compress the ratio.
const writeRefN = bestOf(writeRefSum, WRITE_N, WRITE_REPS);
const builderWN = bestOf(builderWriteSum, WRITE_N, WRITE_REPS);
const builderWRatio = builderWN / writeRefN;
console.log(
	`strings.Builder.Write: ${WRITE_N}=${builderWN.toFixed(2)}ms byte-append=${writeRefN.toFixed(2)}ms ratio=${builderWRatio.toFixed(2)}`,
);
assert(
	builderWRatio <= RATIO_LIMIT,
	`strings.Builder.Write took more than 3× byte-append: ratio ${builderWRatio.toFixed(2)} > ${RATIO_LIMIT}`,
);

// Local-slice append against a plain JS `a.push(i)` loop at the same length in
// this process. Comparing `growLocal(2N)` against `growLocal(N)` trips on V8's
// NewSpace -> LargeObjectSpace cliff (128 KB FixedArray, ~15k elements on
// 64-bit Node without pointer compression), where even plain `a.push(i)` jumps
// >3× between N=10k and 2N=20k. Timing both at LOCAL_N puts both on the same
// side of every V8 heap threshold while keeping a quadratic regression orders
// of magnitude above the 3× limit.
function refPush(n) {
	const a = [];
	for (let i = 0; i < n; i++) a.push(i);
	return a.length;
}

for (let w = 0; w < 3; w++) {
	growLocal(1000);
	refPush(1000);
}
assert.strictEqual(
	growLocal(LOCAL_N),
	refPush(LOCAL_N),
	"growLocal length differs from a.push",
);
const refPushN = bestOf(refPush, LOCAL_N);
const localN = bestOf(growLocal, LOCAL_N);
const ratio = localN / refPushN;
console.log(
	`local-slice append: ${LOCAL_N}=${localN.toFixed(2)}ms a.push=${refPushN.toFixed(2)}ms ratio=${ratio.toFixed(2)}`,
);
assert(
	ratio <= RATIO_LIMIT,
	`local-slice append took more than 3× a.push: ratio ${ratio.toFixed(2)} > ${RATIO_LIMIT}`,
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

// Struct-field append is report-only and allocates O(n²) bytes over ~800ms,
// so it runs last: its garbage would otherwise make the GC fire inside the
// timings above and inflate them.
growField(1000);
assert.strictEqual(growField(N * 2), N * 2, "growField lost elements");
const fieldN = bestOf(growField, N);
const field2N = bestOf(growField, N * 2);
console.log(
	`struct-field append (report only): ${N}=${fieldN.toFixed(2)}ms ${N * 2}=${field2N.toFixed(2)}ms ratio=${(field2N / fieldN).toFixed(2)}`,
);

console.log("✓ Growth gates passed");
