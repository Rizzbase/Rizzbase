# Rizzbase Mini Cloud: API Design

Base host: `api.rizzbase.tech`. Every route is served over HTTPS.

## Shape

Requests and responses speak JSON, with one exception: the two file routes move the raw encrypted bytes of the project file itself. The Worker never opens the file. It checks who is asking, checks the version, and moves bytes between the caller and storage.

## Auth

Every route except the health check needs an API key. The caller sends the key in the `X-Api-Key` header. The Worker hashes the key with SHA 256 and looks the hash up in D1. The plain key is never stored. A key that is missing, unknown, or revoked gets a 401 response.

## Endpoints

1. `GET /health`. Health check. Public. Answers with the service name and the current time, so uptime checks and first contact tests have a real target.
2. `POST /projects`. Create a project. The body carries the project name. The server creates the project record and answers with the project id and version 1.
3. `GET /projects`. List the projects of the caller, with name, size, version, and update time for each.
4. `GET /projects/:id/file`. Download the encrypted project file. Answers with the file bytes and the current version in the `X-Project-Version` header.
5. `PUT /projects/:id/file`. Upload the encrypted project file. The caller sends the version it started from in the `X-Expected-Version` header. If that number matches the stored version, the file is stored and the version moves up by one. If it does not match, the push is refused with status 409 and the code `VERSION_CONFLICT`, and nothing is written.
6. `POST /keys`. Create an API key for the caller account. The plain key is shown once, in this response only. Only its hash is stored.
7. `DELETE /keys/:id`. Revoke an API key. The key stops working at once and can never be used again.

## Errors

Every error answers with the same shape:

```json
{
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "The project changed since you pulled it. Pull the fresh copy and push again."
  }
}
```

Codes in version one: `MISSING_API_KEY`, `INVALID_API_KEY`, `NOT_FOUND`, `VERSION_CONFLICT`, `PROJECT_LIMIT_REACHED`, `STORAGE_LIMIT_REACHED`, `VALIDATION_FAILED`, `NOT_IMPLEMENTED`.

## Where things live

1. The `users` table in D1 holds accounts: id, email, password hash, created at.
2. The `api_keys` table in D1 holds one row per key: id, user id, key hash, name, created at, last used at, revoked at. Auth reads this table on every call.
3. The `projects` table in D1 holds one row per project: id, user id, name, R2 key, size in bytes, version, created at, updated at. The list route reads this table. The version check reads and updates this table.
4. Project files live in R2 under one key pattern: `{userId}/{projectId}/{fileName}`, where fileName is the name of the encrypted project file. The matching value is stored on the project row as its R2 key, so the Worker never has to guess a path.

Route mapping in short: create and list read and write the `projects` table; download and upload read and write the `projects` table plus the R2 object; key create and revoke write the `api_keys` table; the health check touches nothing.
