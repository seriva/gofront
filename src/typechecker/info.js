// src/typechecker/info.js
// Side-table container for the type checker's results (v3.0.0 side-table
// migration).  Empty shell for now: 01-prep/02 moves the checker's `._x` AST
// annotations into per-family `Map`s keyed by AST node here, behind Go-shaped
// camelCase accessors mirroring the Go checker's `Info` (03-checker/01).

export class Info {}
