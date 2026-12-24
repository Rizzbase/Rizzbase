package core

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestProjectSessionReadsCacheAndPicksUpExternalWrites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "session.rizz")
	if _, err := CreateProject(path, "session", "test-only"); err != nil {
		t.Fatal(err)
	}
	lobby, err := CreateLobby(path, "test-only", "notes")
	if err != nil {
		t.Fatal(err)
	}
	if err := CreateYap(path, "test-only", lobby.ID, "one", map[string]any{"n": 1}); err != nil {
		t.Fatal(err)
	}

	session, err := OpenProjectSession(path, "test-only")
	if err != nil {
		t.Fatal(err)
	}
	data, err := session.GetYap(lobby.ID, "one")
	if err != nil || !strings.Contains(string(data), `"n":1`) {
		t.Fatalf("GetYap = %s, %v", data, err)
	}
	// Mutating a returned copy must not poison the cache.
	data[0] = 'x'
	again, err := session.GetYap(lobby.ID, "one")
	if err != nil || again[0] != '{' {
		t.Fatalf("cached GetYap after caller mutation = %s, %v", again, err)
	}

	// An external write changes the fingerprint; the next read reopens.
	if err := UpdateYap(path, "test-only", lobby.ID, "one", map[string]any{"n": 2}); err != nil {
		t.Fatal(err)
	}
	updated, err := session.GetYap(lobby.ID, "one")
	if err != nil || !strings.Contains(string(updated), `"n":2`) {
		t.Fatalf("GetYap after external write = %s, %v", updated, err)
	}
	yaps, err := session.ListYaps(lobby.ID)
	if err != nil || len(yaps) != 1 {
		t.Fatalf("ListYaps = %v, %v", yaps, err)
	}
	lobbies, err := session.ListLobbies()
	if err != nil || len(lobbies) != 1 || lobbies[0].ID != lobby.ID {
		t.Fatalf("ListLobbies = %v, %v", lobbies, err)
	}
	project, err := session.Project()
	if err != nil || project.Name != "session" {
		t.Fatalf("Project = %+v, %v", project, err)
	}
	project.Lobbies[lobby.ID].Yaps["one"][0] = 'x'
	clean, err := session.GetYap(lobby.ID, "one")
	if err != nil || clean[0] != '{' {
		t.Fatalf("cache poisoned through Project copy: %s, %v", clean, err)
	}

	session.Close()
	session.Close()
	if _, err := session.GetYap(lobby.ID, "one"); !errors.Is(err, ErrSessionClosed) {
		t.Fatalf("GetYap after Close error = %v", err)
	}
}

func TestProjectSessionWrongPassphraseFails(t *testing.T) {
	path := filepath.Join(t.TempDir(), "session.rizz")
	if _, err := CreateProject(path, "session", "right"); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenProjectSession(path, "wrong"); err == nil {
		t.Fatal("OpenProjectSession with wrong passphrase succeeded")
	}
}

func TestImportProjectDefaultsLargeBackupsToPaged(t *testing.T) {
	dir := t.TempDir()
	large := &Project{
		Version:   1,
		Name:      "large restore",
		CreatedAt: time.Unix(0, 0).UTC(),
		Lobbies: map[string]Lobby{
			"lobby": {
				ID:        "lobby",
				Name:      "notes",
				CreatedAt: time.Unix(0, 0).UTC(),
				Yaps: map[string]json.RawMessage{
					"big": json.RawMessage(`{"payload":"` + strings.Repeat("x", PagedImportThresholdBytes) + `"}`),
				},
			},
		},
	}
	backup, err := marshalProject(large)
	if err != nil {
		t.Fatal(err)
	}
	backupPath := filepath.Join(dir, "backup.json")
	if err := os.WriteFile(backupPath, backup, 0o600); err != nil {
		t.Fatal(err)
	}

	destination := filepath.Join(dir, "restored.rizz")
	if _, err := ImportProject(destination, "test-only", backupPath); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(destination)
	if err != nil {
		t.Fatal(err)
	}
	if !info.IsDir() {
		t.Fatal("large restore did not default to paged storage")
	}
	report := Diagnose(destination, "test-only")
	if !report.Paged || report.ProjectValid == nil || !*report.ProjectValid {
		t.Fatalf("diagnose large restore = %+v", report)
	}
	data, err := GetYap(destination, "test-only", "lobby", "big")
	if err != nil || len(data) < PagedImportThresholdBytes {
		t.Fatalf("GetYap large restore len=%d err=%v", len(data), err)
	}
}

func TestImportProjectKeepsSmallBackupsInOneFile(t *testing.T) {
	dir := t.TempDir()
	small := &Project{
		Version:   1,
		Name:      "small restore",
		CreatedAt: time.Unix(0, 0).UTC(),
		Lobbies:   map[string]Lobby{},
	}
	backup, err := marshalProject(small)
	if err != nil {
		t.Fatal(err)
	}
	backupPath := filepath.Join(dir, "backup.json")
	if err := os.WriteFile(backupPath, backup, 0o600); err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(dir, "restored.rizz")
	if _, err := ImportProject(destination, "test-only", backupPath); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(destination)
	if err != nil {
		t.Fatal(err)
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		t.Fatal("small restore did not stay in a single V1 file")
	}
	if report := Diagnose(destination, "test-only"); report.PagedRecommended {
		t.Fatalf("small project flagged pagedRecommended: %+v", report)
	}
}
