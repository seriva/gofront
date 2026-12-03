//go:build gofront

//gofront:target both

// Package embed provides access to files embedded in the program at build
// time with //go:embed directives.
//
// A string or []byte variable is initialised by the compiler (see
// src/compiler.js and src/lower/globals.js). An FS holds the files its
// directives matched, sorted by path, and the compiler fills it in the same
// way. Only ReadFile is available: ReadDir and Open need io/fs.
package embed

import "errors"

// An FS is a read-only collection of files, usually initialized with a
// //go:embed directive. The zero value is an empty file system.
//
// The compiler fills names (sorted) and datas (the contents of each name)
// for a variable with a directive; a program never builds an FS itself.
type FS struct {
	names []string
	datas [][]byte
}

// ReadFile reads and returns the content of the named file. The result is a
// fresh copy: changing it does not change the embedded file.
func (f FS) ReadFile(name string) ([]byte, error) {
	lo := f.search(name)
	if lo == len(f.names) || f.names[lo] != name {
		if f.isDir(name) {
			return nil, errors.New("read " + name + ": is a directory")
		}
		return nil, errors.New("open " + name + ": file does not exist")
	}
	data := f.datas[lo]
	out := make([]byte, len(data))
	copy(out, data)
	return out, nil
}

// search returns the index of the first name that is not less than name.
func (f FS) search(name string) int {
	lo, hi := 0, len(f.names)
	for lo < hi {
		mid := lo + (hi-lo)/2
		if f.names[mid] < name {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	return lo
}

// isDir reports whether name is the root or a directory holding an embedded
// file. names holds files only, so a directory is a prefix `name + "/"`.
func (f FS) isDir(name string) bool {
	if name == "." {
		return true
	}
	prefix := name + "/"
	i := f.search(prefix)
	return i < len(f.names) && len(f.names[i]) >= len(prefix) && f.names[i][:len(prefix)] == prefix
}
