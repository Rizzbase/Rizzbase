package rizzbase

import (
	"context"
	"encoding/json"
)

type ForeignKey struct {
	Field             string `json:"field"`
	ReferencedLobbyID string `json:"referencedLobbyId"`
	ReferencedField   string `json:"referencedField,omitempty"`
	OnDelete          string `json:"onDelete,omitempty"`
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
	Type     string       `json:"type,omitempty"`
	Query    QueryOptions `json:"query,omitempty"`
	Offset   int          `json:"offset,omitempty"`
}

type JoinRow struct {
	Left  Yap  `json:"left"`
	Right *Yap `json:"right,omitempty"`
}

func (db *DB) SetRelationalSchema(ctx context.Context, schema RelationalSchema) (*RelationalSchema, error) {
	response, err := db.request(ctx, "relation.schema.set", map[string]any{"schema": schema})
	if err != nil {
		return nil, err
	}
	return response.Schema, nil
}

func (db *DB) GetRelationalSchema(ctx context.Context, lobbyID string) (*RelationalSchema, error) {
	response, err := db.request(ctx, "relation.schema.get", map[string]any{"lobbyId": lobbyID})
	if err != nil {
		return nil, err
	}
	return response.Schema, nil
}

func (db *DB) ListRelationalSchemas(ctx context.Context) ([]RelationalSchema, error) {
	response, err := db.request(ctx, "relation.schema.list", nil)
	if err != nil {
		return nil, err
	}
	if response.Schemas == nil {
		return []RelationalSchema{}, nil
	}
	return response.Schemas, nil
}

func (db *DB) DeleteRelationalSchema(ctx context.Context, lobbyID string) error {
	_, err := db.request(ctx, "relation.schema.delete", map[string]any{"lobbyId": lobbyID})
	return err
}

func (db *DB) AggregateYaps(ctx context.Context, lobbyID string, options AggregateOptions) ([]AggregateResult, error) {
	response, err := db.request(ctx, "yap.aggregate", map[string]any{"lobbyId": lobbyID, "aggregateOptions": options})
	if err != nil {
		return nil, err
	}
	if response.Aggregates == nil {
		return []AggregateResult{}, nil
	}
	return response.Aggregates, nil
}

func (db *DB) JoinYaps(ctx context.Context, options JoinOptions) ([]JoinRow, error) {
	response, err := db.request(ctx, "yap.join", map[string]any{"joinOptions": options})
	if err != nil {
		return nil, err
	}
	if response.JoinRows == nil {
		return []JoinRow{}, nil
	}
	return response.JoinRows, nil
}
