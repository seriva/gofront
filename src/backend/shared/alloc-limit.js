// The longest slice both backends allocate: a WasmGC array holds fewer than
// 2^31 - 1 elements, and the JS backend uses the same limit so one program
// panics at the same length on every target.  A `make` or slice literal of
// this length or more panics with `makeslice: len out of range`.
export const MAX_ALLOC_LEN = 2 ** 31 - 1;

// The panic of an array literal of `MAX_ALLOC_LEN` elements or more.  Go has
// no run-time error for an array too large to build: it rejects some at
// compile time and stops with this text when it cannot allocate one.
export const ARRAY_ALLOC_PANIC = "runtime: out of memory";
