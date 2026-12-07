package main

func f[P any]() {
	var P int // ERROR "P redeclared in this block"
	_ = P
}

func main() {
	const a = 1
	var a = 2 // ERROR "a redeclared in this block"
	type b int
	var b = 2 // ERROR "b redeclared in this block"
	var c, c = 1, 2 // ERROR "c redeclared in this block"
	d := 1
	const d = 2 // ERROR "d redeclared in this block"
	type e int
	type e string // ERROR "e redeclared in this block"
	_, _, _, _ = a, b, c, d
	f[int]()
}
