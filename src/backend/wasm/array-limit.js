// Engine limit on `array.new_fixed` operands: a single instruction may not
// push more than this many elements.  Zeroing a larger value-element array
// (struct, complex, array elements, which are values and never share a null
// ref) uses a fill loop instead — see `_emitNewArray` and boundary's
// `largeZeroArray` helpers.
export const MAX_NEW_FIXED = 10000;
