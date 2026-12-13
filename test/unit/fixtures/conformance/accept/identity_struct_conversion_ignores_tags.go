package main


type A struct {
	X int `json:"x"`
}

func main() {
	a := A{4}
	c := struct{ X int }(a)
	back := A(c)
	println(c.X, back.X)
}

// Output:
// 4 4
