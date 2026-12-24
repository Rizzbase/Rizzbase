import json
import os
import pathlib
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from rizzbase.cloud import RizzbaseCloud
from rizzbase.errors import ErrorCode, RizzbaseError

SEED_KEY = "rzb_seed_test_key"


class _FakeCloud:
    """An in memory stand in for the Mini Cloud API, faithful to the contract
    in cloud/API.md: key auth, version guarded uploads, one time keys."""

    def __init__(self):
        self.keys = {"key-seed": {"user": "user-1", "hash": SEED_KEY, "revoked": False, "name": "Seed"}}
        self.projects = {}
        self.files = {}
        self.packs = {}
        self.objects = {}
        self.counter = 0

    def next_id(self, prefix):
        self.counter += 1
        return f"{prefix}-{self.counter}"


def _make_handler(cloud):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, status, payload, headers=None):
            body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json" if not isinstance(payload, bytes) else "application/octet-stream")
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _error(self, status, code, message):
            self._send(status, {"error": {"code": code, "message": message}})

        def _auth(self):
            key = self.headers.get("X-Api-Key")
            if not key:
                self._error(401, "MISSING_API_KEY", "Send your API key in the X-Api-Key header.")
                return None
            for record in cloud.keys.values():
                if record["hash"] == key and not record["revoked"]:
                    return record["user"]
            self._error(401, "INVALID_API_KEY", "That API key is not active.")
            return None

        def _project(self, user, project_id):
            project = cloud.projects.get(project_id)
            if project is None or project["user"] != user:
                return None
            return project

        def _project_json(self, project):
            return {
                "id": project["id"],
                "name": project["name"],
                "sizeBytes": len(cloud.files.get(project["id"], b"")),
                "version": project["version"],
                "createdAt": "2026-12-02 00:00:00",
                "updatedAt": "2026-12-02 00:00:00",
            }

        def do_GET(self):
            cloud.last_user_agent = self.headers.get("User-Agent")
            if self.path == "/projects":
                user = self._auth()
                if user is None:
                    return
                mine = [p for p in cloud.projects.values() if p["user"] == user]
                return self._send(200, {"projects": [self._project_json(p) for p in mine]})
            if self.path == "/keys":
                user = self._auth()
                if user is None:
                    return
                keys = [
                    {"id": key_id, "name": record["name"], "createdAt": "2026-12-02 00:00:00", "lastUsedAt": None, "revokedAt": "2026-12-02 01:00:00" if record["revoked"] else None}
                    for key_id, record in cloud.keys.items() if record["user"] == user
                ]
                return self._send(200, {"keys": keys})
            if self.path == "/usage":
                user = self._auth()
                if user is None:
                    return
                mine = [p for p in cloud.projects.values() if p["user"] == user]
                return self._send(200, {"projectCount": len(mine), "projectLimit": 3, "storageBytes": sum(len(cloud.files.get(p["id"], b"")) for p in mine), "storageLimitBytes": 100 * 1024 * 1024})
            path, _, query = self.path.partition("?")
            parts = path.strip("/").split("/")
            if len(parts) in (3, 4) and parts[0] == "projects" and parts[2] == "packs":
                user = self._auth()
                if user is None:
                    return
                project = self._project(user, parts[1])
                if project is None:
                    return self._error(404, "NOT_FOUND", "That project does not exist.")
                records = cloud.packs.get(project["id"], [])
                if len(parts) == 3:
                    since = 0
                    for pair in query.split("&"):
                        if pair.startswith("since="):
                            since = int(pair.split("=", 1)[1])
                    listed = [
                        {key: record[key] for key in ("id", "projectId", "baseVersion", "version", "deviceId", "sizeBytes", "createdAt")}
                        for record in records if record["version"] > since
                    ]
                    return self._send(200, {"currentVersion": project["version"], "packs": listed})
                for record in records:
                    if record["id"] == parts[3]:
                        return self._send(
                            200,
                            record["bytes"],
                            headers={"X-Pack-Version": str(record["version"]), "X-Base-Version": str(record["baseVersion"])},
                        )
                return self._error(404, "NOT_FOUND", "That pack does not exist.")
            if len(parts) in (3, 4) and parts[0] == "projects" and parts[2] == "objects":
                user = self._auth()
                if user is None:
                    return
                project = self._project(user, parts[1])
                if project is None:
                    return self._error(404, "NOT_FOUND", "That project does not exist.")
                stored = cloud.objects.get(project["id"], {})
                if len(parts) == 3:
                    listed = [
                        {"id": oid, "projectId": project["id"], "sizeBytes": len(data), "createdAt": "2026-12-12", "updatedAt": "2026-12-12"}
                        for oid, data in sorted(stored.items())
                    ]
                    return self._send(200, {"projectId": project["id"], "objects": listed})
                if parts[3] not in stored:
                    return self._error(404, "NOT_FOUND", "That storage object does not exist.")
                return self._send(200, stored[parts[3]])
            if len(parts) == 3 and parts[0] == "projects" and parts[2] == "file":
                user = self._auth()
                if user is None:
                    return
                project = self._project(user, parts[1])
                if project is None or project["id"] not in cloud.files:
                    return self._error(404, "NOT_FOUND", "That project does not exist.")
                return self._send(
                    200,
                    cloud.files[project["id"]],
                    headers={"X-Project-Version": str(project["version"])},
                )
            return self._error(404, "NOT_FOUND", "No route matches that path.")

        def do_POST(self):
            user = self._auth()
            if user is None:
                return
            length = int(self.headers.get("content-length") or 0)
            parts = self.path.strip("/").split("/")
            if len(parts) == 3 and parts[0] == "projects" and parts[2] == "packs":
                project = self._project(user, parts[1])
                if project is None:
                    self.rfile.read(length)
                    return self._error(404, "NOT_FOUND", "That project does not exist.")
                data = self.rfile.read(length)
                expected = self.headers.get("X-Expected-Version")
                if expected is None or not expected.isdigit() or int(expected) != project["version"]:
                    return self._send(409, {"error": {"code": "VERSION_CONFLICT", "message": "The project changed since you pulled it.", "currentVersion": project["version"]}})
                record = {
                    "id": cloud.next_id("pack"),
                    "projectId": project["id"],
                    "baseVersion": project["version"],
                    "version": project["version"] + 1,
                    "deviceId": self.headers.get("X-Device-Id"),
                    "sizeBytes": len(data),
                    "createdAt": "2026-12-11 00:00:00",
                    "bytes": data,
                }
                project["version"] += 1
                cloud.packs.setdefault(project["id"], []).append(record)
                listed = {key: record[key] for key in ("id", "projectId", "baseVersion", "version", "deviceId", "sizeBytes", "createdAt")}
                return self._send(201, {"pack": listed})
            body = json.loads(self.rfile.read(length) or b"{}")
            if self.path == "/projects":
                project = {"id": cloud.next_id("project"), "user": user, "name": body["name"], "version": 1}
                cloud.projects[project["id"]] = project
                return self._send(201, {"project": self._project_json(project)})
            if self.path == "/keys":
                plain = "rzb_" + cloud.next_id("plain")
                key_id = cloud.next_id("key")
                cloud.keys[key_id] = {"user": user, "hash": plain, "revoked": False, "name": body.get("name", "Untitled key")}
                return self._send(201, {"key": {"id": key_id, "name": body.get("name", "Untitled key"), "apiKey": plain, "createdAt": "2026-12-02 00:00:00"}})
            return self._error(404, "NOT_FOUND", "No route matches that path.")

        def do_PUT(self):
            parts = self.path.strip("/").split("/")
            user = self._auth()
            if user is None:
                return
            if len(parts) == 4 and parts[0] == "projects" and parts[2] == "objects":
                project = self._project(user, parts[1])
                if project is None:
                    return self._error(404, "NOT_FOUND", "That project does not exist.")
                length = int(self.headers.get("content-length") or 0)
                data = self.rfile.read(length)
                stored = cloud.objects.setdefault(project["id"], {})
                existed = parts[3] in stored
                stored[parts[3]] = data
                record = {"id": parts[3], "projectId": project["id"], "sizeBytes": len(data), "createdAt": "2026-12-12", "updatedAt": "2026-12-12"}
                return self._send(200 if existed else 201, {"object": record})
            if len(parts) == 3 and parts[0] == "projects" and parts[2] == "file":
                project = self._project(user, parts[1])
                if project is None:
                    return self._error(404, "NOT_FOUND", "That project does not exist.")
                expected = self.headers.get("X-Expected-Version")
                if expected is None or not expected.isdigit():
                    return self._error(400, "VALIDATION_FAILED", "Send the version you started from.")
                if int(expected) != project["version"]:
                    return self._error(409, "VERSION_CONFLICT", "The project changed since you pulled it.")
                length = int(self.headers.get("content-length") or 0)
                cloud.files[project["id"]] = self.rfile.read(length)
                project["version"] += 1
                return self._send(200, {"project": {"id": project["id"], "version": project["version"], "sizeBytes": len(cloud.files[project["id"]])}})
            return self._error(404, "NOT_FOUND", "No route matches that path.")

        def do_DELETE(self):
            parts = self.path.strip("/").split("/")
            user = self._auth()
            if user is None:
                return
            if len(parts) == 4 and parts[0] == "projects" and parts[2] == "objects":
                project = self._project(user, parts[1])
                if project is None or parts[3] not in cloud.objects.get(project["id"], {}):
                    return self._error(404, "NOT_FOUND", "That storage object does not exist.")
                del cloud.objects[project["id"]][parts[3]]
                return self._send(200, {"object": {"id": parts[3], "deleted": True}})
            if len(parts) == 2 and parts[0] == "keys":
                record = cloud.keys.get(parts[1])
                if record is None or record["user"] != user:
                    return self._error(404, "NOT_FOUND", "That API key does not exist.")
                record["revoked"] = True
                return self._send(200, {"key": {"id": parts[1], "revoked": True}})
            return self._error(404, "NOT_FOUND", "No route matches that path.")

    return Handler


class CloudClientTests(unittest.TestCase):
    def setUp(self):
        self.cloud_state = _FakeCloud()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(self.cloud_state))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.server.shutdown)
        self.base_url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.client = RizzbaseCloud(api_key=SEED_KEY, base_url=self.base_url)
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.local = pathlib.Path(self.directory.name) / "notes.rizz"

    def test_missing_key_is_a_clean_error(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(RizzbaseError) as caught:
                RizzbaseCloud(base_url=self.base_url)
        self.assertEqual(caught.exception.code, ErrorCode.MISSING_API_KEY)

    def test_client_sends_an_sdk_user_agent(self):
        self.client.list_projects()
        self.assertTrue(self.cloud_state.last_user_agent.startswith("rizzbase-python"))

    def test_key_can_come_from_the_environment(self):
        with patch.dict(os.environ, {"RIZZBASE_CLOUD_API_KEY": SEED_KEY}, clear=True):
            client = RizzbaseCloud(base_url=self.base_url)
        self.assertEqual(client.list_projects(), [])

    def test_wrong_key_maps_to_invalid_api_key(self):
        client = RizzbaseCloud(api_key="rzb_nope", base_url=self.base_url)
        with self.assertRaises(RizzbaseError) as caught:
            client.list_projects()
        self.assertEqual(caught.exception.code, ErrorCode.INVALID_API_KEY)

    def test_unreachable_cloud_maps_to_cloud_unreachable(self):
        client = RizzbaseCloud(api_key=SEED_KEY, base_url="http://127.0.0.1:1", timeout=2)
        with self.assertRaises(RizzbaseError) as caught:
            client.list_projects()
        self.assertEqual(caught.exception.code, ErrorCode.CLOUD_UNREACHABLE)

    def test_create_list_push_pull_round_trip(self):
        project = self.client.create_project("Field Notes")
        self.assertEqual(project.version, 1)
        self.assertIn(project, self.client.list_projects())

        with self.assertRaises(RizzbaseError) as caught:
            self.client.pull(project.id, self.local)
        self.assertEqual(caught.exception.code, ErrorCode.NOT_FOUND)

        self.local.write_bytes(b"encrypted-bytes-one")
        version = self.client.push(project.id, self.local, expected_version=1)
        self.assertEqual(version, 2)

        pulled = pathlib.Path(self.directory.name) / "pulled.rizz"
        version = self.client.pull(project.id, pulled)
        self.assertEqual(version, 2)
        self.assertEqual(pulled.read_bytes(), b"encrypted-bytes-one")

    def test_stale_push_conflicts_and_fresh_push_wins(self):
        project = self.client.create_project("Shared Draft")
        self.local.write_bytes(b"draft-one")
        self.assertEqual(self.client.push(project.id, self.local, expected_version=1), 2)

        self.local.write_bytes(b"draft-two-from-a-stale-copy")
        with self.assertRaises(RizzbaseError) as caught:
            self.client.push(project.id, self.local, expected_version=1)
        self.assertEqual(caught.exception.code, ErrorCode.VERSION_CONFLICT)

        version = self.client.pull(project.id, self.local)
        self.assertEqual(version, 2)
        self.assertEqual(self.local.read_bytes(), b"draft-one")
        self.local.write_bytes(b"draft-two")
        self.assertEqual(self.client.push(project.id, self.local, expected_version=2), 3)

    def test_push_missing_file_is_file_not_found(self):
        project = self.client.create_project("Ghost")
        with self.assertRaises(RizzbaseError) as caught:
            self.client.push(project.id, self.local, expected_version=1)
        self.assertEqual(caught.exception.code, ErrorCode.FILE_NOT_FOUND)

    def test_key_create_and_revoke(self):
        created = self.client.create_key("laptop")
        self.assertTrue(created.api_key.startswith("rzb_"))
        other = RizzbaseCloud(api_key=created.api_key, base_url=self.base_url)
        self.assertIsInstance(other.list_projects(), list)
        self.assertTrue(self.client.revoke_key(created.id))
        with self.assertRaises(RizzbaseError) as caught:
            other.list_projects()
        self.assertEqual(caught.exception.code, ErrorCode.INVALID_API_KEY)

    def test_key_listing_usage_and_sync(self):
        project = self.client.create_project("Sync Notes")
        def first_work(state):
            self.assertFalse(state["pulled"])
            self.assertEqual(state["version"], 1)
            self.local.write_bytes(b"sync-one")
        first = self.client.sync(project.id, self.local, first_work)
        self.assertEqual((first.starting_version, first.pulled, first.version), (1, False, 2))
        def second_work(state):
            self.assertTrue(state["pulled"])
            self.assertEqual(self.local.read_bytes(), b"sync-one")
            self.local.write_bytes(b"sync-two")
        self.assertEqual(self.client.sync(project.id, self.local, second_work).version, 3)
        keys = self.client.list_keys()
        self.assertTrue(any(key.name == "Seed" and key.api_key is None for key in keys))
        usage = self.client.usage()
        self.assertEqual(usage.project_count, 1)
        self.assertEqual(usage.project_limit, 3)
        self.assertEqual(usage.storage_bytes, len(b"sync-two"))

    def test_sync_conflict_saves_local_copy_and_pulls_fresh(self):
        project = self.client.create_project("Conflict Notes")
        self.local.write_bytes(b"base")
        self.client.push(project.id, self.local, expected_version=1)
        other = pathlib.Path(self.directory.name) / "other.rizz"
        def work(state):
            self.local.write_bytes(b"my-change")
            other.write_bytes(b"fresh-change")
            self.client.push(project.id, other, expected_version=2)
        with self.assertRaises(RizzbaseError) as caught:
            self.client.sync(project.id, self.local, work)
        self.assertEqual(caught.exception.code, ErrorCode.VERSION_CONFLICT)
        self.assertEqual(caught.exception.context["fresh_version"], 3)
        self.assertEqual(pathlib.Path(caught.exception.context["conflict_path"]).read_bytes(), b"my-change")
        self.assertEqual(self.local.read_bytes(), b"fresh-change")

    def test_pack_push_list_pull_and_stale_conflict(self):
        project = self.client.create_project("Live Notes")
        first = self.client.push_pack(project.id, b"sealed-one", expected_version=1, device_id="phone-1")
        self.assertEqual((first.base_version, first.version, first.device_id, first.size_bytes), (1, 2, "phone-1", 10))
        second = self.client.push_pack(project.id, b"sealed-two", expected_version=2, device_id="laptop.2")
        self.assertEqual(second.version, 3)

        listed = self.client.list_packs(project.id, since_version=1)
        self.assertEqual(listed.current_version, 3)
        self.assertEqual([pack.id for pack in listed.packs], [first.id, second.id])
        self.assertEqual(self.client.pull_pack(project.id, first.id), b"sealed-one")
        self.assertEqual(self.client.pull_pack(project.id, second.id), b"sealed-two")

        with self.assertRaises(RizzbaseError) as caught:
            self.client.push_pack(project.id, b"sealed-stale", expected_version=1, device_id="phone-1")
        self.assertEqual(caught.exception.code, ErrorCode.VERSION_CONFLICT)
        self.assertEqual(len(self.client.list_packs(project.id).packs), 2)

        for bad_call in (
            lambda: self.client.push_pack(project.id, b"", expected_version=3, device_id="phone-1"),
            lambda: self.client.push_pack(project.id, b"x", expected_version=0, device_id="phone-1"),
            lambda: self.client.push_pack(project.id, b"x", expected_version=3, device_id="bad device"),
            lambda: self.client.list_packs(project.id, since_version=-1),
            lambda: self.client.pull_pack(project.id, ""),
        ):
            with self.assertRaises(RizzbaseError) as caught:
                bad_call()
            self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)

    def test_object_put_list_get_delete(self):
        project = self.client.create_project("Files")
        stored = self.client.put_object(project.id, "photo-01.enc", b"sealed-photo")
        self.assertEqual((stored.id, stored.size_bytes), ("photo-01.enc", 12))
        self.assertEqual([item.id for item in self.client.list_objects(project.id)], ["photo-01.enc"])
        self.assertEqual(self.client.get_object(project.id, "photo-01.enc"), b"sealed-photo")
        replaced = self.client.put_object(project.id, "photo-01.enc", b"sealed2")
        self.assertEqual(replaced.size_bytes, 7)
        self.assertTrue(self.client.delete_object(project.id, "photo-01.enc"))
        self.assertEqual(self.client.list_objects(project.id), [])
        for bad_call in (
            lambda: self.client.put_object(project.id, "../plain.jpg", b"x"),
            lambda: self.client.put_object(project.id, "ok.enc", b""),
            lambda: self.client.get_object(project.id, ""),
        ):
            with self.assertRaises(RizzbaseError) as caught:
                bad_call()
            self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)



class CloudPathEncodingTest(unittest.TestCase):
    def test_ids_are_one_encoded_path_segment(self):
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                seen.append(self.path)
                body = json.dumps(
                    {"error": {"code": "NOT_FOUND", "message": "no"}}
                ).encode()
                self.send_response(404)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            cloud = RizzbaseCloud(
                api_key=SEED_KEY,
                base_url=f"http://127.0.0.1:{server.server_address[1]}",
            )
            with tempfile.TemporaryDirectory() as directory:
                with self.assertRaises(RizzbaseError) as caught:
                    cloud.pull("../keys?x=1", pathlib.Path(directory) / "x.rizz")
            self.assertEqual(caught.exception.code, ErrorCode.NOT_FOUND)
            self.assertEqual(seen, ["/projects/..%2Fkeys%3Fx%3D1/file"])
            with self.assertRaises(RizzbaseError) as caught:
                cloud.revoke_key("")
            self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
            self.assertEqual(len(seen), 1)
        finally:
            server.shutdown()
            server.server_close()

if __name__ == "__main__":
    unittest.main()
