import json
import os
import pathlib
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from rizzbase.errors import ErrorCode, RizzbaseError
from rizzbase import DocumentQuery
from rizzbase.sdk import (
    _OutputLimitExceeded,
    _READ_OPERATIONS,
    _WRITE_OPERATIONS,
    _parse_version,
    _resolve_binary,
    _run_bounded,
    _translate_batch_mutations,
    _validate_batch_mutations,
    _validate_json,
    _validate_query,
    Rizzbase,
    YapQuery,
)


class BinaryResolutionTests(unittest.TestCase):
    def test_explicit_binary_has_priority(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = pathlib.Path(directory) / "explicit"
            executable.write_text("binary")
            executable.chmod(0o755)
            with patch.dict(os.environ, {"RIZZBASE_BINARY": str(pathlib.Path(directory) / "missing"), "PATH": ""}):
                self.assertEqual(_resolve_binary(str(executable)), str(executable.resolve()))

    def test_environment_binary_has_priority_over_path(self):
        with tempfile.TemporaryDirectory() as directory:
            configured = pathlib.Path(directory) / "configured"
            configured.write_text("binary")
            configured.chmod(0o755)
            with patch.dict(os.environ, {"RIZZBASE_BINARY": str(configured), "PATH": ""}):
                self.assertEqual(_resolve_binary(None), str(configured.resolve()))

    def test_path_resolution_and_missing_binary_guidance(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = pathlib.Path(directory) / ("rizzbase.exe" if os.name == "nt" else "rizzbase")
            executable.write_text("binary")
            executable.chmod(0o755)
            # RIZZBASE_BINARY outranks PATH in the SDK's resolution order, so
            # scrub it from the environment or a developer who set it (as the
            # docs suggest) would see this test fail for a non bug.
            environment = {key: value for key, value in os.environ.items() if key != "RIZZBASE_BINARY"}
            environment["PATH"] = directory
            with patch.dict(os.environ, environment, clear=True):
                self.assertEqual(_resolve_binary(None), str(executable.resolve()))
            with patch.dict(os.environ, environment, clear=True):
                executable.unlink()
                with self.assertRaises(RizzbaseError) as caught:
                    _resolve_binary(None)
            self.assertEqual(caught.exception.code, ErrorCode.BINARY_UNAVAILABLE)
            self.assertIn(directory, str(caught.exception))
            self.assertIn("RIZZBASE_BINARY", str(caught.exception))


class ValidationTests(unittest.TestCase):
    def test_engine_compatibility(self):
        for version, format_version in (("1.1.0", 1), ("1.9.99", 1), ("1.3.0", 2)):
            _parse_version(json.dumps({"version": version, "projectFormatVersion": format_version}))
        for version, format_version in (
            ("1.0.9", 1),
            ("2.0.0", 1),
            ("dev", 1),
            ("01.1.0", 1),
            ("1.1.0", 0),
            ("1.1.0", 3),
            ("1.1.0", True),
        ):
            with self.subTest(version=version, format_version=format_version):
                with self.assertRaises(RizzbaseError) as caught:
                    _parse_version(json.dumps({"version": version, "projectFormatVersion": format_version}))
                self.assertEqual(caught.exception.code, ErrorCode.ENGINE_INCOMPATIBLE)

    def test_json_validation_rejects_non_json_and_cycles(self):
        for value in (float("nan"), float("inf"), {1: "non-string key"}, object()):
            with self.subTest(value=value):
                with self.assertRaises(RizzbaseError) as caught:
                    _validate_json(value)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
        cycle = []
        cycle.append(cycle)
        with self.assertRaises(RizzbaseError) as caught:
            _validate_json(cycle)
        self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)

    def test_query_validation(self):
        _validate_query({
            "where": [{"field": "user.active", "operator": "==", "value": True}],
            "orderBy": {"field": "score", "direction": "desc"},
            "limit": 2,
        })
        for options in (
            {"limit": True},
            {"limit": None},
            {"limit": -1},
            {"where": [{"field": "x..y", "operator": "==", "value": 1}]},
            {"where": [{"field": "x", "operator": "contains", "value": 1}]},
            {"orderBy": None},
            {"orderBy": {"field": "score", "direction": "sideways"}},
        ):
            with self.subTest(options=options):
                with self.assertRaises(RizzbaseError) as caught:
                    _validate_query(options)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
        with self.assertRaises(RizzbaseError) as caught:
            _validate_query({"cursor": "x" * 4097})
        self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)

    def test_bulk_yap_input_validation_precedes_engine_spawn(self):
        database = Rizzbase("bulk.rizz", "passphrase", binary_path="missing-engine")
        for yaps in (
            [],
            [{"id": "a", "data": True}, {"id": "a", "data": False}],
            [{"id": "bad" * 50, "data": True}],
            [{"id": "a", "data": float("nan")}],
        ):
            with self.subTest(yaps=yaps):
                with self.assertRaises(RizzbaseError) as caught:
                    database.create_yaps("lobby", yaps)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)

    def test_batch_mutation_validation_precedes_engine_spawn(self):
        valid = [
            {"operation": "lobby.create", "lobbyId": "lobby", "name": "general"},
            {"operation": "yap.create", "lobbyId": "lobby", "yapId": "entry", "data": None},
        ]
        _validate_batch_mutations(valid)
        database = Rizzbase("batch.rizz", "passphrase", binary_path="missing-engine")
        for mutations in (
            [],
            [*valid] * 51,
            [{"operation": [], "lobbyId": "lobby"}],
            [{"operation": "lobby.create", "lobbyId": "lobby", "name": "  "}],
            [{"operation": "yap.create", "lobbyId": "lobby", "yapId": "entry"}],
            [{"operation": "yap.delete", "lobbyId": "lobby", "yapId": "entry", "data": None}],
        ):
            with self.subTest(mutations=mutations):
                with self.assertRaises(RizzbaseError) as caught:
                    database.apply_batch(mutations)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)

    def test_index_validation_precedes_engine_spawn(self):
        database = Rizzbase("indexes.rizz", "passphrase", binary_path="missing-engine")
        for name, field_path in (
            ("1bad", "score"),
            ("by_score", "user..score"),
            ("by_score", "a.b.c.d.e.f.g.h.i"),
            ("by_score", " user.score"),
        ):
            with self.subTest(name=name, field_path=field_path):
                with self.assertRaises(RizzbaseError) as caught:
                    database.create_index(name, field_path)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
        with self.assertRaises(RizzbaseError) as caught:
            database.drop_index("bad name")
        self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)

    def test_event_query_validation_precedes_engine_spawn(self):
        database = Rizzbase("events.rizz", "passphrase", binary_path="missing-engine")
        for options in (
            [],
            {"kind": 4},
            {"source": "s" * 257},
            {"limit": True},
            {"limit": -1},
            {"cursor": "x" * 4097},
            {"unknown": "option"},
        ):
            with self.subTest(options=options):
                with self.assertRaises(RizzbaseError) as caught:
                    database.query_events(options)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)


class SubprocessOutputTests(unittest.TestCase):
    @staticmethod
    def _fake_engine(directory, filename, counter, *, error_code=None, error_context=None):
        executable = pathlib.Path(directory) / filename
        error_response = (
            f'print(json.dumps({{"ok": False, "error": "No", "errorCode": {error_code!r}, "errorContext": {error_context!r}}}))'
            if error_code
            else 'print(json.dumps({"ok": True, "project": {"version": 1, "name": "retried"}}))'
        )
        source = f"""#!{sys.executable}
import json
import pathlib
import sys
import time

counter = pathlib.Path({str(counter)!r})
if "--version" in sys.argv:
    print(json.dumps({{"version": "1.1.0", "projectFormatVersion": 1}}))
else:
    request = json.loads(sys.stdin.read())
    count = int(counter.read_text() if counter.exists() else "0") + 1
    counter.write_text(str(count))
    if count == 1 and {error_code is None}:
        time.sleep(1.5)
    {error_response}
"""
        executable.write_text(source)
        executable.chmod(0o755)
        return executable

    def test_only_safe_reads_are_retried_after_engine_timeout(self):
        with tempfile.TemporaryDirectory() as directory:
            read_counter = pathlib.Path(directory) / "read-count"
            read_binary = self._fake_engine(directory, "read-engine", read_counter)
            retry = {
                "max_attempts": 2,
                "base_delay_ms": 0,
                "max_delay_ms": 0,
                "total_budget_ms": 250,
            }
            reader = Rizzbase(
                str(pathlib.Path(directory) / "read.rizz"),
                "passphrase",
                binary_path=str(read_binary),
                timeout_s=0.5,
                retry=retry,
            )
            self.assertEqual(reader.open()["name"], "retried")
            self.assertEqual(read_counter.read_text(), "2")

            write_counter = pathlib.Path(directory) / "write-count"
            write_binary = self._fake_engine(directory, "write-engine", write_counter)
            writer = Rizzbase(
                str(pathlib.Path(directory) / "write.rizz"),
                "passphrase",
                binary_path=str(write_binary),
                timeout_s=0.5,
                retry=retry,
            )
            with self.assertRaises(RizzbaseError) as caught:
                writer.create_lobby("no replay")
            self.assertEqual(caught.exception.code, ErrorCode.ENGINE_TIMEOUT)
            self.assertEqual(write_counter.read_text(), "1")

            auth_counter = pathlib.Path(directory) / "auth-count"
            auth_binary = self._fake_engine(directory, "auth-engine", auth_counter, error_code=ErrorCode.AUTHENTICATION_FAILED)
            auth_reader = Rizzbase(
                str(pathlib.Path(directory) / "auth.rizz"),
                "passphrase",
                binary_path=str(auth_binary),
                timeout_s=0.5,
                retry=retry,
            )
            with self.assertRaises(RizzbaseError) as auth_error:
                auth_reader.open()
            self.assertEqual(auth_error.exception.code, ErrorCode.AUTHENTICATION_FAILED)
            self.assertEqual(auth_counter.read_text(), "1")

            busy_context = {
                "present": True,
                "state": "active",
                "ageMs": 25,
                "metadata": {"pid": 123, "hostname": "local", "startedAt": "2026-10-24T00:00:00Z"},
            }
            busy_counter = pathlib.Path(directory) / "busy-count"
            busy_binary = self._fake_engine(
                directory,
                "busy-engine",
                busy_counter,
                error_code=ErrorCode.PROJECT_BUSY,
                error_context=busy_context,
            )
            busy_reader = Rizzbase(
                str(pathlib.Path(directory) / "busy.rizz"),
                "passphrase",
                binary_path=str(busy_binary),
                timeout_s=0.5,
                retry=retry,
            )
            with self.assertRaises(RizzbaseError) as busy_error:
                busy_reader.open()
            self.assertEqual(busy_error.exception.code, ErrorCode.PROJECT_BUSY)
            self.assertEqual(busy_error.exception.context, busy_context)
            self.assertEqual(busy_counter.read_text(), "1")

    def test_output_limit_terminates_oversized_process(self):
        with self.assertRaises(_OutputLimitExceeded):
            _run_bounded(
                [
                    sys.executable,
                    "-c",
                    "import sys\n"
                    "while True:\n"
                    "    sys.stdout.buffer.write(b'x' * 8192)\n"
                    "    sys.stdout.flush()\n",
                ],
                input_data=None,
                timeout_s=5,
                max_output=1024,
            )

    def test_retry_policy_validation(self):
        for retry in (
            {"max_attempts": 0},
            {"base_delay_ms": -1},
            {"max_delay_ms": 1, "base_delay_ms": 2},
            {"unknown": 1},
        ):
            with self.subTest(retry=retry):
                with self.assertRaises(RizzbaseError) as caught:
                    Rizzbase("test.rizz", "passphrase", retry=retry)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
        Rizzbase("test.rizz", "passphrase", timeout_s=0.0005)

    def test_paged_project_methods_dispatch_without_path_aliasing(self):
        with tempfile.TemporaryDirectory() as directory:
            requests = pathlib.Path(directory) / "requests.jsonl"
            executable = pathlib.Path(directory) / "paged-engine"
            source = f"""#!{sys.executable}
import json
import pathlib
import sys

if "--version" in sys.argv:
    print(json.dumps({{"version": "1.3.0", "projectFormatVersion": 2}}))
else:
    request = json.loads(sys.stdin.read())
    with pathlib.Path({str(requests)!r}).open("a", encoding="utf-8") as log:
        log.write(json.dumps(request) + "\\n")
    print(json.dumps({{"ok": True, "project": {{"version": 1, "name": "paged"}}}}))
"""
            executable.write_text(source)
            executable.chmod(0o755)
            source_path = pathlib.Path(directory) / "source.rizz"
            database = Rizzbase(str(source_path), "passphrase", binary_path=str(executable))
            self.assertEqual(database.create_paged("paged")["name"], "paged")
            destination = pathlib.Path(directory) / "destination.rizz"
            self.assertEqual(database.migrate_to_paged(str(destination))["name"], "paged")
            with self.assertRaises(RizzbaseError) as caught:
                database.migrate_to_paged(str(source_path))
            self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
            payloads = [json.loads(line) for line in requests.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(payloads[0]["operation"], "create.paged")
            self.assertEqual(payloads[1]["operation"], "project.migrate")
            self.assertEqual(payloads[1]["destinationPath"], str(destination.resolve()))

    def test_index_methods_dispatch_with_typed_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            requests = pathlib.Path(directory) / "requests.jsonl"
            executable = pathlib.Path(directory) / "index-engine"
            source = f"""#!{sys.executable}
import json
import pathlib
import sys

if "--version" in sys.argv:
    print(json.dumps({{"version": "1.3.0", "projectFormatVersion": 2}}))
else:
    request = json.loads(sys.stdin.read())
    with pathlib.Path({str(requests)!r}).open("a", encoding="utf-8") as log:
        log.write(json.dumps(request) + "\\n")
    failures = {{
        ("index.create", "existing"): ("Project index already exists.", "INDEX_EXISTS"),
        ("index.create", "too_many"): ("Project index exceeds the supported size limits.", "INDEX_LIMIT"),
        ("index.drop", "missing"): ("Project index not found.", "INDEX_NOT_FOUND"),
    }}
    failure = failures.get((request["operation"], request.get("indexName")))
    if failure:
        print(json.dumps({{"ok": False, "error": failure[0], "errorCode": failure[1]}}))
        sys.exit(1)
    if request["operation"] == "index.list":
        if "empty" in request["path"]:
            print(json.dumps({{"ok": True}}))
        else:
            print(json.dumps({{"ok": True, "indexes": [{{"name": "by_score", "fieldPath": "user.score"}}]}}))
    else:
        print(json.dumps({{"ok": True}}))
"""
            executable.write_text(source)
            executable.chmod(0o755)
            database = Rizzbase(
                str(pathlib.Path(directory) / "indexes.rizz"),
                "passphrase",
                binary_path=str(executable),
            )
            database.create_index("by_score", "user.score")
            self.assertEqual(database.list_indexes(), [{"name": "by_score", "fieldPath": "user.score"}])
            database.drop_index("by_score")
            for call, code in (
                (lambda: database.create_index("existing", "user.score"), ErrorCode.INDEX_EXISTS),
                (lambda: database.create_index("too_many", "user.score"), ErrorCode.INDEX_LIMIT),
                (lambda: database.drop_index("missing"), ErrorCode.INDEX_NOT_FOUND),
            ):
                with self.assertRaises(RizzbaseError) as caught:
                    call()
                self.assertEqual(caught.exception.code, code)
            empty = Rizzbase(
                str(pathlib.Path(directory) / "empty.rizz"),
                "passphrase",
                binary_path=str(executable),
            )
            self.assertEqual(empty.list_indexes(), [])
            payloads = [json.loads(line) for line in requests.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(
                [(item["operation"], item.get("indexName"), item.get("fieldPath")) for item in payloads],
                [
                    ("index.create", "by_score", "user.score"),
                    ("index.list", None, None),
                    ("index.drop", "by_score", None),
                    ("index.create", "existing", "user.score"),
                    ("index.create", "too_many", "user.score"),
                    ("index.drop", "missing", None),
                    ("index.list", None, None),
                ],
            )
            self.assertTrue(all("lockWaitMs" not in item for item in payloads))


class NeutralAliasTests(unittest.TestCase):
    def _database_with_fake_request(self):
        database = Rizzbase("aliases.rizz", "passphrase", binary_path="missing-engine")
        calls = []

        def fake_request(operation, **fields):
            calls.append((operation, fields))
            return {
                "lobby": {"id": "collection-1", "name": "general"},
                "lobbies": [{"id": "collection-1", "name": "general"}],
                "yap": {"id": "document-1", "data": {"title": "hello"}},
                "yaps": [{"id": "document-1", "data": {"title": "hello"}}],
                "data": {"title": "hello"},
                "page": {"yaps": [], "nextCursor": "next"},
            }

        database._request = fake_request
        return database, calls

    def test_collection_and_document_aliases_delegate(self):
        database, calls = self._database_with_fake_request()
        self.assertEqual(database.create_collection("general")["id"], "collection-1")
        self.assertEqual(len(database.list_collections()), 1)
        self.assertIsNone(database.delete_collection("collection-1"))
        self.assertEqual(
            database.create_document("collection-1", "document-1", {"title": "hello"})["id"],
            "document-1",
        )
        self.assertEqual(
            len(database.create_documents("collection-1", [{"id": "document-1", "data": {}}])),
            1,
        )
        self.assertEqual(database.get_document("collection-1", "document-1"), {"title": "hello"})
        self.assertEqual(len(database.list_documents("collection-1")), 1)
        self.assertEqual(
            database.update_document("collection-1", "document-1", {"title": "updated"})["id"],
            "document-1",
        )
        self.assertIsNone(database.delete_document("collection-1", "document-1"))
        self.assertEqual(len(database.query_documents("collection-1", {"limit": 5})), 1)
        self.assertEqual(
            database.query_document_page("collection-1", {"limit": 5})["nextCursor"],
            "next",
        )
        self.assertEqual(
            calls,
            [
                ("lobby.create", {"name": "general"}),
                ("lobby.list", {}),
                ("lobby.delete", {"lobbyId": "collection-1"}),
                ("yap.create", {"lobbyId": "collection-1", "yapId": "document-1", "data": {"title": "hello"}}),
                ("yap.bulkCreate", {"lobbyId": "collection-1", "yaps": [{"id": "document-1", "data": {}}]}),
                ("yap.get", {"lobbyId": "collection-1", "yapId": "document-1"}),
                ("yap.list", {"lobbyId": "collection-1"}),
                ("yap.update", {"lobbyId": "collection-1", "yapId": "document-1", "data": {"title": "updated"}}),
                ("yap.delete", {"lobbyId": "collection-1", "yapId": "document-1"}),
                ("yap.query", {"lobbyId": "collection-1", "query": {"limit": 5}}),
                ("yap.query", {"lobbyId": "collection-1", "query": {"limit": 5}}),
            ],
        )

    def test_document_query_alias_chains_and_executes(self):
        database, calls = self._database_with_fake_request()
        query = database.query_collection("collection-1")
        self.assertIsInstance(query, DocumentQuery)
        self.assertIsInstance(query, YapQuery)
        chained = query.where("title", "==", "hello").order_by("title").limit(2)
        self.assertIsInstance(chained, DocumentQuery)
        self.assertEqual(len(chained.execute()), 1)
        self.assertEqual(chained.after("cursor").execute_page()["nextCursor"], "next")
        self.assertEqual(calls[0][0], "yap.query")
        self.assertEqual(calls[0][1]["lobbyId"], "collection-1")
        self.assertEqual(calls[1][1]["query"]["cursor"], "cursor")

    def test_neutral_batch_operations_translate_without_mutating_input(self):
        database, calls = self._database_with_fake_request()
        mutations = [
            {"operation": "collection.create", "collectionId": "c1", "name": "general"},
            {"operation": "collection.update", "collectionId": "c1", "name": "renamed"},
            {"operation": "document.create", "collectionId": "c1", "documentId": "d1", "data": {"n": 1}},
            {"operation": "document.update", "collectionId": "c1", "documentId": "d1", "data": {"n": 2}},
            {"operation": "document.delete", "collectionId": "c1", "documentId": "d1"},
            {"operation": "collection.delete", "collectionId": "c1"},
            {"operation": "yap.create", "lobbyId": "c2", "yapId": "legacy", "data": None},
        ]
        original = json.loads(json.dumps(mutations))
        database.apply_batch(mutations)
        self.assertEqual(mutations, original)
        self.assertEqual(
            calls,
            [("project.batch", {"mutations": [
                {"operation": "lobby.create", "lobbyId": "c1", "name": "general"},
                {"operation": "lobby.update", "lobbyId": "c1", "name": "renamed"},
                {"operation": "yap.create", "lobbyId": "c1", "yapId": "d1", "data": {"n": 1}},
                {"operation": "yap.update", "lobbyId": "c1", "yapId": "d1", "data": {"n": 2}},
                {"operation": "yap.delete", "lobbyId": "c1", "yapId": "d1"},
                {"operation": "lobby.delete", "lobbyId": "c1"},
                {"operation": "yap.create", "lobbyId": "c2", "yapId": "legacy", "data": None},
            ]})],
        )
        _validate_batch_mutations(mutations)
        self.assertEqual(_translate_batch_mutations(mutations)[0]["operation"], "lobby.create")

    def test_neutral_batch_shape_validation_precedes_engine_spawn(self):
        database, calls = self._database_with_fake_request()
        for mutations in (
            [{"operation": "collection.create", "collectionId": "c1"}],
            [{"operation": "document.create", "collectionId": "c1", "documentId": "d1", "data": {}, "lobbyId": "x"}],
            [{"operation": "document.delete", "collectionId": "c1", "yapId": "d1"}],
        ):
            with self.subTest(mutations=mutations):
                with self.assertRaises(RizzbaseError) as caught:
                    database.apply_batch(mutations)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
        self.assertEqual(calls, [])


class TimeSeriesTests(unittest.TestCase):
    def _database_with_fake_request(self):
        database = Rizzbase("series.rizz", "passphrase", binary_path="missing-engine")
        calls = []

        def fake_request(operation, **fields):
            calls.append((operation, fields))
            return {
                "timeSeries": {"id": "series1", "name": "sensors"},
                "timeSeriesList": [{"id": "series1", "name": "sensors"}],
                "points": [{"series": "kitchen", "metric": "temperature", "value": 21.5}],
                "aggregate": {"value": 21.5},
                "buckets": [{"start": "2026-12-23T12:00:00Z", "value": 21.5}],
                "pruned": 3,
            }

        database._request = fake_request
        return database, calls

    def test_time_series_methods_dispatch_and_unwrap(self):
        database, calls = self._database_with_fake_request()
        self.assertEqual(database.create_time_series("sensors")["id"], "series1")
        self.assertEqual(database.create_time_series("sensors", retention_ms=60000)["id"], "series1")
        self.assertEqual(len(database.list_time_series()), 1)
        self.assertIsNone(database.delete_time_series("series1"))
        points = [
            {
                "series": "kitchen",
                "metric": "temperature",
                "tags": {"room": "kitchen"},
                "timestamp": datetime(2026, 12, 23, 13, 0, tzinfo=timezone(timedelta(hours=1))),
                "value": 21.5,
            },
            {"series": "kitchen", "metric": "temperature", "timestamp": 0, "value": 1},
            {"series": "kitchen", "metric": "temperature", "timestamp": 1500.0, "value": 2},
        ]
        self.assertEqual(len(database.append_time_series_points("series1", points)), 1)
        self.assertIsInstance(points[0]["timestamp"], datetime)
        self.assertNotIn("tags", points[1])
        self.assertEqual(
            len(database.query_time_series("series1", {
                "series": "kitchen",
                "metric": "temperature",
                "tags": {"room": "kitchen"},
                "from": "2026-12-23T13:00:00+01:00",
                "to": datetime(2026, 12, 23, 12, 30),
                "limit": 10,
                "order": "DESC",
            })),
            1,
        )
        self.assertEqual(len(database.latest_time_series("series1", series="kitchen", metric="temperature")), 1)
        self.assertEqual(database.aggregate_time_series("series1", "avg", {"metric": "temperature"}), {"value": 21.5})
        self.assertEqual(database.aggregate_time_series("series1", {"metric": "temperature"}, "sum"), {"value": 21.5})
        self.assertEqual(len(database.downsample_time_series("series1", 60000, "avg", {"metric": "temperature"})), 1)
        self.assertEqual(
            database.aggregate_time_series("series1", {"metric": "temperature", "aggregate": "max"}),
            {"value": 21.5},
        )
        self.assertEqual(
            len(database.downsample_time_series("series1", {"metric": "temperature", "bucketMs": 30000, "aggregate": "min"})),
            1,
        )
        self.assertEqual(database.prune_time_series("series1", "2026-12-23T12:00:00Z"), 3)
        self.assertEqual(
            calls,
            [
                ("timeseries.create", {"name": "sensors"}),
                ("timeseries.create", {"name": "sensors", "retentionMs": 60000}),
                ("timeseries.list", {}),
                ("timeseries.delete", {"timeSeriesId": "series1"}),
                ("timeseries.append", {
                    "timeSeriesId": "series1",
                    "points": [
                        {
                            "series": "kitchen",
                            "metric": "temperature",
                            "tags": {"room": "kitchen"},
                            "timestamp": "2026-12-23T12:00:00Z",
                            "value": 21.5,
                        },
                        {
                            "series": "kitchen",
                            "metric": "temperature",
                            "timestamp": "1970-01-01T00:00:00Z",
                            "value": 1,
                        },
                        {
                            "series": "kitchen",
                            "metric": "temperature",
                            "timestamp": "1970-01-01T00:00:01.500000Z",
                            "value": 2,
                        },
                    ],
                }),
                ("timeseries.query", {
                    "timeSeriesId": "series1",
                    "timeSeriesQuery": {
                        "series": "kitchen",
                        "metric": "temperature",
                        "tags": {"room": "kitchen"},
                        "from": "2026-12-23T12:00:00Z",
                        "to": "2026-12-23T12:30:00Z",
                        "limit": 10,
                        "order": "desc",
                    },
                }),
                ("timeseries.latest", {
                    "timeSeriesId": "series1",
                    "timeSeriesQuery": {"series": "kitchen", "metric": "temperature"},
                }),
                ("timeseries.aggregate", {
                    "timeSeriesId": "series1",
                    "timeSeriesQuery": {"metric": "temperature", "aggregate": "avg"},
                }),
                ("timeseries.aggregate", {
                    "timeSeriesId": "series1",
                    "timeSeriesQuery": {"metric": "temperature", "aggregate": "sum"},
                }),
                ("timeseries.downsample", {
                    "timeSeriesId": "series1",
                    "timeSeriesQuery": {"metric": "temperature", "bucketMs": 60000, "aggregate": "avg"},
                }),
                ("timeseries.aggregate", {
                    "timeSeriesId": "series1",
                    "timeSeriesQuery": {"metric": "temperature", "aggregate": "max"},
                }),
                ("timeseries.downsample", {
                    "timeSeriesId": "series1",
                    "timeSeriesQuery": {"metric": "temperature", "bucketMs": 30000, "aggregate": "min"},
                }),
                ("timeseries.prune", {"timeSeriesId": "series1", "before": "2026-12-23T12:00:00Z"}),
            ],
        )

    def test_time_series_operation_sets(self):
        self.assertTrue({
            "timeseries.list",
            "timeseries.query",
            "timeseries.latest",
            "timeseries.aggregate",
            "timeseries.downsample",
        } <= _READ_OPERATIONS)
        self.assertTrue({
            "timeseries.create",
            "timeseries.delete",
            "timeseries.append",
            "timeseries.prune",
        } <= _WRITE_OPERATIONS)

    def test_time_series_validation_precedes_engine_spawn(self):
        database, calls = self._database_with_fake_request()
        valid_point = {"series": "kitchen", "metric": "temperature", "timestamp": 0, "value": 1}
        invalid_calls = (
            lambda: database.create_time_series(""),
            lambda: database.create_time_series("sensors", retention_ms=0),
            lambda: database.create_time_series("sensors", retention_ms=True),
            lambda: database.delete_time_series(""),
            lambda: database.append_time_series_points("series1", []),
            lambda: database.append_time_series_points("series1", [valid_point] * 1001),
            lambda: database.append_time_series_points("series1", [{"series": "kitchen"}]),
            lambda: database.append_time_series_points("series1", [{**valid_point, "extra": 1}]),
            lambda: database.append_time_series_points("series1", [{**valid_point, "value": float("nan")}]),
            lambda: database.append_time_series_points("series1", [{**valid_point, "value": float("inf")}]),
            lambda: database.append_time_series_points("series1", [{**valid_point, "value": True}]),
            lambda: database.append_time_series_points("series1", [{**valid_point, "value": "warm"}]),
            lambda: database.append_time_series_points("series1", [{**valid_point, "timestamp": True}]),
            lambda: database.append_time_series_points("series1", [{**valid_point, "timestamp": "not a time"}]),
            lambda: database.append_time_series_points("series1", [{**valid_point, "tags": {"room": 1}}]),
            lambda: database.query_time_series("series1", {"unknown": "option"}),
            lambda: database.query_time_series("series1", {"limit": True}),
            lambda: database.query_time_series("series1", {"limit": -1}),
            lambda: database.query_time_series("series1", {"order": "sideways"}),
            lambda: database.query_time_series("series1", {"from": 2000, "to": 1000}),
            lambda: database.latest_time_series("series1", {"limit": 1.5}),
            lambda: database.aggregate_time_series("series1", ""),
            lambda: database.aggregate_time_series("series1", "median"),
            lambda: database.append_time_series_points(
                "series1",
                [{**valid_point, "tags": {f"tag{index}": "value" for index in range(17)}}],
            ),
            lambda: database.downsample_time_series("series1", 0, "avg"),
            lambda: database.downsample_time_series("series1", True, "avg"),
            lambda: database.prune_time_series("series1", None),
        )
        for call in invalid_calls:
            with self.subTest(call=call):
                with self.assertRaises(RizzbaseError) as caught:
                    call()
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
