package main


func main() {
	var v any = "x"
	if s, ok := v.(string); ok {
		println(s + "y")
	}
}

// Output:
// xy
