package main

import _ "embed"

//go:embed styles.css
var appCSS string

// appStyles returns the full application CSS embedded from styles.css.
// It is mounted into <head> via gom.Style() in main(), keeping styles
// part of the gom node system rather than imperative DOM manipulation.
func appStyles() string {
	return appCSS
}
