package main


type Arr [2]int

type Box[T any] struct{ v T }

func (b *Box[T]) Set(v T) { b.v = v }

type Num int

func (n *Num) Inc() { *n++ }

type Counter struct{ n int }

func (c *Counter) Inc() { c.n++ }

func main() {
	arr := [2]int{1, 2}
	n := 0
	for range &arr {
		n++
	}
	var a Arr
	p := &a
	for range p {
		n++
	}
	println(n)

	var b Box[int]
	b.Set(1)
	q := &b
	q.Set(2)
	println(b.v)

	var x Num
	(&x).Inc()
	println(x)
	var c Counter
	pc := &c
	(*pc).Inc()
	(&c).Inc()
	println(c.n)
}

// Output:
// 4
// 2
// 1
// 2
