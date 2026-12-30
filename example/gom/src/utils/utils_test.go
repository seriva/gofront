package utils_test

import (
	"fmt"
	"strings"
	"testing"

	"."
)

func ExamplePlural() {
	fmt.Println(utils.Plural(1, "task"))
	fmt.Println(utils.Plural(4, "task"))
	// Output:
	// 1 task
	// 4 tasks
}

func ExampleFilter() {
	words := []string{"apple", "banana", "avocado", "cherry"}
	fmt.Println(utils.Filter(words, func(w string) bool { return strings.HasPrefix(w, "a") }))
	// Output: [apple avocado]
}

func TestPlural(t *testing.T) {
	if utils.Plural(1, "task") != "1 task" {
		t.Errorf("expected '1 task', got %q", utils.Plural(1, "task"))
	}
	if utils.Plural(4, "task") != "4 tasks" {
		t.Errorf("expected '4 tasks', got %q", utils.Plural(4, "task"))
	}
}

func TestHasText(t *testing.T) {
	if !utils.HasText("valid") {
		t.Error("expected true for 'valid'")
	}
	if utils.HasText("   \t\n") {
		t.Error("expected false for whitespace")
	}
}

func TestFilter(t *testing.T) {
	words := []string{"apple", "banana", "avocado", "cherry"}
	aWords := utils.Filter(words, func(w string) bool { return strings.HasPrefix(w, "a") })
	if len(aWords) != 2 {
		t.Fatalf("expected 2 words, got %d", len(aWords))
	}
	if aWords[0] != "apple" || aWords[1] != "avocado" {
		t.Errorf("unexpected filtered words: %v", aWords)
	}
}
