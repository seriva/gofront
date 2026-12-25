//go:build gofront

//gofront:target both

// Builder written in Go over the real package's algorithm.  GoFront strings
// are host strings, so Len and Cap count the UTF-8 bytes the builder holds,
// the same as in Go.
package strings

import "unicode/utf8"

// A Builder is used to efficiently build a string using [Builder.Write] methods.
// It minimizes memory copying. The zero value is ready to use.
// Do not copy a non-zero Builder.
type Builder struct {
	addr *Builder // of receiver, to detect copies by value

	buf []byte

	// The JavaScript fast path (the natives below): s holds the accumulated
	// string while every write kept it well formed, n its UTF-8 byte count
	// and c the capacity Cap reports.  Writing a raw non-ASCII byte moves the
	// builder to buf and keeps it there, so partial UTF-8 sequences stay
	// correct.  lastS and lastAscii memoise the ASCII scan of WriteString: the
	// result depends only on the string's value, so the cache is valid for any
	// builder state and never needs invalidation.  WASM and natives-off builds
	// never read or write these fields.
	s string
	n int
	c int
	lastS string
	lastAscii bool
}

func (b *Builder) copyCheck() {
	if b.addr == nil {
		b.addr = b
	} else if b.addr != b {
		panic("strings: illegal use of non-zero Builder copied by value")
	}
}

// String returns the accumulated string.
func (b *Builder) String() string { return builderString(b) }

// Len returns the number of accumulated bytes; b.Len() == len(b.String()).
func (b *Builder) Len() int { return builderLen(b) }

// Cap returns the capacity of the builder's underlying byte slice. It is the
// total space allocated for the string being built and includes any bytes
// already written.
func (b *Builder) Cap() int { return builderCap(b) }

// Reset resets the [Builder] to be empty.
func (b *Builder) Reset() { builderReset(b) }

// Grow grows b's capacity, if necessary, to guarantee space for
// another n bytes. After Grow(n), at least n bytes can be written to b
// without another allocation. If n is negative, Grow panics.
func (b *Builder) Grow(n int) {
	b.copyCheck()
	builderGrow(b, n)
}

// Write appends the contents of p to b's buffer.
// Write always returns len(p), nil.
func (b *Builder) Write(p []byte) (int, error) {
	b.copyCheck()
	return builderWrite(b, p), nil
}

// WriteByte appends the byte c to b's buffer.
// The returned error is always nil.
func (b *Builder) WriteByte(c byte) error {
	b.copyCheck()
	return builderWriteByte(b, c)
}

// WriteRune appends the UTF-8 encoding of Unicode code point r to b's buffer.
// It returns the length of r and a nil error.
func (b *Builder) WriteRune(r rune) (int, error) {
	b.copyCheck()
	return builderWriteRune(b, r), nil
}

// WriteString appends the contents of s to b's buffer.
// It returns the length of s and a nil error.
func (b *Builder) WriteString(s string) (int, error) {
	b.copyCheck()
	return builderWriteString(b, s), nil
}

// The functions below are what the JavaScript natives replace: on JavaScript
// each call runs host code that keeps the builder as a JS string plus its UTF-8
// byte count (see src/backend/js/natives.js), and a write of a raw non-ASCII
// byte moves it to buf for good.  WASM and natives-off builds run these bodies
// over buf, which is the specification.

//gofront:native strings.builderString
func builderString(b *Builder) string { return string(b.buf) }

//gofront:native strings.builderLen
func builderLen(b *Builder) int { return len(b.buf) }

//gofront:native strings.builderCap
func builderCap(b *Builder) int { return cap(b.buf) }

//gofront:native strings.builderReset
func builderReset(b *Builder) {
	b.addr = nil
	b.buf = nil
}

//gofront:native strings.builderGrow
func builderGrow(b *Builder, n int) {
	if n < 0 {
		panic("strings.Builder.Grow: negative count")
	}
	if cap(b.buf)-len(b.buf) < n {
		nb := make([]byte, len(b.buf), 2*cap(b.buf)+n)
		copy(nb, b.buf)
		b.buf = nb
	}
}

//gofront:native strings.builderWrite
func builderWrite(b *Builder, p []byte) int {
	n := len(b.buf)
	b.buf = append(b.buf, p...)
	return len(b.buf) - n
}

//gofront:native strings.builderWriteByte
func builderWriteByte(b *Builder, c byte) error {
	b.buf = append(b.buf, c)
	return nil
}

//gofront:native strings.builderWriteRune
func builderWriteRune(b *Builder, r rune) int {
	n := len(b.buf)
	b.buf = utf8.AppendRune(b.buf, r)
	return len(b.buf) - n
}

//gofront:native strings.builderWriteString
func builderWriteString(b *Builder, s string) int {
	n := len(b.buf)
	b.buf = append(b.buf, s...)
	return len(b.buf) - n
}
