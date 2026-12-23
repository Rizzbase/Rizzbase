package core

import (
	"math"
	"path/filepath"
	"testing"
	"time"
)

func TestTimeSeriesLifecycle(t *testing.T) {
	path := filepath.Join(t.TempDir(), "metrics.rizz")
	if _, err := CreateProject(path, "metrics", "test-only"); err != nil {
		t.Fatal(err)
	}
	collection, err := CreateTimeSeries(path, "test-only", "device readings", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := CreateTimeSeries(path, "test-only", "Device Readings", 0); err == nil {
		t.Fatal("duplicate collection name was accepted")
	}
	base := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	points := []TimeSeriesPoint{
		{Series: "battery", Metric: "percent", Tags: map[string]string{"device": "phone"}, Timestamp: base, Value: 80},
		{Series: "battery", Metric: "percent", Tags: map[string]string{"device": "phone"}, Timestamp: base.Add(time.Minute), Value: 79},
		{Series: "battery", Metric: "percent", Tags: map[string]string{"device": "laptop"}, Timestamp: base.Add(time.Minute), Value: 64},
		{Series: "temperature", Metric: "celsius", Tags: map[string]string{"room": "lab"}, Timestamp: base.Add(2 * time.Minute), Value: 24.5},
	}
	if _, err := AppendTimeSeriesPoints(path, "test-only", collection.ID, points); err != nil {
		t.Fatal(err)
	}
	// Replaying the same point replaces it instead of duplicating it.
	replay := points[1]
	replay.Value = 78
	if _, err := AppendTimeSeriesPoints(path, "test-only", collection.ID, []TimeSeriesPoint{replay}); err != nil {
		t.Fatal(err)
	}
	listed, err := ListTimeSeries(path, "test-only")
	if err != nil || len(listed) != 1 || listed[0].PointCount != 4 {
		t.Fatalf("unexpected collections: %+v %v", listed, err)
	}
	from := base
	to := base.Add(time.Minute)
	ranged, err := QueryTimeSeries(path, "test-only", collection.ID, TimeSeriesQuery{
		Series: "battery", Tags: map[string]string{"device": "phone"}, From: &from, To: &to,
	})
	if err != nil || len(ranged) != 2 || ranged[1].Value != 78 {
		t.Fatalf("unexpected range: %+v %v", ranged, err)
	}
	latest, err := LatestTimeSeries(path, "test-only", collection.ID, TimeSeriesQuery{Series: "battery"})
	if err != nil || len(latest) != 2 {
		t.Fatalf("unexpected latest: %+v %v", latest, err)
	}
	aggregate, err := AggregateTimeSeries(path, "test-only", collection.ID, TimeSeriesQuery{
		Series: "battery", Tags: map[string]string{"device": "phone"}, Aggregate: "avg",
	})
	if err != nil || aggregate.Count != 2 || aggregate.Value == nil || *aggregate.Value != 79 {
		t.Fatalf("unexpected aggregate: %+v %v", aggregate, err)
	}
	buckets, err := DownsampleTimeSeries(path, "test-only", collection.ID, TimeSeriesQuery{
		Series: "battery", BucketMs: int64(time.Minute / time.Millisecond), Aggregate: "sum",
	})
	if err != nil || len(buckets) != 2 || buckets[0].Value != 80 || buckets[1].Value != 142 {
		t.Fatalf("unexpected buckets: %+v %v", buckets, err)
	}
	pruned, err := PruneTimeSeries(path, "test-only", collection.ID, base.Add(time.Minute))
	if err != nil || pruned != 1 {
		t.Fatalf("unexpected prune: %d %v", pruned, err)
	}
	if err := DeleteTimeSeries(path, "test-only", collection.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := QueryTimeSeries(path, "test-only", collection.ID, TimeSeriesQuery{}); err == nil {
		t.Fatal("deleted collection still answered queries")
	}
}

func TestTimeSeriesRetentionAndValidation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "retention.rizz")
	if _, err := CreateProject(path, "retention", "test-only"); err != nil {
		t.Fatal(err)
	}
	collection, err := CreateTimeSeries(path, "test-only", "readings", int64(time.Hour/time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	if _, err := AppendTimeSeriesPoints(path, "test-only", collection.ID, []TimeSeriesPoint{
		{Series: "load", Timestamp: base, Value: 1},
		{Series: "load", Timestamp: base.Add(2 * time.Hour), Value: 2},
	}); err != nil {
		t.Fatal(err)
	}
	points, err := QueryTimeSeries(path, "test-only", collection.ID, TimeSeriesQuery{})
	if err != nil || len(points) != 1 || points[0].Value != 2 {
		t.Fatalf("retention did not prune: %+v %v", points, err)
	}
	if _, err := AppendTimeSeriesPoints(path, "test-only", collection.ID, []TimeSeriesPoint{
		{Series: "load", Timestamp: base, Value: math.NaN()},
	}); err == nil {
		t.Fatal("NaN point was accepted")
	}
	if _, err := AggregateTimeSeries(path, "test-only", collection.ID, TimeSeriesQuery{Aggregate: "median"}); err == nil {
		t.Fatal("unknown aggregate was accepted")
	}
}
