package main

import _ "embed"

//go:embed styles.css
var appCSS string

// injectStyles creates a <style> element with all app CSS embedded from
// styles.css and appends it to <head>.
func injectStyles() {
	style := document.createElement("style")
	style.textContent = appCSS
	document.head.appendChild(style)
}
