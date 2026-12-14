package main


type A struct{ X int }

func (a A) Get() int { return a.X }

func build(u struct{ X int }) (r A) {
	return u
}

func main() {
	r := build(struct{ X int }{5})
	println(r.Get())
	f := func(u struct{ X int }) (r A) { return u }
	println(f(struct{ X int }{6}).Get())
}

// Output:
// 5
// 6
