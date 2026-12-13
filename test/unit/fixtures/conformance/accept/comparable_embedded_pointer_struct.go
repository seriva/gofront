package main


type Base struct{ S []int }

type Outer struct{ *Base }

func c[C comparable](x C) bool { return x == x }

func main() {
	println(c(Outer{}))
}

// Output:
// true
