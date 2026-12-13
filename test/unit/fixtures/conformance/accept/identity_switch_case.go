// targets: js, both
package main


type A struct{ X int }

func main() {
	a := A{5}
	switch a {
	case struct{ X int }{5}:
		println("matched")
	}
}

// Output:
// matched
