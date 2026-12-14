package main


type I interface{}

func main() {
	var v I = true
	switch {
	case v:
		println("hit")
	}
}

// Output:
// hit
