package main

import (
	"encoding/json"
	"errors"
	"slices"
	"unicode/utf8"

	"./utils"
	"js:./browser.d.ts"
)

// ── Application state ─────────────────────────────────────────

var (
	todos        = []Todo{}
	nextId       int
	filter       int
	highPriority bool
	dragSrcId    int
	dropAfter    bool
)

// syncMsg / syncCls drive the sync-status indicator; syncClass and saving are
// derived with gom.NewComputed so SyncStatus and the Add button update in place.
var (
	syncMsg   = gom.NewSignal("")
	syncCls   = gom.NewSignal("")
	syncClass = gom.NewComputed(func() string {
		if cls := syncCls.Get(); cls != "" {
			return "sync-status " + cls
		}
		return "sync-status"
	})
	saving = gom.NewComputed(func() bool {
		return syncCls.Get() == "saving"
	})
)

// errorMsg holds the current validation error; "" means no error.
var errorMsg string

const maxTodoLen = 120

// ── Validation ────────────────────────────────────────────────

func validateTodo(text string) error {
	if !utils.HasText(text) {
		return errors.New("todo text cannot be empty")
	}
	if utf8.RuneCountInString(text) > maxTodoLen {
		return errors.New("todo text too long")
	}
	return nil
}

// ── Persistence ───────────────────────────────────────────────

async func saveTodos() error {
	data, err := json.Marshal(todos)
	if err != nil {
		return err
	}
	localStorage.setItem("todos", string(data))
	return nil
}

async func loadTodos() error {
	raw := localStorage.getItem("todos")
	if raw == nil {
		return nil
	}
	var loaded []Todo
	if err := json.Unmarshal([]byte(raw), &loaded); err != nil {
		return nil
	}
	if len(loaded) > 0 {
		last := loaded[len(loaded)-1]
		nextId = last.ID + 1
	}
	todos = loaded
	return nil
}

// ── Sync status ───────────────────────────────────────────────

func setSyncStatus(msg string, cls string) {
	syncMsg.Set(msg)
	syncCls.Set(cls)
}

async func triggerSave() {
	setSyncStatus("Saving…", "saving")
	err := await saveTodos()
	if err != nil {
		setSyncStatus("Save failed", "error")
		return
	}
	setSyncStatus("Saved ✓", "saved")
	await sleep(1500)
	setSyncStatus("", "")
}

// ── Mutations ─────────────────────────────────────────────────

func addTodo(text string, priority int) {
	todos = append(todos, Todo{ID: nextId, Text: text, Done: false, Priority: priority})
	nextId++
}

func toggleTodo(id int) {
	var next []Todo
	for _, t := range todos {
		if t.ID == id {
			next = append(next, t.withDone(!t.Done))
		} else {
			next = append(next, t)
		}
	}
	todos = next
}

func removeTodo(id int) {
	todos = slices.DeleteFunc(todos, func(t Todo) bool { return t.ID == id })
}

func clearCompleted() {
	todos = slices.DeleteFunc(todos, func(t Todo) bool { return t.Done })
}

func setFilter(f int) {
	filter = f
}

func moveTodo(fromId int, toId int, after bool) {
	if fromId == toId {
		return
	}
	var item Todo
	var rest []Todo
	for _, t := range todos {
		if t.ID == fromId {
			item = t
		} else {
			rest = append(rest, t)
		}
	}
	var result []Todo
	inserted := false
	for _, t := range rest {
		if !after && t.ID == toId {
			result = append(result, item)
			inserted = true
		}
		result = append(result, t)
		if after && t.ID == toId {
			result = append(result, item)
			inserted = true
		}
	}
	if !inserted {
		result = append(result, item)
	}
	todos = result
}

// ── Derived values ────────────────────────────────────────────

func visibleTodos() []Todo {
	switch filter {
	case FilterActive:
		return utils.Filter(todos, func(t Todo) bool { return !t.Done })
	case FilterCompleted:
		return utils.Filter(todos, func(t Todo) bool { return t.Done })
	default:
		return append([]Todo{}, todos...)
	}
}

func stats() (remaining int, completed int) {
	for _, t := range todos {
		if t.Done {
			completed++
		} else {
			remaining++
		}
	}
	return
}

func highCount() int {
	return len(utils.Filter(todos, func(t Todo) bool { return t.isUrgent() }))
}
