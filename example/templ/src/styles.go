package main

import _ "embed"

//go:embed styles.css
var appCSS string

// appStyles returns the full application CSS embedded from styles.css.
// AppStyles() in render.templ injects it into <head> via @templ.Raw.
func appStyles() string {
	return appCSS
}
