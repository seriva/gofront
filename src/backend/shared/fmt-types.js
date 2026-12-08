// Go's `reflect` spelling of a type used as a type argument (the monomorphiser
// records it for `%T` of a type-parameter operand), shared by the JS and WASM
// backends.  The speller itself lives in `lower`, which the fmt and JSON
// generators also use.

export { goTypeName, quoteTag } from "../../lower/go-type-name.js";
