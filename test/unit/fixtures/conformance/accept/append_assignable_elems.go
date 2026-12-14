// targets: js, both
package main


type A struct{ X int }

func main() {
	s := append([]struct{ X int }{}, A{5})
	b := append([]byte("a"), "bc"...)
	println(s[0].X, string(b))
}

// Output:
// 5 abc
