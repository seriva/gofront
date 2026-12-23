package main

type I interface{ M() }

type S struct{ *I } // ERROR "embedded field type cannot be a pointer to an interface"

var anon struct{ *I } // ERROR "embedded field type cannot be a pointer to an interface"

type Outer struct {
	inner struct{ *I } // ERROR "embedded field type cannot be a pointer to an interface"
}

func main() {}