package main


func main() {
	var c complex128 = 2
	switch c {
	case 2:
		println("first")
	case 2, 3i:
		println("second")
	}
}

// Output:
// first
