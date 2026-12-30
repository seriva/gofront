package main

// ── Filter mode ───────────────────────────────────────────────

const (
	FilterAll = iota
	FilterActive
	FilterCompleted
)

func filterLabel(f int) string {
	switch f {
	case FilterAll:
		return "All"
	case FilterActive:
		return "Active"
	case FilterCompleted:
		return "Completed"
	default:
		return ""
	}
}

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
