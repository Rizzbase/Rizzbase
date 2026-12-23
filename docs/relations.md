# Relational strengths

Rizzbase documents can carry relational discipline inside the same encrypted
project file. A schema is stored in a reserved encrypted collection and checked
on every mutation before the file is sealed.

## Schema

Each schema names one Lobby or collection and may declare:

- `required`: field paths that must exist and must not be null.
- `unique`: field paths whose non null values must be unique in that collection.
- `foreignKeys`: field paths that must reference an existing document. The
  referenced field defaults to the document ID. Delete behaviour is
  `restrict`: a referenced document cannot be deleted while a foreign key
  points at it.
- `relations`: named joins from one collection field to another collection ID
  or field.

Setting a schema validates existing documents immediately. Later creates,
updates, deletes, bulk creates and project batches that would break a rule are
rejected with a constraint violation and nothing is written.

## Joins and aggregates

Named relations support inner and left joins. Join options accept the normal
query filters and ordering for the left collection, plus offset and limit.

Aggregates support count, sum, avg, min and max over a numeric field, with
optional filters and group by field.

Existing document queries already provide filters, ordering and cursor
pagination. Optional persistent indexes live in an encrypted sidecar and help
candidate selection during scans.

## Honest limits

Constraint checks, joins and aggregates scan decrypted collections. Writes
rewrite the project file. There is no SQL parser, server query planner,
cascade delete, composite unique key or distributed transaction engine. This
is relational discipline for private local document apps, not a replacement
for a large relational server.
