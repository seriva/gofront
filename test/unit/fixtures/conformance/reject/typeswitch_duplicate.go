package main

func main() {
	var x any = 1
	switch x.(type) {
	case int, int: // ERROR "duplicate case int in type switch"
	}
	var y any = 1
	switch y.(type) {
	case int:
	case int: // ERROR "duplicate case int in type switch"
	}
	var z any = 1
	switch z.(type) {
	case nil:
	case nil: // ERROR "duplicate case nil in type switch"
	}
	var w any = 1
	switch w.(type) {
	case byte:
	case uint8: // ERROR "duplicate case uint8 in type switch"
	}
}