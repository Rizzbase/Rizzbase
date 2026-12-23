package core

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func TestRelationalConstraintsJoinAndAggregate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "project.rizz")
	pass := "correct horse battery staple"
	if _, err := CreateProject(path, "Relational", pass); err != nil {
		t.Fatal(err)
	}
	users, err := CreateLobby(path, pass, "users")
	if err != nil {
		t.Fatal(err)
	}
	orders, err := CreateLobby(path, pass, "orders")
	if err != nil {
		t.Fatal(err)
	}
	if err := CreateYap(path, pass, users.ID, "u1", map[string]any{"email": "a@example.com", "name": "Ada"}); err != nil {
		t.Fatal(err)
	}
	if err := CreateYap(path, pass, orders.ID, "o1", map[string]any{"userId": "u1", "total": 30, "status": "paid"}); err != nil {
		t.Fatal(err)
	}
	if err := CreateYap(path, pass, orders.ID, "o2", map[string]any{"userId": "u1", "total": 20, "status": "paid"}); err != nil {
		t.Fatal(err)
	}
	_, err = SetRelationalSchema(path, pass, RelationalSchema{
		LobbyID:  users.ID,
		Required: []string{"email"},
		Unique:   []string{"email"},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = SetRelationalSchema(path, pass, RelationalSchema{
		LobbyID:     orders.ID,
		Required:    []string{"userId", "total"},
		ForeignKeys: []ForeignKey{{Field: "userId", ReferencedLobbyID: users.ID}},
		Relations:   []Relation{{Name: "orderUser", FromLobbyID: orders.ID, FromField: "userId", ToLobbyID: users.ID}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := CreateYap(path, pass, users.ID, "u2", map[string]any{"email": "a@example.com"}); !errors.Is(err, ErrConstraintViolation) {
		t.Fatalf("unique violation error = %v", err)
	}
	if err := CreateYap(path, pass, orders.ID, "o3", map[string]any{"userId": "missing", "total": 5}); !errors.Is(err, ErrConstraintViolation) {
		t.Fatalf("foreign key violation error = %v", err)
	}
	if err := DeleteYap(path, pass, users.ID, "u1"); !errors.Is(err, ErrConstraintViolation) {
		t.Fatalf("restrict delete error = %v", err)
	}
	rows, err := JoinYaps(path, pass, JoinOptions{Relation: "orderUser", Type: "inner"})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].Right == nil || rows[0].Right.ID != "u1" {
		t.Fatalf("join rows = %+v", rows)
	}
	results, err := AggregateYaps(path, pass, orders.ID, AggregateOptions{Aggregate: "sum", Field: "total", GroupBy: "status"})
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 1 || results[0].Count != 2 || results[0].Value == nil || *results[0].Value != 50 {
		t.Fatalf("aggregate = %+v", results)
	}
	var group string
	if err := json.Unmarshal(results[0].Group, &group); err != nil || group != "paid" {
		t.Fatalf("group = %q err=%v", group, err)
	}
	lobbies, err := ListLobbies(path, pass)
	if err != nil {
		t.Fatal(err)
	}
	if len(lobbies) != 2 {
		t.Fatalf("schema lobby leaked into list: %+v", lobbies)
	}
}
