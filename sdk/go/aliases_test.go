package rizzbase

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// The neutral names are type aliases, so values move between the two
// spellings without conversion and DocumentQuery keeps YapQuery's methods.
func TestNeutralAliasesAreTypeAliases(t *testing.T) {
	var collection Collection = Lobby{ID: "notes"}
	var lobby Lobby = collection
	if lobby.ID != "notes" {
		t.Fatalf("Collection/Lobby alias lost data: %+v", lobby)
	}
	var document Document = Yap{ID: "entry"}
	var yap Yap = document
	if yap.ID != "entry" {
		t.Fatalf("Document/Yap alias lost data: %+v", yap)
	}
	var input DocumentInput = YapInput{ID: "entry", Data: 1}
	var yapInput YapInput = input
	if yapInput.ID != "entry" {
		t.Fatalf("DocumentInput/YapInput alias lost data: %+v", yapInput)
	}

	db, err := New(filepath.Join(t.TempDir(), "aliases.rizz"), "secret")
	if err != nil {
		t.Fatal(err)
	}
	var query DocumentQuery = db.QueryCollection("notes").
		Where("score", GreaterEqual, 1).
		OrderBy("score", Descending).
		Limit(5).
		After("cursor")
	var yapQuery YapQuery = query
	_ = yapQuery
	var exec func(context.Context) ([]Document, error) = query.Exec
	var execPage func(context.Context) (*QueryPage, error) = query.ExecPage
	_ = exec
	_ = execPage
}

func TestNeutralBatchOperationsMarshalCanonically(t *testing.T) {
	for _, test := range []struct {
		mutation BatchMutation
		want     map[string]any
	}{
		{
			BatchMutation{Operation: "collection.create", LobbyID: "notes", Name: "Notes"},
			map[string]any{"operation": "lobby.create", "lobbyId": "notes", "name": "Notes"},
		},
		{
			BatchMutation{Operation: "collection.update", LobbyID: "notes", Name: "Renamed"},
			map[string]any{"operation": "lobby.update", "lobbyId": "notes", "name": "Renamed"},
		},
		{
			BatchMutation{Operation: "collection.delete", LobbyID: "notes"},
			map[string]any{"operation": "lobby.delete", "lobbyId": "notes"},
		},
		{
			BatchMutation{Operation: "document.create", LobbyID: "notes", YapID: "entry", Data: map[string]any{"score": float64(1)}},
			map[string]any{"operation": "yap.create", "lobbyId": "notes", "yapId": "entry", "data": map[string]any{"score": float64(1)}},
		},
		{
			BatchMutation{Operation: "document.update", LobbyID: "notes", YapID: "entry", Data: nil},
			map[string]any{"operation": "yap.update", "lobbyId": "notes", "yapId": "entry", "data": nil},
		},
		{
			BatchMutation{Operation: "document.delete", LobbyID: "notes", YapID: "entry"},
			map[string]any{"operation": "yap.delete", "lobbyId": "notes", "yapId": "entry"},
		},
	} {
		if err := validateBatchMutation(test.mutation); err != nil {
			t.Errorf("validateBatchMutation(%s) = %v", test.mutation.Operation, err)
		}
		raw, err := json.Marshal(test.mutation)
		if err != nil {
			t.Fatalf("MarshalJSON(%s) = %v", test.mutation.Operation, err)
		}
		var got map[string]any
		if err := json.Unmarshal(raw, &got); err != nil {
			t.Fatal(err)
		}
		if fmt.Sprintf("%v", got) != fmt.Sprintf("%v", test.want) {
			t.Errorf("MarshalJSON(%s) = %s, want %v", test.mutation.Operation, raw, test.want)
		}
	}

	for _, mutation := range []BatchMutation{
		{Operation: "collection.create", LobbyID: "notes", Name: " "},
		{Operation: "collection.delete", LobbyID: "notes", Name: "extra"},
		{Operation: "document.create", LobbyID: "notes"},
		{Operation: "document.delete", LobbyID: "notes", YapID: "entry", Data: true},
		{Operation: "documents.create", LobbyID: "notes", YapID: "entry"},
	} {
		if err := validateBatchMutation(mutation); !hasCode(err, CodeInvalidArgument) {
			t.Errorf("validateBatchMutation(%+v) error = %v, want INVALID_ARGUMENT", mutation, err)
		}
	}
	if _, err := json.Marshal(BatchMutation{Operation: "collection.frobnicate", LobbyID: "notes"}); err == nil {
		t.Error("MarshalJSON(unknown neutral operation) succeeded, want error")
	}
}

// Neutral methods delegate to the same engine operations as their
// Lobby/Yap counterparts.
func TestNeutralMethodsDelegateToEngine(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture executable")
	}
	dir := t.TempDir()
	logPath := filepath.Join(dir, "requests.jsonl")
	binary := filepath.Join(dir, "alias-engine")
	script := fmt.Sprintf(`#!/bin/bash
if [[ "$1" == "--version" ]]; then
  printf '{"version":"1.3.0","projectFormatVersion":2}\n'
  exit 0
fi
input=$(cat)
printf '%%s\n' "$input" >> %s
case "$input" in
  *'"operation":"lobby.create"'*)
    printf '{"ok":true,"lobby":{"id":"notes","name":"notes","createdAt":"2024-01-01T00:00:00Z","yaps":{}}}\n' ;;
  *'"operation":"lobby.list"'*)
    printf '{"ok":true,"lobbies":[{"id":"notes","name":"notes","createdAt":"2024-01-01T00:00:00Z","yaps":{}}]}\n' ;;
  *'"operation":"yap.bulkCreate"'*)
    printf '{"ok":true,"yaps":[{"id":"one","data":{"score":1}},{"id":"two","data":{"score":2}}]}\n' ;;
  *'"operation":"yap.create"'*|*'"operation":"yap.update"'*)
    printf '{"ok":true,"yap":{"id":"entry","data":{"score":1}}}\n' ;;
  *'"operation":"yap.get"'*)
    printf '{"ok":true,"data":{"score":1}}\n' ;;
  *'"operation":"yap.query"'*'"limit":1'*)
    printf '{"ok":true,"page":{"yaps":[{"id":"entry","data":{"score":1}}],"nextCursor":"next"}}\n' ;;
  *'"operation":"yap.list"'*|*'"operation":"yap.query"'*)
    printf '{"ok":true,"yaps":[{"id":"entry","data":{"score":1}}]}\n' ;;
  *)
    printf '{"ok":true}\n' ;;
esac
`, shellQuote(logPath))
	if err := os.WriteFile(binary, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	db, err := New(filepath.Join(dir, "aliases.rizz"), "secret", WithBinaryPath(binary))
	if err != nil {
		t.Fatal(err)
	}

	collection, err := db.CreateCollection(ctx, "notes")
	if err != nil || collection.ID != "notes" {
		t.Fatalf("CreateCollection() = %+v, %v", collection, err)
	}
	collections, err := db.ListCollections(ctx)
	if err != nil || len(collections) != 1 || collections[0].ID != "notes" {
		t.Fatalf("ListCollections() = %+v, %v", collections, err)
	}
	document, err := db.CreateDocument(ctx, "notes", "entry", map[string]any{"score": 1})
	if err != nil || document.ID != "entry" {
		t.Fatalf("CreateDocument() = %+v, %v", document, err)
	}
	documents, err := db.CreateDocuments(ctx, "notes", []DocumentInput{
		{ID: "one", Data: map[string]any{"score": 1}},
		{ID: "two", Data: map[string]any{"score": 2}},
	})
	if err != nil || len(documents) != 2 {
		t.Fatalf("CreateDocuments() = %+v, %v", documents, err)
	}
	raw, err := db.GetDocument(ctx, "notes", "entry")
	if err != nil || string(raw) != `{"score":1}` {
		t.Fatalf("GetDocument() = %s, %v", raw, err)
	}
	listed, err := db.ListDocuments(ctx, "notes")
	if err != nil || len(listed) != 1 || listed[0].ID != "entry" {
		t.Fatalf("ListDocuments() = %+v, %v", listed, err)
	}
	updated, err := db.UpdateDocument(ctx, "notes", "entry", map[string]any{"score": 2})
	if err != nil || updated.ID != "entry" {
		t.Fatalf("UpdateDocument() = %+v, %v", updated, err)
	}
	queried, err := db.QueryDocuments(ctx, "notes", QueryOptions{})
	if err != nil || len(queried) != 1 {
		t.Fatalf("QueryDocuments() = %+v, %v", queried, err)
	}
	limit := 1
	page, err := db.QueryDocumentPage(ctx, "notes", QueryOptions{Limit: &limit})
	if err != nil || len(page.Yaps) != 1 || page.NextCursor != "next" {
		t.Fatalf("QueryDocumentPage() = %+v, %v", page, err)
	}
	built, err := db.QueryCollection("notes").Where("score", GreaterEqual, 1).Exec(ctx)
	if err != nil || len(built) != 1 {
		t.Fatalf("QueryCollection().Exec() = %+v, %v", built, err)
	}
	if err := db.DeleteDocument(ctx, "notes", "entry"); err != nil {
		t.Fatalf("DeleteDocument() = %v", err)
	}
	if err := db.DeleteCollection(ctx, "notes"); err != nil {
		t.Fatalf("DeleteCollection() = %v", err)
	}
	if err := db.ApplyBatch(ctx, []BatchMutation{
		{Operation: "collection.create", LobbyID: "batch", Name: "Batch"},
		{Operation: "document.create", LobbyID: "batch", YapID: "entry", Data: true},
	}); err != nil {
		t.Fatalf("ApplyBatch(neutral) = %v", err)
	}

	logged, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`"operation":"lobby.create"`, `"operation":"lobby.list"`, `"operation":"lobby.delete"`,
		`"operation":"yap.create"`, `"operation":"yap.bulkCreate"`, `"operation":"yap.get"`,
		`"operation":"yap.list"`, `"operation":"yap.update"`, `"operation":"yap.delete"`,
		`"operation":"yap.query"`, `"operation":"project.batch"`,
	} {
		if !strings.Contains(string(logged), want) {
			t.Errorf("fixture request log missing %s: %s", want, logged)
		}
	}
	for _, unwanted := range []string{"collection.create", "document.create"} {
		if strings.Contains(string(logged), unwanted) {
			t.Errorf("neutral operation %s reached the engine unmapped: %s", unwanted, logged)
		}
	}
}
