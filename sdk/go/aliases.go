package rizzbase

import (
	"context"
	"encoding/json"
)

// Neutral names for the Lobby/Yap model. These are type aliases, so a
// Collection is a Lobby and a Document is a Yap in every respect, including
// JSON encoding and the methods on DocumentQuery. The original names keep
// working unchanged.
type (
	// Collection is the neutral name for Lobby.
	Collection = Lobby
	// Document is the neutral name for Yap.
	Document = Yap
	// DocumentInput is the neutral name for YapInput.
	DocumentInput = YapInput
	// DocumentQuery is the neutral name for YapQuery.
	DocumentQuery = YapQuery
)

// CreateCollection creates a Collection. It is CreateLobby under the
// neutral name.
func (db *DB) CreateCollection(ctx context.Context, name string) (*Collection, error) {
	return db.CreateLobby(ctx, name)
}

// ListCollections lists Collections. It is ListLobbies under the neutral
// name.
func (db *DB) ListCollections(ctx context.Context) ([]Collection, error) {
	return db.ListLobbies(ctx)
}

// DeleteCollection deletes a Collection. It is DeleteLobby under the
// neutral name.
func (db *DB) DeleteCollection(ctx context.Context, collectionID string) error {
	return db.DeleteLobby(ctx, collectionID)
}

// CreateDocument creates a Document in a Collection. It is CreateYap under
// the neutral name.
func (db *DB) CreateDocument(ctx context.Context, collectionID, documentID string, data any) (*Document, error) {
	return db.CreateYap(ctx, collectionID, documentID, data)
}

// CreateDocuments creates Documents in a Collection atomically. It is
// CreateYaps under the neutral name.
func (db *DB) CreateDocuments(ctx context.Context, collectionID string, documents []DocumentInput) ([]Document, error) {
	return db.CreateYaps(ctx, collectionID, documents)
}

// GetDocument returns a Document's raw JSON data. It is GetYap under the
// neutral name.
func (db *DB) GetDocument(ctx context.Context, collectionID, documentID string) (json.RawMessage, error) {
	return db.GetYap(ctx, collectionID, documentID)
}

// ListDocuments lists Documents in a Collection. It is ListYaps under the
// neutral name.
func (db *DB) ListDocuments(ctx context.Context, collectionID string) ([]Document, error) {
	return db.ListYaps(ctx, collectionID)
}

// UpdateDocument replaces a Document's data. It is UpdateYap under the
// neutral name.
func (db *DB) UpdateDocument(ctx context.Context, collectionID, documentID string, data any) (*Document, error) {
	return db.UpdateYap(ctx, collectionID, documentID, data)
}

// DeleteDocument deletes a Document. It is DeleteYap under the neutral
// name.
func (db *DB) DeleteDocument(ctx context.Context, collectionID, documentID string) error {
	return db.DeleteYap(ctx, collectionID, documentID)
}

// QueryDocuments queries Documents in a Collection. It is QueryYaps under
// the neutral name.
func (db *DB) QueryDocuments(ctx context.Context, collectionID string, options QueryOptions) ([]Document, error) {
	return db.QueryYaps(ctx, collectionID, options)
}

// QueryDocumentPage queries one page of Documents in a Collection. It is
// QueryYapPage under the neutral name.
func (db *DB) QueryDocumentPage(ctx context.Context, collectionID string, options QueryOptions) (*QueryPage, error) {
	return db.QueryYapPage(ctx, collectionID, options)
}

// QueryCollection starts an immutable DocumentQuery builder for a
// Collection. It is Query under the neutral name.
func (db *DB) QueryCollection(collectionID string) DocumentQuery {
	return db.Query(collectionID)
}
