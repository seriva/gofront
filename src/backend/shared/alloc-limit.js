// The longest slice both backends allocate: a WasmGC array holds fewer than
// 2^31 - 1 elements, and the JS backend uses the same limit so one program
// panics at the same length on every target.  A `make` or slice literal of
// this length or more panics with `makeslice: len out of range`.
export const MAX_ALLOC_LEN = 2 ** 31 - 1;
