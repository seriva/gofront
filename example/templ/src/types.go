package main

// ── Filter mode ───────────────────────────────────────────────

const (
	FilterAll = iota
	FilterActive
	FilterCompleted
)

// ── Priority ──────────────────────────────────────────────────

const (
	PriorityNormal = iota
	PriorityHigh
)

// ── Todo ──────────────────────────────────────────────────────

type Todo struct {
	ID       int    `json:"id"`
	Text     string `json:"text"`
	Done     bool   `json:"done"`
	Priority int    `json:"priority"`
}

func (t Todo) isUrgent() bool {
	return t.Priority == PriorityHigh && !t.Done
}

func (t Todo) withDone(done bool) Todo {
	return Todo{ID: t.ID, Text: t.Text, Done: done, Priority: t.Priority}
}
