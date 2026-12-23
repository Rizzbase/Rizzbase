package rizzbase

import (
	"context"
	"math"
	"strings"
	"time"
)

// TimeSeriesCollection is a named set of timestamped points inside the same
// encrypted project file as document collections. RetentionMs of zero keeps
// points until they are pruned or the collection is deleted.
type TimeSeriesCollection struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	CreatedAt   time.Time `json:"createdAt"`
	RetentionMs int64     `json:"retentionMs,omitempty"`
	PointCount  int       `json:"pointCount"`
}

// TimeSeriesPoint is one timestamped value. Series names the stream, Metric
// names what was measured, and Tags separate devices, rooms or accounts.
type TimeSeriesPoint struct {
	Series    string            `json:"series"`
	Metric    string            `json:"metric,omitempty"`
	Tags      map[string]string `json:"tags,omitempty"`
	Timestamp time.Time         `json:"timestamp"`
	Value     float64           `json:"value"`
}

// TimeSeriesQuery bounds a read. From and To are inclusive. Aggregate is one
// of count, sum, avg, min, max, first or last. BucketMs is required when
// downsampling.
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

func validateTimeSeriesID(id string) error {
	if strings.TrimSpace(id) == "" || len(id) > 128 {
		return invalid("Time series IDs must be between 1 and 128 bytes.")
	}
	return nil
}

func validateTimeSeriesQuery(query TimeSeriesQuery) error {
	if query.Limit < 0 || query.BucketMs < 0 {
		return invalid("Time series limit and bucketMs must not be negative.")
	}
	if query.Order != "" && query.Order != "asc" && query.Order != "desc" {
		return invalid("Time series order must be asc or desc.")
	}
	if query.From != nil && query.To != nil && query.To.Before(*query.From) {
		return invalid("Time series query to must not be before from.")
	}
	return nil
}

func (db *DB) CreateTimeSeries(ctx context.Context, name string, retentionMs int64) (*TimeSeriesCollection, error) {
	if strings.TrimSpace(name) == "" || len(name) > 256 || retentionMs < 0 {
		return nil, invalid("Time series name must be 1 to 256 bytes and retentionMs must not be negative.")
	}
	response, err := db.request(ctx, "timeseries.create", map[string]any{"name": name, "retentionMs": retentionMs})
	if err != nil {
		return nil, err
	}
	if response.TimeSeries == nil {
		return nil, sdkError(CodeEngineProtocolError, "Engine response omitted the time series collection.", nil)
	}
	return response.TimeSeries, nil
}

func (db *DB) ListTimeSeries(ctx context.Context) ([]TimeSeriesCollection, error) {
	response, err := db.request(ctx, "timeseries.list", nil)
	if err != nil {
		return nil, err
	}
	if response.TimeSeriesList == nil {
		return []TimeSeriesCollection{}, nil
	}
	return response.TimeSeriesList, nil
}

func (db *DB) DeleteTimeSeries(ctx context.Context, timeSeriesID string) error {
	if err := validateTimeSeriesID(timeSeriesID); err != nil {
		return err
	}
	_, err := db.request(ctx, "timeseries.delete", map[string]any{"timeSeriesId": timeSeriesID})
	return err
}

// AppendTimeSeriesPoints appends a batch atomically. Replaying a point with
// the same series, metric, tags and timestamp replaces its value.
func (db *DB) AppendTimeSeriesPoints(ctx context.Context, timeSeriesID string, points []TimeSeriesPoint) ([]TimeSeriesPoint, error) {
	if err := validateTimeSeriesID(timeSeriesID); err != nil {
		return nil, err
	}
	if len(points) == 0 || len(points) > 1000 {
		return nil, invalid("points must contain 1 to 1000 items.")
	}
	for _, point := range points {
		if strings.TrimSpace(point.Series) == "" || point.Timestamp.IsZero() || math.IsNaN(point.Value) || math.IsInf(point.Value, 0) {
			return nil, invalid("Each point needs a series, a timestamp and a finite value.")
		}
	}
	response, err := db.request(ctx, "timeseries.append", map[string]any{"timeSeriesId": timeSeriesID, "points": points})
	if err != nil {
		return nil, err
	}
	return response.Points, nil
}

func (db *DB) QueryTimeSeries(ctx context.Context, timeSeriesID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	return db.timeSeriesPoints(ctx, "timeseries.query", timeSeriesID, query)
}

// LatestTimeSeries returns the newest point for each matching series, metric
// and tag set.
func (db *DB) LatestTimeSeries(ctx context.Context, timeSeriesID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	return db.timeSeriesPoints(ctx, "timeseries.latest", timeSeriesID, query)
}

func (db *DB) timeSeriesPoints(ctx context.Context, operation, timeSeriesID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	if err := validateTimeSeriesID(timeSeriesID); err != nil {
		return nil, err
	}
	if err := validateTimeSeriesQuery(query); err != nil {
		return nil, err
	}
	response, err := db.request(ctx, operation, map[string]any{"timeSeriesId": timeSeriesID, "timeSeriesQuery": query})
	if err != nil {
		return nil, err
	}
	if response.Points == nil {
		return []TimeSeriesPoint{}, nil
	}
	return response.Points, nil
}

func (db *DB) AggregateTimeSeries(ctx context.Context, timeSeriesID string, query TimeSeriesQuery) (*TimeSeriesAggregate, error) {
	if err := validateTimeSeriesID(timeSeriesID); err != nil {
		return nil, err
	}
	if err := validateTimeSeriesQuery(query); err != nil {
		return nil, err
	}
	response, err := db.request(ctx, "timeseries.aggregate", map[string]any{"timeSeriesId": timeSeriesID, "timeSeriesQuery": query})
	if err != nil {
		return nil, err
	}
	if response.Aggregate == nil {
		return nil, sdkError(CodeEngineProtocolError, "Engine response omitted the time series aggregate.", nil)
	}
	return response.Aggregate, nil
}

func (db *DB) DownsampleTimeSeries(ctx context.Context, timeSeriesID string, query TimeSeriesQuery) ([]TimeSeriesBucket, error) {
	if err := validateTimeSeriesID(timeSeriesID); err != nil {
		return nil, err
	}
	if err := validateTimeSeriesQuery(query); err != nil {
		return nil, err
	}
	if query.BucketMs <= 0 {
		return nil, invalid("Time series bucketMs must be positive for downsampling.")
	}
	response, err := db.request(ctx, "timeseries.downsample", map[string]any{"timeSeriesId": timeSeriesID, "timeSeriesQuery": query})
	if err != nil {
		return nil, err
	}
	if response.Buckets == nil {
		return []TimeSeriesBucket{}, nil
	}
	return response.Buckets, nil
}

func (db *DB) PruneTimeSeries(ctx context.Context, timeSeriesID string, before time.Time) (int, error) {
	if err := validateTimeSeriesID(timeSeriesID); err != nil {
		return 0, err
	}
	if before.IsZero() {
		return 0, invalid("Time series prune requires a cutoff time.")
	}
	response, err := db.request(ctx, "timeseries.prune", map[string]any{"timeSeriesId": timeSeriesID, "before": before.UTC()})
	if err != nil {
		return 0, err
	}
	if response.Pruned == nil {
		return 0, sdkError(CodeEngineProtocolError, "Engine response omitted the pruned count.", nil)
	}
	return *response.Pruned, nil
}
