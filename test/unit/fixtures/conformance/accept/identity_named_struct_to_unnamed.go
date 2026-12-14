package main


type A struct{ X int }

func main() {
	a := A{1}
	var c struct{ X int } = a
	println(c.X)
}

// Output:
// 1
