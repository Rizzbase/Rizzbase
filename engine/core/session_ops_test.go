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

func TestProjectSessionWritesReadsAndExternalWriteRetry(t *testing.T) {
	path := filepath.Join(t.TempDir(), "session-ops.rizz")
	if _, err := CreateProject(path, "pharmacy", "test-only"); err != nil {
		t.Fatal(err)
	}
	session, err := OpenProjectSession(path, "test-only")
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()

	customers, err := session.CreateLobby("customers")
	if err != nil {
		t.Fatal(err)
	}
	receipts, err := session.CreateLobby("receipts")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := session.CreateYaps(customers.ID, []YapInput{
		{ID: "cust-1", Data: json.RawMessage(`{"name":"Ada"}`)},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := session.SetRelationalSchema(RelationalSchema{
		LobbyID:     receipts.ID,
		Required:    []string{"customerId", "total"},
		ForeignKeys: []ForeignKey{{Field: "customerId", ReferencedLobbyID: customers.ID}},
		Relations:   []Relation{{Name: "receiptCustomer", FromLobbyID: receipts.ID, FromField: "customerId", ToLobbyID: customers.ID}},
	}); err != nil {
		t.Fatal(err)
	}
	if err := session.CreateYap(receipts.ID, "rcpt-1", map[string]any{
		"customerId": "cust-1", "total": 1500, "day": "2026-12-30",
	}); err != nil {
		t.Fatal(err)
	}
	// Constraint violation writes nothing.
	if err := session.CreateYap(receipts.ID, "rcpt-bad", map[string]any{
		"customerId": "missing", "total": 10, "day": "2026-12-30",
	}); !errors.Is(err, ErrConstraintViolation) {
		t.Fatalf("foreign key violation error = %v", err)
	}
	if _, err := session.GetYap(receipts.ID, "rcpt-bad"); !errors.Is(err, ErrYapNotFound) {
		t.Fatalf("violating yap was written: %v", err)
	}
	rows, err := session.JoinYaps(JoinOptions{Relation: "receiptCustomer"})
	if err != nil || len(rows) != 1 || rows[0].Right == nil {
		t.Fatalf("JoinYaps = %+v, %v", rows, err)
	}
	aggregates, err := session.AggregateYaps(receipts.ID, AggregateOptions{
		Aggregate: "sum", Field: "total", GroupBy: "day",
	})
	if err != nil || len(aggregates) != 1 || aggregates[0].Value == nil || *aggregates[0].Value != 1500 {
		t.Fatalf("AggregateYaps = %+v, %v", aggregates, err)
	}
	stock, err := session.CreateTimeSeries("stock", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := session.AppendTimeSeriesPoints(stock.ID, []TimeSeriesPoint{
		{Series: "paracetamol", Timestamp: time.Date(2026, 12, 30, 9, 0, 0, 0, time.UTC), Value: 40},
		{Series: "paracetamol", Timestamp: time.Date(2026, 12, 30, 10, 0, 0, 0, time.UTC), Value: 38},
	}); err != nil {
		t.Fatal(err)
	}
	latest, err := session.LatestTimeSeries(stock.ID, TimeSeriesQuery{})
	if err != nil || len(latest) != 1 || latest[0].Value != 38 {
		t.Fatalf("LatestTimeSeries = %+v, %v", latest, err)
	}

	// External write, then a session write must retry on fresh state
	// rather than overwrite the external record.
	if err := CreateYap(path, "test-only", receipts.ID, "rcpt-external", map[string]any{
		"customerId": "cust-1", "total": 700, "day": "2026-12-30",
	}); err != nil {
		t.Fatal(err)
	}
	if err := session.UpdateYap(receipts.ID, "rcpt-1", map[string]any{
		"customerId": "cust-1", "total": 1600, "day": "2026-12-30",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := session.GetYap(receipts.ID, "rcpt-external"); err != nil {
		t.Fatalf("external write lost after session write: %v", err)
	}

	// Legacy path reads the session written file, and raw bytes stay sealed.
	data, err := GetYap(path, "test-only", receipts.ID, "rcpt-1")
	if err != nil || !strings.Contains(string(data), "1600") {
		t.Fatalf("legacy GetYap = %s, %v", data, err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "Ada") || strings.Contains(string(raw), "cust-1") {
		t.Fatal("raw project bytes expose record text")
	}
	if _, err := OpenProjectSession(path, "wrong-passphrase"); err == nil {
		t.Fatal("wrong passphrase unlocked the session")
	}
}
