package core

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// Time series collections live inside the same encrypted project file as
// document collections. A collection is stored as a reserved Lobby whose
// metadata document marks it as a time series collection, and each point is
// one encrypted document in that Lobby. This keeps the V1 file format, backup,
// Doctor and older SDK readers working while giving points a typed API with
// range, latest, aggregate, downsample and retention operations.

const (
	timeSeriesMetaID     = "__rizzbase_time_series__"
	timeSeriesKind       = "rizzbase.timeSeries"
	MaxTimeSeriesPoints  = 1000
	maxTimeSeriesTags    = 16
	maxTimeSeriesNameLen = 256
)

var (
	ErrTimeSeriesNotFound = errors.New("Time series collection not found.")
	ErrTimeSeriesExists   = errors.New("Time series collection already exists.")
	ErrInvalidTimeSeries  = errors.New("Invalid time series input.")
)

type TimeSeriesCollection struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	CreatedAt   time.Time `json:"createdAt"`
	RetentionMs int64     `json:"retentionMs,omitempty"`
	PointCount  int       `json:"pointCount"`
}

type TimeSeriesPoint struct {
	Series    string            `json:"series"`
	Metric    string            `json:"metric,omitempty"`
	Tags      map[string]string `json:"tags,omitempty"`
	Timestamp time.Time         `json:"timestamp"`
	Value     float64           `json:"value"`
}

type TimeSeriesQuery struct {
	Series    string            `json:"series,omitempty"`
	Metric    string            `json:"metric,omitempty"`
	Tags      map[string]string `json:"tags,omitempty"`
	From      *time.Time        `json:"from,omitempty"`
	To        *time.Time        `json:"to,omitempty"`
	Limit     int               `json:"limit,omitempty"`
	Order     string            `json:"order,omitempty"`
	Aggregate string            `json:"aggregate,omitempty"`
	BucketMs  int64             `json:"bucketMs,omitempty"`
}

type TimeSeriesAggregate struct {
	Aggregate string     `json:"aggregate"`
	Count     int        `json:"count"`
	Value     *float64   `json:"value,omitempty"`
	FirstAt   *time.Time `json:"firstAt,omitempty"`
	LastAt    *time.Time `json:"lastAt,omitempty"`
}

type TimeSeriesBucket struct {
	Start     time.Time `json:"start"`
	End       time.Time `json:"end"`
	Aggregate string    `json:"aggregate"`
	Count     int       `json:"count"`
	Value     float64   `json:"value"`
}

type timeSeriesMeta struct {
	Kind        string    `json:"kind"`
	Version     int       `json:"version"`
	Name        string    `json:"name"`
	CreatedAt   time.Time `json:"createdAt"`
	RetentionMs int64     `json:"retentionMs,omitempty"`
}

func CreateTimeSeries(path, passphrase, name string, retentionMs int64, lockWait ...time.Duration) (TimeSeriesCollection, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > maxTimeSeriesNameLen || retentionMs < 0 {
		return TimeSeriesCollection{}, ErrInvalidTimeSeries
	}
	var created TimeSeriesCollection
	err := modifyProject(path, passphrase, func(project *Project) error {
		for _, lobby := range project.Lobbies {
			if meta, ok := decodeTimeSeriesMeta(lobby); ok && strings.EqualFold(meta.Name, name) {
				return ErrTimeSeriesExists
			}
		}
		id, err := newID()
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		meta := timeSeriesMeta{Kind: timeSeriesKind, Version: 1, Name: name, CreatedAt: now, RetentionMs: retentionMs}
		encoded, err := json.Marshal(meta)
		if err != nil {
			return err
		}
		lobby := Lobby{ID: id, Name: name, CreatedAt: now, Yaps: map[string]json.RawMessage{timeSeriesMetaID: encoded}}
		project.Lobbies[id] = lobby
		if err := recordProjectSyncMutation(project, lobbyOperationKey(id), lobby, false); err != nil {
			return err
		}
		if err := recordProjectSyncMutation(project, yapOperationKey(id, timeSeriesMetaID), json.RawMessage(encoded), false); err != nil {
			return err
		}
		created = TimeSeriesCollection{ID: id, Name: name, CreatedAt: now, RetentionMs: retentionMs}
		return nil
	}, lockWait...)
	return created, err
}

func ListTimeSeries(path, passphrase string) ([]TimeSeriesCollection, error) {
	project, err := OpenProject(path, passphrase)
	if err != nil {
		return nil, err
	}
	return listTimeSeries(project), nil
}

func listTimeSeries(project *Project) []TimeSeriesCollection {
	collections := []TimeSeriesCollection{}
	for _, lobby := range project.Lobbies {
		if meta, ok := decodeTimeSeriesMeta(lobby); ok {
			collections = append(collections, collectionFromMeta(lobby, meta))
		}
	}
	sort.Slice(collections, func(i, j int) bool { return collections[i].Name < collections[j].Name })
	return collections
}

func DeleteTimeSeries(path, passphrase, collectionID string, lockWait ...time.Duration) error {
	if !validID(collectionID) {
		return ErrInvalidTimeSeries
	}
	return modifyProject(path, passphrase, func(project *Project) error {
		lobby, exists := project.Lobbies[collectionID]
		if !exists {
			return ErrTimeSeriesNotFound
		}
		if _, ok := decodeTimeSeriesMeta(lobby); !ok {
			return ErrTimeSeriesNotFound
		}
		delete(project.Lobbies, collectionID)
		return recordProjectSyncMutation(project, lobbyOperationKey(collectionID), nil, true)
	}, lockWait...)
}

// AppendTimeSeriesPoints appends a batch atomically. A point with the same
// series, metric, tags and timestamp as an existing point replaces its value,
// so replaying a batch is safe. Retention, when set on the collection, prunes
// points older than the newest point in the collection minus the retention.
func AppendTimeSeriesPoints(path, passphrase, collectionID string, points []TimeSeriesPoint, lockWait ...time.Duration) ([]TimeSeriesPoint, error) {
	if !validID(collectionID) || len(points) == 0 || len(points) > MaxTimeSeriesPoints {
		return nil, ErrInvalidTimeSeries
	}
	normalized := make([]TimeSeriesPoint, len(points))
	for i, point := range points {
		clean, err := normalizeTimeSeriesPoint(point)
		if err != nil {
			return nil, err
		}
		normalized[i] = clean
	}
	err := modifyProject(path, passphrase, func(project *Project) error {
		lobby, exists := project.Lobbies[collectionID]
		if !exists {
			return ErrTimeSeriesNotFound
		}
		meta, ok := decodeTimeSeriesMeta(lobby)
		if !ok {
			return ErrTimeSeriesNotFound
		}
		if lobby.Yaps == nil {
			lobby.Yaps = map[string]json.RawMessage{}
		}
		for _, point := range normalized {
			encoded, err := json.Marshal(point)
			if err != nil {
				return err
			}
			id := timeSeriesPointID(point)
			lobby.Yaps[id] = encoded
			if err := recordProjectSyncMutation(project, yapOperationKey(collectionID, id), json.RawMessage(encoded), false); err != nil {
				return err
			}
		}
		project.Lobbies[collectionID] = lobby
		if meta.RetentionMs > 0 {
			stored, err := decodeTimeSeriesPoints(lobby)
			if err != nil {
				return err
			}
			if len(stored) > 0 {
				newest := stored[len(stored)-1].Timestamp
				cutoff := newest.Add(-time.Duration(meta.RetentionMs) * time.Millisecond)
				if _, err := pruneTimeSeriesLobby(project, collectionID, cutoff); err != nil {
					return err
				}
			}
		}
		return nil
	}, lockWait...)
	if err != nil {
		return nil, err
	}
	sortTimeSeriesPoints(normalized, "asc")
	return normalized, nil
}

func QueryTimeSeries(path, passphrase, collectionID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	points, err := matchingTimeSeriesPoints(path, passphrase, collectionID, query)
	if err != nil {
		return nil, err
	}
	order := query.Order
	if order == "" {
		order = "asc"
	}
	sortTimeSeriesPoints(points, order)
	if query.Limit > 0 && len(points) > query.Limit {
		points = points[:query.Limit]
	}
	return points, nil
}

// LatestTimeSeries returns the newest point for each series, metric and tag
// set that matches the query. Limit caps how many series are returned.
func LatestTimeSeries(path, passphrase, collectionID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	points, err := matchingTimeSeriesPoints(path, passphrase, collectionID, query)
	if err != nil {
		return nil, err
	}
	latest := map[string]TimeSeriesPoint{}
	for _, point := range points {
		key := timeSeriesSeriesKey(point)
		if current, exists := latest[key]; !exists || point.Timestamp.After(current.Timestamp) {
			latest[key] = point
		}
	}
	result := make([]TimeSeriesPoint, 0, len(latest))
	for _, point := range latest {
		result = append(result, point)
	}
	order := query.Order
	if order == "" {
		order = "desc"
	}
	sortTimeSeriesPoints(result, order)
	if query.Limit > 0 && len(result) > query.Limit {
		result = result[:query.Limit]
	}
	return result, nil
}

func AggregateTimeSeries(path, passphrase, collectionID string, query TimeSeriesQuery) (TimeSeriesAggregate, error) {
	aggregate := strings.ToLower(strings.TrimSpace(query.Aggregate))
	if aggregate == "" {
		aggregate = "avg"
	}
	if !validTimeSeriesAggregate(aggregate) {
		return TimeSeriesAggregate{}, ErrInvalidTimeSeries
	}
	points, err := matchingTimeSeriesPoints(path, passphrase, collectionID, query)
	if err != nil {
		return TimeSeriesAggregate{}, err
	}
	result := TimeSeriesAggregate{Aggregate: aggregate, Count: len(points)}
	if len(points) == 0 {
		return result, nil
	}
	sortTimeSeriesPoints(points, "asc")
	first := points[0].Timestamp
	last := points[len(points)-1].Timestamp
	result.FirstAt = &first
	result.LastAt = &last
	value := aggregateTimeSeriesValue(points, aggregate)
	result.Value = &value
	return result, nil
}

// DownsampleTimeSeries groups matching points into fixed time buckets aligned
// to the Unix epoch and aggregates each bucket. Empty buckets are omitted.
func DownsampleTimeSeries(path, passphrase, collectionID string, query TimeSeriesQuery) ([]TimeSeriesBucket, error) {
	aggregate := strings.ToLower(strings.TrimSpace(query.Aggregate))
	if aggregate == "" {
		aggregate = "avg"
	}
	if !validTimeSeriesAggregate(aggregate) || query.BucketMs <= 0 {
		return nil, ErrInvalidTimeSeries
	}
	points, err := matchingTimeSeriesPoints(path, passphrase, collectionID, query)
	if err != nil {
		return nil, err
	}
	bucketDuration := time.Duration(query.BucketMs) * time.Millisecond
	grouped := map[int64][]TimeSeriesPoint{}
	for _, point := range points {
		start := point.Timestamp.Truncate(bucketDuration).UnixMilli()
		grouped[start] = append(grouped[start], point)
	}
	starts := make([]int64, 0, len(grouped))
	for start := range grouped {
		starts = append(starts, start)
	}
	sort.Slice(starts, func(i, j int) bool { return starts[i] < starts[j] })
	buckets := make([]TimeSeriesBucket, 0, len(starts))
	for _, startMs := range starts {
		group := grouped[startMs]
		sortTimeSeriesPoints(group, "asc")
		start := time.UnixMilli(startMs).UTC()
		buckets = append(buckets, TimeSeriesBucket{
			Start: start, End: start.Add(bucketDuration), Aggregate: aggregate,
			Count: len(group), Value: aggregateTimeSeriesValue(group, aggregate),
		})
	}
	if query.Limit > 0 && len(buckets) > query.Limit {
		buckets = buckets[:query.Limit]
	}
	return buckets, nil
}

// PruneTimeSeries deletes points with a timestamp before the cutoff and
// returns how many points were removed.
func PruneTimeSeries(path, passphrase, collectionID string, before time.Time, lockWait ...time.Duration) (int, error) {
	if !validID(collectionID) || before.IsZero() {
		return 0, ErrInvalidTimeSeries
	}
	pruned := 0
	err := modifyProject(path, passphrase, func(project *Project) error {
		lobby, exists := project.Lobbies[collectionID]
		if !exists {
			return ErrTimeSeriesNotFound
		}
		if _, ok := decodeTimeSeriesMeta(lobby); !ok {
			return ErrTimeSeriesNotFound
		}
		count, err := pruneTimeSeriesLobby(project, collectionID, before.UTC())
		pruned = count
		return err
	}, lockWait...)
	return pruned, err
}

func pruneTimeSeriesLobby(project *Project, collectionID string, cutoff time.Time) (int, error) {
	lobby := project.Lobbies[collectionID]
	pruned := 0
	for id, raw := range lobby.Yaps {
		if id == timeSeriesMetaID {
			continue
		}
		var point TimeSeriesPoint
		if err := json.Unmarshal(raw, &point); err != nil {
			return pruned, fmt.Errorf("decode time series point: %w", err)
		}
		if point.Timestamp.Before(cutoff) {
			delete(lobby.Yaps, id)
			pruned++
			if err := recordProjectSyncMutation(project, yapOperationKey(collectionID, id), nil, true); err != nil {
				return pruned, err
			}
		}
	}
	project.Lobbies[collectionID] = lobby
	return pruned, nil
}

func matchingTimeSeriesPoints(path, passphrase, collectionID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	if !validID(collectionID) || query.Limit < 0 || query.BucketMs < 0 {
		return nil, ErrInvalidTimeSeries
	}
	if query.Order != "" && query.Order != "asc" && query.Order != "desc" {
		return nil, ErrInvalidTimeSeries
	}
	if query.From != nil && query.To != nil && query.To.Before(*query.From) {
		return nil, ErrInvalidTimeSeries
	}
	if len(query.Tags) > maxTimeSeriesTags {
		return nil, ErrInvalidTimeSeries
	}
	project, err := OpenProject(path, passphrase)
	if err != nil {
		return nil, err
	}
	return matchingTimeSeriesPointsInProject(project, collectionID, query)
}

func matchingTimeSeriesPointsInProject(project *Project, collectionID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	lobby, exists := project.Lobbies[collectionID]
	if !exists {
		return nil, ErrTimeSeriesNotFound
	}
	if _, ok := decodeTimeSeriesMeta(lobby); !ok {
		return nil, ErrTimeSeriesNotFound
	}
	stored, err := decodeTimeSeriesPoints(lobby)
	if err != nil {
		return nil, err
	}
	points := []TimeSeriesPoint{}
	for _, point := range stored {
		if query.Series != "" && point.Series != query.Series {
			continue
		}
		if query.Metric != "" && point.Metric != query.Metric {
			continue
		}
		if query.From != nil && point.Timestamp.Before(query.From.UTC()) {
			continue
		}
		if query.To != nil && point.Timestamp.After(query.To.UTC()) {
			continue
		}
		matches := true
		for key, value := range query.Tags {
			if point.Tags[key] != value {
				matches = false
				break
			}
		}
		if matches {
			points = append(points, point)
		}
	}
	return points, nil
}

func decodeTimeSeriesPoints(lobby Lobby) ([]TimeSeriesPoint, error) {
	points := []TimeSeriesPoint{}
	for id, raw := range lobby.Yaps {
		if id == timeSeriesMetaID {
			continue
		}
		var point TimeSeriesPoint
		if err := json.Unmarshal(raw, &point); err != nil {
			return nil, fmt.Errorf("decode time series point: %w", err)
		}
		clean, err := normalizeTimeSeriesPoint(point)
		if err != nil {
			return nil, err
		}
		points = append(points, clean)
	}
	sortTimeSeriesPoints(points, "asc")
	return points, nil
}

func normalizeTimeSeriesPoint(point TimeSeriesPoint) (TimeSeriesPoint, error) {
	point.Series = strings.TrimSpace(point.Series)
	point.Metric = strings.TrimSpace(point.Metric)
	if point.Series == "" || len(point.Series) > maxTimeSeriesNameLen || len(point.Metric) > maxTimeSeriesNameLen {
		return TimeSeriesPoint{}, ErrInvalidTimeSeries
	}
	if point.Timestamp.IsZero() || math.IsNaN(point.Value) || math.IsInf(point.Value, 0) {
		return TimeSeriesPoint{}, ErrInvalidTimeSeries
	}
	if len(point.Tags) > maxTimeSeriesTags {
		return TimeSeriesPoint{}, ErrInvalidTimeSeries
	}
	if len(point.Tags) == 0 {
		point.Tags = nil
	} else {
		tags := make(map[string]string, len(point.Tags))
		for key, value := range point.Tags {
			key = strings.TrimSpace(key)
			if key == "" || len(key) > 128 || len(value) > 256 {
				return TimeSeriesPoint{}, ErrInvalidTimeSeries
			}
			tags[key] = value
		}
		point.Tags = tags
	}
	point.Timestamp = point.Timestamp.UTC()
	return point, nil
}

func decodeTimeSeriesMeta(lobby Lobby) (timeSeriesMeta, bool) {
	raw, exists := lobby.Yaps[timeSeriesMetaID]
	if !exists {
		return timeSeriesMeta{}, false
	}
	var meta timeSeriesMeta
	if err := json.Unmarshal(raw, &meta); err != nil {
		return timeSeriesMeta{}, false
	}
	if meta.Kind != timeSeriesKind || meta.Version != 1 || strings.TrimSpace(meta.Name) == "" {
		return timeSeriesMeta{}, false
	}
	return meta, true
}

func collectionFromMeta(lobby Lobby, meta timeSeriesMeta) TimeSeriesCollection {
	count := len(lobby.Yaps) - 1
	if count < 0 {
		count = 0
	}
	return TimeSeriesCollection{
		ID: lobby.ID, Name: meta.Name, CreatedAt: meta.CreatedAt,
		RetentionMs: meta.RetentionMs, PointCount: count,
	}
}

func timeSeriesPointID(point TimeSeriesPoint) string {
	sum := sha256.Sum256([]byte(timeSeriesSeriesKey(point) + "\x00" + point.Timestamp.Format(time.RFC3339Nano)))
	return "ts_" + hex.EncodeToString(sum[:16])
}

func timeSeriesSeriesKey(point TimeSeriesPoint) string {
	keys := make([]string, 0, len(point.Tags))
	for key := range point.Tags {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var builder strings.Builder
	builder.WriteString(point.Series)
	builder.WriteByte(0)
	builder.WriteString(point.Metric)
	for _, key := range keys {
		builder.WriteByte(0)
		builder.WriteString(key)
		builder.WriteByte('=')
		builder.WriteString(point.Tags[key])
	}
	return builder.String()
}

func sortTimeSeriesPoints(points []TimeSeriesPoint, order string) {
	sort.SliceStable(points, func(i, j int) bool {
		if !points[i].Timestamp.Equal(points[j].Timestamp) {
			if order == "desc" {
				return points[i].Timestamp.After(points[j].Timestamp)
			}
			return points[i].Timestamp.Before(points[j].Timestamp)
		}
		return timeSeriesSeriesKey(points[i]) < timeSeriesSeriesKey(points[j])
	})
}

func validTimeSeriesAggregate(aggregate string) bool {
	switch aggregate {
	case "count", "sum", "avg", "min", "max", "first", "last":
		return true
	default:
		return false
	}
}

func aggregateTimeSeriesValue(points []TimeSeriesPoint, aggregate string) float64 {
	switch aggregate {
	case "count":
		return float64(len(points))
	case "first":
		return points[0].Value
	case "last":
		return points[len(points)-1].Value
	}
	sum := 0.0
	minimum := points[0].Value
	maximum := points[0].Value
	for _, point := range points {
		sum += point.Value
		if point.Value < minimum {
			minimum = point.Value
		}
		if point.Value > maximum {
			maximum = point.Value
		}
	}
	switch aggregate {
	case "sum":
		return sum
	case "avg":
		return sum / float64(len(points))
	case "min":
		return minimum
	case "max":
		return maximum
	default:
		return 0
	}
}
