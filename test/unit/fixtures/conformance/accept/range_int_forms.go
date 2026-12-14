package main


func count[T ~int](x T) int {
	c := 0
	for i := range x {
		c += int(i)
	}
	return c
}

func main() {
	for i := range 3 {
		print(i)
	}
	n := 3
	for i := range n {
		print(i)
	}
	const m = 3
	for i := range m {
		print(i)
	}
	for i := range 'a' {
		_ = i
	}
	print(count(3))
	println()
}

// Output:
// 0120120123
