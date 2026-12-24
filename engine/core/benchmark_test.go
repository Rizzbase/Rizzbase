package core

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	rizzcrypto "rizzbase/engine/crypto"
)

const benchmarkPassphrase = "rizzbase-benchmark-only"

var benchmarkYapCounts = []int{100, 1000, 5000, 10000, 20000}

func benchmarkProject(b *testing.B, yapCount int) (string, string, string) {
	return benchmarkProjectStorage(b, yapCount, false)
}

func benchmarkProjectStorage(b *testing.B, yapCount int, paged bool) (string, string, string) {
	b.Helper()
	path := filepath.Join(b.TempDir(), "benchmark.rizz")
	create := CreateProject
	if paged {
		create = CreateProjectPaged
	}
	_, err := create(path, "Benchmark", benchmarkPassphrase)
	if err != nil {
		b.Fatal(err)
	}
	lobby, err := CreateLobby(path, benchmarkPassphrase, "Benchmark lobby")
	if err != nil {
		b.Fatal(err)
	}
	for start := 0; start < yapCount; start += MaxBulkYaps {
		end := start + MaxBulkYaps
		if end > yapCount {
			end = yapCount
		}
		batch := make([]YapInput, 0, end-start)
		for i := start; i < end; i++ {
			batch = append(batch, YapInput{
				ID: fmt.Sprintf("yap-%08d", i),
				Data: json.RawMessage(fmt.Sprintf(
					`{"group":"group-%02d","score":%d,"payload":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}`,
					i%20, i,
				)),
			})
		}
		if _, err := CreateYaps(path, benchmarkPassphrase, lobby.ID, batch); err != nil {
			b.Fatal(err)
		}
	}
	return path, lobby.ID, fmt.Sprintf("yap-%08d", 0)
}

func benchmarkBySize(b *testing.B, run func(*testing.B, int, string, string, string)) {
	b.Helper()
	for _, yapCount := range benchmarkYapCounts {
		b.Run(fmt.Sprintf("Yaps=%d", yapCount), func(b *testing.B) {
			// Benchmarks pay the production KDF cost so timings include the
			// derivation users pay; TestMain lowers it for ordinary tests.
			rizzcrypto.Iterations = rizzcrypto.DefaultIterations
			b.Cleanup(func() { rizzcrypto.Iterations = testIterations })
			b.StopTimer()
			path, lobbyID, yapID := benchmarkProject(b, yapCount)
			info, err := os.Stat(path)
			if err != nil {
				b.Fatal(err)
			}
			b.SetBytes(info.Size())
			b.ReportMetric(float64(info.Size()), "project_bytes")
			b.ReportAllocs()
			b.StartTimer()
			run(b, yapCount, path, lobbyID, yapID)
		})
	}
}

func BenchmarkOpenProject(b *testing.B) {
	benchmarkBySize(b, func(b *testing.B, _ int, path, _, _ string) {
		for i := 0; i < b.N; i++ {
			if _, err := OpenProject(path, benchmarkPassphrase); err != nil {
				b.Fatal(err)
			}
		}
	})
}

func BenchmarkQueryYapPage(b *testing.B) {
	benchmarkBySize(b, func(b *testing.B, yapCount int, path, lobbyID, _ string) {
		limit := 100
		if limit > yapCount {
			limit = yapCount
		}
		options := QueryOptions{
			Where:   []Filter{{Field: "score", Operator: ">=", Value: json.RawMessage("0")}},
			OrderBy: &OrderBy{Field: "score", Direction: "desc"},
			Limit:   &limit,
		}
		for i := 0; i < b.N; i++ {
			if _, err := QueryYapPage(path, benchmarkPassphrase, lobbyID, options); err != nil {
				b.Fatal(err)
			}
		}
	})
}

// BenchmarkQueryYapPageIndexed returns the same top page as
// BenchmarkQueryYapPage at the same sizes, but the range filter narrows to
// the highest scores through the encrypted index sidecar, so only those
// candidates are verified against their documents. Index creation is setup
// and stays outside the timed loop; each timed query still pays to decrypt
// the sidecar and the project, because neither format supports fetching a
// single document without decrypting its container.
func BenchmarkQueryYapPageIndexed(b *testing.B) {
	benchmarkBySize(b, func(b *testing.B, yapCount int, path, lobbyID, _ string) {
		b.StopTimer()
		if err := CreateProjectIndex(path, benchmarkPassphrase, "score", "score"); err != nil {
			b.Fatal(err)
		}
		limit := 100
		if limit > yapCount {
			limit = yapCount
		}
		options := QueryOptions{
			Where: []Filter{{
				Field:    "score",
				Operator: ">=",
				Value:    json.RawMessage(fmt.Sprintf("%d", yapCount-limit)),
			}},
			OrderBy: &OrderBy{Field: "score", Direction: "desc"},
			Limit:   &limit,
		}
		b.StartTimer()
		for i := 0; i < b.N; i++ {
			page, err := QueryYapPage(path, benchmarkPassphrase, lobbyID, options)
			if err != nil {
				b.Fatal(err)
			}
			if len(page.Yaps) != limit {
				b.Fatalf("indexed query returned %d Yaps, want %d", len(page.Yaps), limit)
			}
		}
	})
}

func BenchmarkUpdateYap(b *testing.B) {
	benchmarkBySize(b, func(b *testing.B, _ int, path, lobbyID, yapID string) {
		for i := 0; i < b.N; i++ {
			if err := UpdateYap(path, benchmarkPassphrase, lobbyID, yapID, map[string]any{
				"group":   "group-00",
				"score":   i,
				"payload": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
			}, time.Second); err != nil {
				b.Fatal(err)
			}
		}
	})
}

// BenchmarkUpdateYapPaged updates the last Yap in a paged project, so
// unchanged leading pages can be reused instead of rewritten.
func BenchmarkUpdateYapPaged(b *testing.B) {
	for _, yapCount := range benchmarkYapCounts {
		b.Run(fmt.Sprintf("Yaps=%d", yapCount), func(b *testing.B) {
			rizzcrypto.Iterations = rizzcrypto.DefaultIterations
			b.Cleanup(func() { rizzcrypto.Iterations = testIterations })
			b.StopTimer()
			path, lobbyID, _ := benchmarkProjectStorage(b, yapCount, true)
			lastID := fmt.Sprintf("yap-%08d", yapCount-1)
			b.ReportAllocs()
			b.StartTimer()
			for i := 0; i < b.N; i++ {
				if err := UpdateYap(path, benchmarkPassphrase, lobbyID, lastID, map[string]any{
					"group":   "group-00",
					"score":   i,
					"payload": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
				}, time.Second); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// BenchmarkMarshalProject10000 and BenchmarkDecodeProject10000 isolate the
// project document codec from the KDF, encryption, and Brainrot layers so
// codec regressions stay visible in numbers users cannot see end to end.
func benchmarkCodecProject() *Project {
	project := &Project{
		Version:   1,
		Name:      "Benchmark",
		CreatedAt: time.Unix(0, 0).UTC(),
		Lobbies: map[string]Lobby{
			"lobby": {
				ID:        "lobby",
				Name:      "Benchmark lobby",
				CreatedAt: time.Unix(0, 0).UTC(),
				Yaps:      make(map[string]json.RawMessage, 10000),
			},
		},
	}
	for i := 0; i < 10000; i++ {
		project.Lobbies["lobby"].Yaps[fmt.Sprintf("yap-%08d", i)] = json.RawMessage(fmt.Sprintf(
			`{"group":"group-%02d","score":%d,"payload":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}`,
			i%20, i,
		))
	}
	return project
}

func BenchmarkMarshalProject10000(b *testing.B) {
	project := benchmarkCodecProject()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		data, err := marshalProject(project)
		if err != nil {
			b.Fatal(err)
		}
		_ = data
	}
}

func BenchmarkDecodeProject10000(b *testing.B) {
	data, err := marshalProject(benchmarkCodecProject())
	if err != nil {
		b.Fatal(err)
	}
	b.SetBytes(int64(len(data)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		project, err := decodeProject(data)
		if err != nil {
			b.Fatal(err)
		}
		_ = project
	}
}

// BenchmarkSessionGetYap reads through an unlocked session: the KDF and
// full decode are paid once at open, each read is a fingerprint check plus
// a map lookup and copy.
func BenchmarkSessionGetYap(b *testing.B) {
	benchmarkBySize(b, func(b *testing.B, _ int, path, lobbyID, yapID string) {
		b.StopTimer()
		session, err := OpenProjectSession(path, benchmarkPassphrase)
		if err != nil {
			b.Fatal(err)
		}
		defer session.Close()
		b.StartTimer()
		for i := 0; i < b.N; i++ {
			if _, err := session.GetYap(lobbyID, yapID); err != nil {
				b.Fatal(err)
			}
		}
	})
}
