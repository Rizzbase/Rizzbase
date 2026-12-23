# Encrypted time series collections

Build your backend. Own your database.

Rizzbase time series collections store timestamped measurements inside the
same encrypted project file as your document collections. There is no second
database, no server and no separate key. Points are sealed with the project
passphrase and work offline.

Use them for device readings, prices, stock levels, sales per hour, sensor
history, health measurements, logs with numeric values and any record where
the question is what changed over time.

## Model

A collection holds points. Each point has:

| Field | Meaning |
| --- | --- |
| `series` | The stream name, for example `battery` or `sales` |
| `metric` | What was measured, for example `percent` or `naira` |
| `tags` | String labels that separate devices, rooms, shops or accounts |
| `timestamp` | When the value was measured |
| `value` | A finite number |

Appending a point with the same series, metric, tags and timestamp replaces
its value, so replaying a batch after a crash is safe. Batches hold 1 to 1000
points and apply atomically.

## Node

```js
const readings = await db.createTimeSeries("device readings", {
  retentionMs: 30 * 24 * 60 * 60 * 1000,
});

await db.appendTimeSeriesPoints(readings.id, [
  {
    series: "battery",
    metric: "percent",
    tags: { device: "phone" },
    timestamp: new Date(),
    value: 79,
  },
]);

const latest = await db.latestTimeSeries(readings.id, { series: "battery" });
const hourly = await db.downsampleTimeSeries(readings.id, {
  series: "battery",
  bucketMs: 60 * 60 * 1000,
  aggregate: "avg",
});
```

## Python

```python
readings = db.create_time_series(
    "device readings", retention_ms=30 * 24 * 60 * 60 * 1000
)
db.append_time_series_points(readings["id"], [
    {
        "series": "battery",
        "metric": "percent",
        "tags": {"device": "phone"},
        "timestamp": "2026-12-23T12:00:00Z",
        "value": 79,
    }
])
latest = db.latest_time_series(readings["id"], {"series": "battery"})
```

## Go

```go
readings, err := db.CreateTimeSeries(ctx, "device readings", 30*24*time.Hour.Milliseconds())
_, err = db.AppendTimeSeriesPoints(ctx, readings.ID, []rizzbase.TimeSeriesPoint{
    {Series: "battery", Metric: "percent", Tags: map[string]string{"device": "phone"}, Timestamp: time.Now().UTC(), Value: 79},
})
latest, err := db.LatestTimeSeries(ctx, readings.ID, rizzbase.TimeSeriesQuery{Series: "battery"})
```

## Queries

Every read accepts series, metric, tag, time range, limit and order filters.

- Range query returns matching points in time order.
- Latest returns the newest point for each series, metric and tag set.
- Aggregate returns count, sum, avg, min, max, first or last over the range.
- Downsample groups points into fixed time buckets and aggregates each one.
  Empty buckets are omitted.
- Prune deletes points before a cutoff and returns how many were removed.
- Retention set at creation prunes points older than the newest point minus
  the retention window whenever new points are appended.

## Honest limits

This is a local encrypted collection, not a distributed metrics platform.
Queries decrypt the project and scan the collection, writes rewrite the
project file like every Rizzbase mutation, and the V1 file limit still
applies. There is no compression codec, no continuous rollup job and no
server side query. For high volume telemetry across many machines, use a
dedicated time series system and keep the private summary in Rizzbase.

The storage shape reuses the existing encrypted document format, so backups,
Doctor and older SDK readers still open the file. Time series collections are
hidden from the ordinary document collection list and are managed through the
time series API.
