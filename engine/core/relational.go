package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// Relational schemas live in a reserved encrypted Lobby inside the same
// project file. Documents stay documents, while required, unique and foreign
// key rules are enforced on every project mutation before it is sealed.
const (
	relationalMetaID = "__rizzbase_relational__"
	relationalKind   = "rizzbase.relational"
)

var (
	ErrRelationalSchemaNotFound = errors.New("Relational schema not found.")
	ErrInvalidRelationalSchema  = errors.New("Invalid relational schema.")
	ErrConstraintViolation      = errors.New("Relational constraint violation.")
)

type ForeignKey struct {
	Field             string `json:"field"`
	ReferencedLobbyID string `json:"referencedLobbyId"`
	ReferencedField   string `json:"referencedField,omitempty"` // empty or "id" means Yap ID
	OnDelete          string `json:"onDelete,omitempty"`        // restrict only in this version
}

type Relation struct {
	Name        string `json:"name"`
	FromLobbyID string `json:"fromLobbyId"`
	FromField   string `json:"fromField"`
	ToLobbyID   string `json:"toLobbyId"`
	ToField     string `json:"toField,omitempty"`
}

type RelationalSchema struct {
	LobbyID     string       `json:"lobbyId"`
	Required    []string     `json:"required,omitempty"`
	Unique      []string     `json:"unique,omitempty"`
	ForeignKeys []ForeignKey `json:"foreignKeys,omitempty"`
	Relations   []Relation   `json:"relations,omitempty"`
}

type relationalDocument struct {
	Kind    string             `json:"kind"`
	Version int                `json:"version"`
	Schemas []RelationalSchema `json:"schemas"`
}

type AggregateOptions struct {
	Where     []Filter `json:"where,omitempty"`
	Field     string   `json:"field,omitempty"`
	Aggregate string   `json:"aggregate"`
	GroupBy   string   `json:"groupBy,omitempty"`
}

type AggregateResult struct {
	Group     json.RawMessage `json:"group,omitempty"`
	Aggregate string          `json:"aggregate"`
	Count     int             `json:"count"`
	Value     *float64        `json:"value,omitempty"`
}

type JoinOptions struct {
	Relation string       `json:"relation,omitempty"`
	Spec     *Relation    `json:"spec,omitempty"`
	Type     string       `json:"type,omitempty"` // inner or left
	Query    QueryOptions `json:"query,omitempty"`
	Offset   int          `json:"offset,omitempty"`
}

type JoinRow struct {
	Left  Yap  `json:"left"`
	Right *Yap `json:"right,omitempty"`
}

func SetRelationalSchema(path, passphrase string, schema RelationalSchema, lockWait ...time.Duration) (RelationalSchema, error) {
	schema = normalizeRelationalSchema(schema)
	if err := validateRelationalSchemaShape(schema); err != nil {
		return RelationalSchema{}, err
	}
	err := modifyProject(path, passphrase, func(project *Project) error {
		if _, ok := project.Lobbies[schema.LobbyID]; !ok {
			return ErrLobbyNotFound
		}
		for _, fk := range schema.ForeignKeys {
			if _, ok := project.Lobbies[fk.ReferencedLobbyID]; !ok {
				return ErrLobbyNotFound
			}
		}
		for _, rel := range schema.Relations {
			if _, ok := project.Lobbies[rel.FromLobbyID]; !ok {
				return ErrLobbyNotFound
			}
			if _, ok := project.Lobbies[rel.ToLobbyID]; !ok {
				return ErrLobbyNotFound
			}
		}
		doc := relationalSchemas(project)
		replaced := false
		for i := range doc.Schemas {
			if doc.Schemas[i].LobbyID == schema.LobbyID {
				doc.Schemas[i] = schema
				replaced = true
			}
		}
		if !replaced {
			doc.Schemas = append(doc.Schemas, schema)
		}
		if err := writeRelationalSchemas(project, doc); err != nil {
			return err
		}
		return validateRelationalConstraints(project)
	}, lockWait...)
	return schema, err
}

func ListRelationalSchemas(path, passphrase string) ([]RelationalSchema, error) {
	project, err := OpenProject(path, passphrase)
	if err != nil {
		return nil, err
	}
	return listRelationalSchemas(project), nil
}

func listRelationalSchemas(project *Project) []RelationalSchema {
	schemas := relationalSchemas(project).Schemas
	if schemas == nil {
		schemas = []RelationalSchema{}
	}
	sort.Slice(schemas, func(i, j int) bool { return schemas[i].LobbyID < schemas[j].LobbyID })
	return schemas
}

func GetRelationalSchema(path, passphrase, lobbyID string) (RelationalSchema, error) {
	schemas, err := ListRelationalSchemas(path, passphrase)
	if err != nil {
		return RelationalSchema{}, err
	}
	for _, schema := range schemas {
		if schema.LobbyID == lobbyID {
			return schema, nil
		}
	}
	return RelationalSchema{}, ErrRelationalSchemaNotFound
}

func DeleteRelationalSchema(path, passphrase, lobbyID string, lockWait ...time.Duration) error {
	return modifyProject(path, passphrase, func(project *Project) error {
		doc := relationalSchemas(project)
		found := false
		kept := doc.Schemas[:0]
		for _, schema := range doc.Schemas {
			if schema.LobbyID == lobbyID {
				found = true
				continue
			}
			kept = append(kept, schema)
		}
		if !found {
			return ErrRelationalSchemaNotFound
		}
		doc.Schemas = kept
		return writeRelationalSchemas(project, doc)
	}, lockWait...)
}

func AggregateYaps(path, passphrase, lobbyID string, options AggregateOptions) ([]AggregateResult, error) {
	agg := strings.ToLower(strings.TrimSpace(options.Aggregate))
	switch agg {
	case "count", "sum", "avg", "min", "max":
	default:
		return nil, fmt.Errorf("%w: aggregate must be count, sum, avg, min or max", ErrInvalidRelationalSchema)
	}
	if agg != "count" && !validFieldPath(options.Field) {
		return nil, fmt.Errorf("%w: aggregate field is required", ErrInvalidRelationalSchema)
	}
	if options.GroupBy != "" && !validFieldPath(options.GroupBy) {
		return nil, ErrInvalidRelationalSchema
	}
	yaps, err := QueryYaps(path, passphrase, lobbyID, QueryOptions{Where: options.Where})
	if err != nil {
		return nil, err
	}
	return aggregateYaps(yaps, options, agg)
}

// aggregateYaps groups already fetched Yaps. Session reads call it with
// resident Yaps so aggregation pays no unlock or decode again.
func aggregateYaps(yaps []Yap, options AggregateOptions, agg string) ([]AggregateResult, error) {
	type bucket struct {
		group json.RawMessage
		count int
		n     int
		sum   float64
		min   float64
		max   float64
	}
	buckets := map[string]*bucket{}
	order := []string{}
	for _, yap := range yaps {
		value, err := decodeValue(yap.Data)
		if err != nil {
			continue
		}
		key := ""
		var groupRaw json.RawMessage
		if options.GroupBy != "" {
			gv, ok := fieldValue(value, options.GroupBy)
			if !ok {
				key = "\x00missing"
			} else {
				groupRaw, _ = json.Marshal(gv)
				key = canonicalJSON(gv)
			}
		}
		b, ok := buckets[key]
		if !ok {
			b = &bucket{group: groupRaw, min: math.Inf(1), max: math.Inf(-1)}
			buckets[key] = b
			order = append(order, key)
		}
		b.count++
		if agg != "count" {
			fv, ok := fieldValue(value, options.Field)
			if !ok {
				continue
			}
			num, ok := jsonNumberFloat(fv)
			if !ok {
				continue
			}
			b.n++
			b.sum += num
			if num < b.min {
				b.min = num
			}
			if num > b.max {
				b.max = num
			}
		}
	}
	if len(order) == 0 && options.GroupBy == "" {
		order = []string{""}
		buckets[""] = &bucket{min: math.Inf(1), max: math.Inf(-1)}
	}
	sort.Strings(order)
	results := []AggregateResult{}
	for _, key := range order {
		b := buckets[key]
		result := AggregateResult{Group: b.group, Aggregate: agg, Count: b.count}
		if agg != "count" && b.n > 0 {
			var v float64
			switch agg {
			case "sum":
				v = b.sum
			case "avg":
				v = b.sum / float64(b.n)
			case "min":
				v = b.min
			case "max":
				v = b.max
			}
			result.Value = &v
		}
		results = append(results, result)
	}
	return results, nil
}

// resolveRelation finds the named relation in the project and validates
// the join shape. Path and session joins share it.
func resolveRelation(project *Project, options JoinOptions) (Relation, string, error) {
	var relation Relation
	if options.Spec != nil {
		relation = *options.Spec
	} else {
		found := false
		for _, schema := range relationalSchemas(project).Schemas {
			for _, rel := range schema.Relations {
				if rel.Name == options.Relation {
					relation = rel
					found = true
				}
			}
		}
		if !found {
			return Relation{}, "", ErrRelationalSchemaNotFound
		}
	}
	if err := validateRelationShape(relation); err != nil {
		return Relation{}, "", err
	}
	joinType := strings.ToLower(strings.TrimSpace(options.Type))
	if joinType == "" {
		joinType = "inner"
	}
	if joinType != "inner" && joinType != "left" {
		return Relation{}, "", ErrInvalidRelationalSchema
	}
	if options.Offset < 0 {
		return Relation{}, "", ErrInvalidRelationalSchema
	}
	return relation, joinType, nil
}

func JoinYaps(path, passphrase string, options JoinOptions) ([]JoinRow, error) {
	project, err := OpenProject(path, passphrase)
	if err != nil {
		return nil, err
	}
	relation, joinType, err := resolveRelation(project, options)
	if err != nil {
		return nil, err
	}
	leftYaps, err := QueryYaps(path, passphrase, relation.FromLobbyID, QueryOptions{Where: options.Query.Where, OrderBy: options.Query.OrderBy})
	if err != nil {
		return nil, err
	}
	return joinYaps(project, relation, joinType, leftYaps, options)
}

// joinYaps joins already fetched left Yaps against the resident project.
func joinYaps(project *Project, relation Relation, joinType string, leftYaps []Yap, options JoinOptions) ([]JoinRow, error) {
	rightLobby, ok := project.Lobbies[relation.ToLobbyID]
	if !ok {
		return nil, ErrLobbyNotFound
	}
	rightByKey := map[string][]Yap{}
	for id, data := range rightLobby.Yaps {
		if id == relationalMetaID || id == timeSeriesMetaID {
			continue
		}
		yap := Yap{ID: id, Data: append(json.RawMessage(nil), data...)}
		if relation.ToField == "" || relation.ToField == "id" {
			rightByKey[canonicalJSON(id)] = append(rightByKey[canonicalJSON(id)], yap)
			continue
		}
		value, err := decodeValue(data)
		if err != nil {
			continue
		}
		fv, ok := fieldValue(value, relation.ToField)
		if ok {
			rightByKey[canonicalJSON(fv)] = append(rightByKey[canonicalJSON(fv)], yap)
		}
	}
	for key := range rightByKey {
		sort.Slice(rightByKey[key], func(i, j int) bool { return rightByKey[key][i].ID < rightByKey[key][j].ID })
	}
	rows := []JoinRow{}
	for _, left := range leftYaps {
		value, err := decodeValue(left.Data)
		if err != nil {
			continue
		}
		fv, ok := fieldValue(value, relation.FromField)
		var matches []Yap
		if ok && fv != nil {
			matches = rightByKey[canonicalJSON(fv)]
		}
		if len(matches) == 0 {
			if joinType == "left" {
				rows = append(rows, JoinRow{Left: left})
			}
			continue
		}
		for _, right := range matches {
			r := right
			rows = append(rows, JoinRow{Left: left, Right: &r})
		}
	}
	if options.Offset > 0 {
		if options.Offset >= len(rows) {
			return []JoinRow{}, nil
		}
		rows = rows[options.Offset:]
	}
	if options.Query.Limit != nil {
		if *options.Query.Limit < 0 {
			return nil, ErrInvalidRelationalSchema
		}
		if len(rows) > *options.Query.Limit {
			rows = rows[:*options.Query.Limit]
		}
	}
	return rows, nil
}

func relationalLobby(project *Project) (Lobby, bool) {
	for _, lobby := range project.Lobbies {
		if raw, ok := lobby.Yaps[relationalMetaID]; ok {
			var doc relationalDocument
			if json.Unmarshal(raw, &doc) == nil && doc.Kind == relationalKind {
				return lobby, true
			}
		}
	}
	return Lobby{}, false
}

func isRelationalLobby(lobby Lobby) bool {
	raw, ok := lobby.Yaps[relationalMetaID]
	if !ok {
		return false
	}
	var doc relationalDocument
	return json.Unmarshal(raw, &doc) == nil && doc.Kind == relationalKind
}

func relationalSchemas(project *Project) relationalDocument {
	lobby, ok := relationalLobby(project)
	if !ok {
		return relationalDocument{Kind: relationalKind, Version: 1, Schemas: []RelationalSchema{}}
	}
	var doc relationalDocument
	_ = json.Unmarshal(lobby.Yaps[relationalMetaID], &doc)
	if doc.Schemas == nil {
		doc.Schemas = []RelationalSchema{}
	}
	return doc
}

func writeRelationalSchemas(project *Project, doc relationalDocument) error {
	doc.Kind = relationalKind
	doc.Version = 1
	if doc.Schemas == nil {
		doc.Schemas = []RelationalSchema{}
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	if lobby, ok := relationalLobby(project); ok {
		lobby.Yaps[relationalMetaID] = encoded
		project.Lobbies[lobby.ID] = lobby
		return recordProjectSyncMutation(project, yapOperationKey(lobby.ID, relationalMetaID), json.RawMessage(encoded), false)
	}
	id, err := newID()
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	lobby := Lobby{ID: id, Name: "Rizzbase relational schemas", CreatedAt: now, Yaps: map[string]json.RawMessage{relationalMetaID: encoded}}
	project.Lobbies[id] = lobby
	if err := recordProjectSyncMutation(project, lobbyOperationKey(id), lobby, false); err != nil {
		return err
	}
	return recordProjectSyncMutation(project, yapOperationKey(id, relationalMetaID), json.RawMessage(encoded), false)
}

func validateRelationalConstraints(project *Project) error {
	doc := relationalSchemas(project)
	for _, schema := range doc.Schemas {
		if err := validateRelationalSchemaShape(schema); err != nil {
			return err
		}
		lobby, ok := project.Lobbies[schema.LobbyID]
		if !ok {
			return fmt.Errorf("%w: schema lobby %s no longer exists", ErrConstraintViolation, schema.LobbyID)
		}
		uniqueSeen := map[string]map[string]string{}
		for _, field := range schema.Unique {
			uniqueSeen[field] = map[string]string{}
		}
		ids := sortedYapIDs(lobby)
		for _, id := range ids {
			if id == relationalMetaID || id == timeSeriesMetaID {
				continue
			}
			value, err := decodeValue(lobby.Yaps[id])
			if err != nil {
				return fmt.Errorf("%w: document %s is not valid JSON", ErrConstraintViolation, id)
			}
			for _, field := range schema.Required {
				fv, ok := fieldValue(value, field)
				if !ok || fv == nil {
					return fmt.Errorf("%w: %s.%s is required", ErrConstraintViolation, schema.LobbyID, field)
				}
			}
			for _, field := range schema.Unique {
				fv, ok := fieldValue(value, field)
				if !ok || fv == nil {
					continue
				}
				key := canonicalJSON(fv)
				if prior, exists := uniqueSeen[field][key]; exists && prior != id {
					return fmt.Errorf("%w: %s.%s must be unique", ErrConstraintViolation, schema.LobbyID, field)
				}
				uniqueSeen[field][key] = id
			}
			for _, fk := range schema.ForeignKeys {
				fv, ok := fieldValue(value, fk.Field)
				if !ok || fv == nil {
					continue
				}
				refLobby, ok := project.Lobbies[fk.ReferencedLobbyID]
				if !ok {
					return fmt.Errorf("%w: referenced lobby %s no longer exists", ErrConstraintViolation, fk.ReferencedLobbyID)
				}
				if !foreignKeyExists(refLobby, fk, fv) {
					return fmt.Errorf("%w: %s.%s references a missing document", ErrConstraintViolation, schema.LobbyID, fk.Field)
				}
			}
		}
	}
	return nil
}

func foreignKeyExists(lobby Lobby, fk ForeignKey, target any) bool {
	if fk.ReferencedField == "" || fk.ReferencedField == "id" {
		id, ok := target.(string)
		if !ok {
			return false
		}
		_, exists := lobby.Yaps[id]
		return exists
	}
	for id, data := range lobby.Yaps {
		if id == relationalMetaID || id == timeSeriesMetaID {
			continue
		}
		value, err := decodeValue(data)
		if err != nil {
			continue
		}
		fv, ok := fieldValue(value, fk.ReferencedField)
		if ok && equalJSON(fv, target) {
			return true
		}
	}
	return false
}

func normalizeRelationalSchema(schema RelationalSchema) RelationalSchema {
	schema.Required = uniqueStrings(schema.Required)
	schema.Unique = uniqueStrings(schema.Unique)
	for i := range schema.ForeignKeys {
		schema.ForeignKeys[i].OnDelete = strings.ToLower(strings.TrimSpace(schema.ForeignKeys[i].OnDelete))
		if schema.ForeignKeys[i].OnDelete == "" {
			schema.ForeignKeys[i].OnDelete = "restrict"
		}
	}
	return schema
}

func validateRelationalSchemaShape(schema RelationalSchema) error {
	if !validID(schema.LobbyID) {
		return ErrInvalidRelationalSchema
	}
	for _, field := range append(append([]string{}, schema.Required...), schema.Unique...) {
		if !validFieldPath(field) {
			return ErrInvalidRelationalSchema
		}
	}
	for _, fk := range schema.ForeignKeys {
		if !validFieldPath(fk.Field) || !validID(fk.ReferencedLobbyID) {
			return ErrInvalidRelationalSchema
		}
		if fk.ReferencedField != "" && fk.ReferencedField != "id" && !validFieldPath(fk.ReferencedField) {
			return ErrInvalidRelationalSchema
		}
		if fk.OnDelete != "" && fk.OnDelete != "restrict" {
			return fmt.Errorf("%w: onDelete currently supports restrict only", ErrInvalidRelationalSchema)
		}
	}
	for _, rel := range schema.Relations {
		if err := validateRelationShape(rel); err != nil {
			return err
		}
	}
	return nil
}

func validateRelationShape(rel Relation) error {
	if strings.TrimSpace(rel.Name) == "" || len(rel.Name) > 128 || !validID(rel.FromLobbyID) || !validID(rel.ToLobbyID) || !validFieldPath(rel.FromField) {
		return ErrInvalidRelationalSchema
	}
	if rel.ToField != "" && rel.ToField != "id" && !validFieldPath(rel.ToField) {
		return ErrInvalidRelationalSchema
	}
	return nil
}

func validFieldPath(field string) bool {
	if strings.TrimSpace(field) == "" || len(field) > 256 {
		return false
	}
	for _, part := range strings.Split(field, ".") {
		if strings.TrimSpace(part) == "" {
			return false
		}
	}
	return true
}

func uniqueStrings(values []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		out = append(out, value)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func sortedYapIDs(lobby Lobby) []string {
	ids := make([]string, 0, len(lobby.Yaps))
	for id := range lobby.Yaps {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func canonicalJSON(value any) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		return fmt.Sprintf("%#v", value)
	}
	return string(encoded)
}

func jsonNumberFloat(value any) (float64, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return 0, false
	}
	f, err := number.Float64()
	return f, err == nil && !math.IsNaN(f) && !math.IsInf(f, 0)
}
