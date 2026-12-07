// targets: js
package main

import "fmt"

func f[S ~[]int](s S) int {
	p := (*[2]int)(s)
	return p[1]
}

func main() {
	fmt.Println(f([]int{1, 2}))
}

// Output:
// 2
