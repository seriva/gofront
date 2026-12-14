package main


func main() {
	var v any = 2
	println(v == 2, v != "x")
	switch v {
	case 1:
		println("one")
	case 2:
		println("two")
	}
}

// Output:
// true true
// two
