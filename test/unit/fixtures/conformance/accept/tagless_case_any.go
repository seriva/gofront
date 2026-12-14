package main


func main() {
	var v any = true
	switch {
	case v:
		println("hit")
	}
}

// Output:
// hit
