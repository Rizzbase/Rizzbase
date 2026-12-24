"""Mini Cloud mode for the Python SDK.

A Project stays one encrypted file. Cloud mode moves that file between the
local machine and the Rizzbase Mini Cloud, nothing more: pull the file down,
work on it with the local engine exactly as before, then push it back. The
server only ever holds ciphertext, and every push carries the version the
writer started from, so a stale copy can never overwrite fresh work.

    from rizzbase import RizzbaseCloud

    cloud = RizzbaseCloud()  # reads RIZZBASE_CLOUD_API_KEY
    project = cloud.create_project("Field Notes")
    version = cloud.push(project.id, "field-notes.rizz", expected_version=1)
    version = cloud.pull(project.id, "field-notes.rizz")
"""

import json
import os
import pathlib
import re
import shutil
import time
import tempfile
import urllib.error
import urllib.parse
import urllib.request

from .errors import ErrorCode, RizzbaseError

DEFAULT_CLOUD_URL = "https://api.rizzbase.tech"
_API_KEY_ENV = "RIZZBASE_CLOUD_API_KEY"
_CLOUD_URL_ENV = "RIZZBASE_CLOUD_URL"
# Cloudflare refuses the default urllib signature at the edge, so the SDK
# always introduces itself properly.
_USER_AGENT = "rizzbase-python/1.3.0"


def _segment(value, name):
    """One encoded path segment. An id such as ../../keys, if it ever
    arrives from untrusted input, must never retarget the call to
    another API route under the caller's key."""
    if not isinstance(value, str) or not value.strip():
        raise RizzbaseError(
            f"{name} must be a non empty string.", ErrorCode.INVALID_ARGUMENT
        )
    return urllib.parse.quote(value, safe="")


class CloudProject:
    """One project record as the cloud knows it. The file itself stays local
    or in cloud storage; this is only the record."""

    def __init__(self, id, name, size_bytes, version, created_at, updated_at, role=None):
        self.id = id
        self.name = name
        self.size_bytes = size_bytes
        self.version = version
        self.created_at = created_at
        self.updated_at = updated_at
        self.role = role

    @classmethod
    def from_api(cls, payload):
        return cls(
            id=payload["id"],
            name=payload["name"],
            size_bytes=payload["sizeBytes"],
            version=payload["version"],
            created_at=payload.get("createdAt"),
            updated_at=payload.get("updatedAt"),
            role=payload.get("role"),
        )

    def __eq__(self, other):
        if not isinstance(other, CloudProject):
            return NotImplemented
        return (
            self.id,
            self.name,
            self.size_bytes,
            self.version,
            self.created_at,
            self.updated_at,
        ) == (
            other.id,
            other.name,
            other.size_bytes,
            other.version,
            other.created_at,
            other.updated_at,
        )

    def __repr__(self):
        return (
            f"CloudProject(id={self.id!r}, name={self.name!r}, "
            f"size_bytes={self.size_bytes!r}, version={self.version!r})"
        )


class CloudKey:
    """One API key record. The plain key exists only on the object returned
    by create_key, in the moment it is created, and never again."""

    def __init__(self, id, name, created_at, api_key=None, last_used_at=None, revoked_at=None):
        self.id = id
        self.name = name
        self.created_at = created_at
        self.api_key = api_key
        self.last_used_at = last_used_at
        self.revoked_at = revoked_at

    def __repr__(self):
        return f"CloudKey(id={self.id!r}, name={self.name!r})"


class CloudUsage:
    """Account usage against the current allowance."""

    def __init__(self, project_count, project_limit, storage_bytes, storage_limit_bytes):
        self.project_count = project_count
        self.project_limit = project_limit
        self.storage_bytes = storage_bytes
        self.storage_limit_bytes = storage_limit_bytes

    @classmethod
    def from_api(cls, payload):
        return cls(
            project_count=payload["projectCount"],
            project_limit=payload["projectLimit"],
            storage_bytes=payload["storageBytes"],
            storage_limit_bytes=payload["storageLimitBytes"],
        )


class CloudPack:
    """One encrypted change pack as the cloud orders it. The pack bytes are
    ciphertext sealed on the sending device. The cloud holds routing facts
    only and never record content."""

    def __init__(self, id, project_id, base_version, version, device_id, size_bytes, created_at=None):
        self.id = id
        self.project_id = project_id
        self.base_version = base_version
        self.version = version
        self.device_id = device_id
        self.size_bytes = size_bytes
        self.created_at = created_at

    @classmethod
    def from_api(cls, payload):
        return cls(
            id=payload["id"],
            project_id=payload["projectId"],
            base_version=payload["baseVersion"],
            version=payload["version"],
            device_id=payload["deviceId"],
            size_bytes=payload["sizeBytes"],
            created_at=payload.get("createdAt"),
        )

    def __repr__(self):
        return (
            f"CloudPack(id={self.id!r}, project_id={self.project_id!r}, "
            f"base_version={self.base_version!r}, version={self.version!r})"
        )


class CloudObject:
    """One encrypted storage object record. Bytes are ciphertext sealed
    on the device; the record holds an opaque id, size and timestamps."""

    def __init__(self, id, project_id, size_bytes, created_at=None, updated_at=None):
        self.id = id
        self.project_id = project_id
        self.size_bytes = size_bytes
        self.created_at = created_at
        self.updated_at = updated_at

    @classmethod
    def from_api(cls, payload):
        return cls(
            id=payload["id"],
            project_id=payload["projectId"],
            size_bytes=payload["sizeBytes"],
            created_at=payload.get("createdAt"),
            updated_at=payload.get("updatedAt"),
        )

    def __repr__(self):
        return f"CloudObject(id={self.id!r}, size_bytes={self.size_bytes!r})"


class CloudMember:
    """One project member. Role is owner, editor or viewer."""

    def __init__(self, user_id, email, role, created_at=None):
        self.user_id = user_id
        self.email = email
        self.role = role
        self.created_at = created_at

    @classmethod
    def from_api(cls, payload):
        return cls(
            user_id=payload["userId"],
            email=payload["email"],
            role=payload["role"],
            created_at=payload.get("createdAt"),
        )

    def __repr__(self):
        return f"CloudMember(email={self.email!r}, role={self.role!r})"


class CloudPackList:
    """Packs newer than a version, oldest first, with the current project
    version so a device knows when it has caught up."""

    def __init__(self, current_version, packs):
        self.current_version = current_version
        self.packs = packs


class CloudSyncResult:
    """Versions involved in one completed sync."""

    def __init__(self, starting_version, pulled, version):
        self.starting_version = starting_version
        self.pulled = pulled
        self.version = version


class RizzbaseCloud:
    """Client for the Mini Cloud API. One client acts for one account, using
    one API key."""

    def __init__(self, api_key=None, base_url=None, timeout=60):
        key = api_key if api_key is not None else os.environ.get(_API_KEY_ENV)
        if not key:
            raise RizzbaseError(
                "No cloud API key. Pass api_key or set the "
                "RIZZBASE_CLOUD_API_KEY environment variable.",
                ErrorCode.MISSING_API_KEY,
            )
        url = base_url if base_url is not None else os.environ.get(_CLOUD_URL_ENV)
        self._base_url = (url or DEFAULT_CLOUD_URL).rstrip("/")
        self._api_key = key
        self._timeout = timeout

    # -- transport ---------------------------------------------------------

    def _request(self, method, path, body=None, headers=None, raw=False):
        request_headers = {"X-Api-Key": self._api_key, "User-Agent": _USER_AGENT}
        if headers:
            request_headers.update(headers)
        data = body
        if isinstance(body, (dict, list)):
            data = json.dumps(body).encode("utf-8")
            request_headers["content-type"] = "application/json"
        request = urllib.request.Request(
            self._base_url + path, data=data, headers=request_headers, method=method
        )
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                payload = response.read()
                if raw:
                    return payload, response.headers
                return json.loads(payload.decode("utf-8")), response.headers
        except urllib.error.HTTPError as error:
            raise self._to_error(error) from error
        except urllib.error.URLError as error:
            raise RizzbaseError(
                f"The cloud could not be reached: {error.reason}",
                ErrorCode.CLOUD_UNREACHABLE,
            ) from error

    @staticmethod
    def _to_error(error):
        raw = error.read()
        code = ErrorCode.CLOUD_HTTP_ERROR
        message = f"The cloud answered with status {error.code}."
        try:
            payload = json.loads(raw.decode("utf-8"))
            server_error = payload.get("error") or {}
            if server_error.get("code"):
                code = server_error["code"]
            if server_error.get("message"):
                message = server_error["message"]
        except (ValueError, UnicodeDecodeError, AttributeError):
            pass
        return RizzbaseError(message, code, context={"status": error.code})

    # -- projects ----------------------------------------------------------

    def list_projects(self):
        payload, _ = self._request("GET", "/projects")
        return [CloudProject.from_api(item) for item in payload["projects"]]

    def create_project(self, name):
        if not isinstance(name, str) or not name.strip():
            raise RizzbaseError(
                "A project name must be a non empty string.",
                ErrorCode.INVALID_ARGUMENT,
            )
        payload, _ = self._request("POST", "/projects", body={"name": name})
        return CloudProject.from_api(payload["project"])

    def pull(self, project_id, destination):
        """Download the encrypted project file to destination and return the
        version pulled. The write lands through a temp file in the same
        folder, so a failed pull never truncates a good local copy."""
        payload, headers = self._request(
            "GET", f"/projects/{_segment(project_id, 'project_id')}/file", raw=True
        )
        version_header = headers.get("X-Project-Version")
        if version_header is None:
            raise RizzbaseError(
                "The cloud answered without a project version.",
                ErrorCode.CLOUD_HTTP_ERROR,
            )
        target = pathlib.Path(destination).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        handle, temp_name = tempfile.mkstemp(
            dir=str(target.parent), prefix=target.name + ".", suffix=".part"
        )
        try:
            with os.fdopen(handle, "wb") as stream:
                stream.write(payload)
            os.replace(temp_name, target)
        except BaseException:
            try:
                os.unlink(temp_name)
            except OSError:
                pass
            raise
        return int(version_header)

    def push(self, project_id, source, expected_version):
        """Upload the encrypted project file from source. expected_version is
        the version the work started from, normally the one pull returned.
        Returns the new version. A stale start raises VERSION_CONFLICT and
        nothing is written on the server."""
        if not isinstance(expected_version, int) or isinstance(expected_version, bool):
            raise RizzbaseError(
                "expected_version must be the integer version the work started from.",
                ErrorCode.INVALID_ARGUMENT,
            )
        path = pathlib.Path(source).expanduser()
        if not path.is_file():
            raise RizzbaseError(
                f"There is no file to push at {path}.",
                ErrorCode.FILE_NOT_FOUND,
            )
        payload, _ = self._request(
            "PUT",
            f"/projects/{_segment(project_id, 'project_id')}/file",
            body=path.read_bytes(),
            headers={"X-Expected-Version": str(expected_version)},
        )
        return int(payload["project"]["version"])

    def sync(self, project_id, local_path, work):
        """Pull, run local work, then push with the pulled version.

        work receives a dict with path, version and pulled. If another
        writer wins during the work, the changed local file is copied
        aside, the fresh cloud copy is pulled back to local_path, and
        VERSION_CONFLICT is raised with conflict_path and fresh_version
        in error.context. Nothing is overwritten on the server.
        """
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if not callable(work):
            raise RizzbaseError("work must be callable.", ErrorCode.INVALID_ARGUMENT)
        project = next((item for item in self.list_projects() if item.id == project_id), None)
        if project is None:
            raise RizzbaseError("That project does not exist.", ErrorCode.NOT_FOUND)
        target = pathlib.Path(local_path).expanduser()
        starting_version = project.version
        pulled = False
        try:
            starting_version = self.pull(project_id, target)
            pulled = True
        except RizzbaseError as error:
            if error.code != ErrorCode.NOT_FOUND or project.size_bytes != 0:
                raise
        work({"path": str(target), "version": starting_version, "pulled": pulled})
        try:
            version = self.push(project_id, target, expected_version=starting_version)
            return CloudSyncResult(starting_version, pulled, version)
        except RizzbaseError as error:
            if error.code != ErrorCode.VERSION_CONFLICT:
                raise
            conflict_path = target.with_name(f"{target.name}.conflict-{int(time.time() * 1000)}")
            shutil.copyfile(target, conflict_path)
            fresh_version = None
            try:
                fresh_version = self.pull(project_id, target)
            except RizzbaseError:
                pass
            raise RizzbaseError(
                "The project changed while you worked. Your copy was saved aside and the fresh copy was pulled. Reapply your changes, then sync again.",
                ErrorCode.VERSION_CONFLICT,
                context={
                    "conflict_path": str(conflict_path),
                    "fresh_version": fresh_version,
                    "local_path": str(target),
                    "starting_version": starting_version,
                },
            ) from error

    def push_pack(self, project_id, pack, expected_version, device_id):
        """Upload one encrypted change pack for real time sync. The caller
        seals the pack with the project key first; this client moves
        ciphertext only. expected_version is the version the changes
        started from. A stale start raises VERSION_CONFLICT, the pack is
        not stored, and the local copy stays untouched for reapply.
        Returns the stored pack, whose version is the new project
        version."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if not isinstance(pack, (bytes, bytearray, memoryview)) or len(pack) == 0:
            raise RizzbaseError("pack must be non empty ciphertext bytes.", ErrorCode.INVALID_ARGUMENT)
        if not isinstance(expected_version, int) or isinstance(expected_version, bool) or expected_version < 1:
            raise RizzbaseError(
                "expected_version must be the integer version the work started from.",
                ErrorCode.INVALID_ARGUMENT,
            )
        if not isinstance(device_id, str) or not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", device_id):
            raise RizzbaseError(
                "device_id must be a plain label of letters, digits, dots, underscores or dashes.",
                ErrorCode.INVALID_ARGUMENT,
            )
        payload, _ = self._request(
            "POST",
            f"/projects/{_segment(project_id, 'project_id')}/packs",
            body=bytes(pack),
            headers={"X-Expected-Version": str(expected_version), "X-Device-Id": device_id},
        )
        return CloudPack.from_api(payload["pack"])

    def list_packs(self, project_id, since_version=0):
        """List packs newer than since_version, oldest first, so a device
        can catch up in order. Metadata only; fetch bytes with pull_pack."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if not isinstance(since_version, int) or isinstance(since_version, bool) or since_version < 0:
            raise RizzbaseError("since_version must be a non negative integer.", ErrorCode.INVALID_ARGUMENT)
        payload, _ = self._request("GET", f"/projects/{_segment(project_id, 'project_id')}/packs?since={since_version}")
        return CloudPackList(
            current_version=payload["currentVersion"],
            packs=[CloudPack.from_api(item) for item in payload["packs"]],
        )

    def pull_pack(self, project_id, pack_id):
        """Download one pack as ciphertext bytes. Decrypt and apply
        locally; the cloud never sees plain records."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if not isinstance(pack_id, str) or not pack_id.strip():
            raise RizzbaseError("pack_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        payload, _ = self._request("GET", f"/projects/{_segment(project_id, 'project_id')}/packs/{_segment(pack_id, 'pack_id')}", raw=True)
        return payload

    def put_object(self, project_id, object_id, data):
        """Store one encrypted object beside a project. Seal the bytes
        on the device first and choose an opaque object id, never a
        plain file name."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if not isinstance(object_id, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", object_id) or ".." in object_id:
            raise RizzbaseError(
                "object_id must be an opaque label of letters, digits, dots, underscores or dashes.",
                ErrorCode.INVALID_ARGUMENT,
            )
        if not isinstance(data, (bytes, bytearray, memoryview)) or len(data) == 0:
            raise RizzbaseError("data must be non empty ciphertext bytes.", ErrorCode.INVALID_ARGUMENT)
        payload, _ = self._request(
            "PUT", f"/projects/{_segment(project_id, 'project_id')}/objects/{_segment(object_id, 'object_id')}", body=bytes(data)
        )
        return CloudObject.from_api(payload["object"])

    def list_objects(self, project_id):
        """List storage object records for a project. Metadata only."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        payload, _ = self._request("GET", f"/projects/{_segment(project_id, 'project_id')}/objects")
        return [CloudObject.from_api(item) for item in payload["objects"]]

    def get_object(self, project_id, object_id):
        """Download one object as ciphertext bytes. Decrypt locally."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if not isinstance(object_id, str) or not object_id.strip():
            raise RizzbaseError("object_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        payload, _ = self._request(
            "GET", f"/projects/{_segment(project_id, 'project_id')}/objects/{_segment(object_id, 'object_id')}", raw=True
        )
        return payload

    def delete_object(self, project_id, object_id):
        """Delete one storage object and free its allowance."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if not isinstance(object_id, str) or not object_id.strip():
            raise RizzbaseError("object_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        self._request("DELETE", f"/projects/{_segment(project_id, 'project_id')}/objects/{_segment(object_id, 'object_id')}")
        return True

    def list_members(self, project_id):
        """List project members. Any member may read the list."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        payload, _ = self._request("GET", f"/projects/{_segment(project_id, 'project_id')}/members")
        return [CloudMember.from_api(item) for item in payload["members"]]

    def add_member(self, project_id, email, role):
        """Add or update a member by email. Owner only."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if role not in ("editor", "viewer"):
            raise RizzbaseError("role must be editor or viewer.", ErrorCode.INVALID_ARGUMENT)
        payload, _ = self._request(
            "POST", f"/projects/{_segment(project_id, 'project_id')}/members", body={"email": email, "role": role}
        )
        return CloudMember.from_api(payload["member"])

    def remove_member(self, project_id, user_id):
        """Remove a member at once. Owner only."""
        if not isinstance(project_id, str) or not project_id.strip():
            raise RizzbaseError("project_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        if not isinstance(user_id, str) or not user_id.strip():
            raise RizzbaseError("user_id must be a non empty string.", ErrorCode.INVALID_ARGUMENT)
        self._request("DELETE", f"/projects/{_segment(project_id, 'project_id')}/members/{_segment(user_id, 'user_id')}")
        return True

    def list_keys(self):
        payload, _ = self._request("GET", "/keys")
        return [
            CloudKey(
                id=key["id"],
                name=key["name"],
                created_at=key.get("createdAt"),
                last_used_at=key.get("lastUsedAt"),
                revoked_at=key.get("revokedAt"),
            )
            for key in payload["keys"]
        ]

    def usage(self):
        payload, _ = self._request("GET", "/usage")
        return CloudUsage.from_api(payload)

    # -- keys ----------------------------------------------------------------

    def create_key(self, name=None):
        body = {} if name is None else {"name": name}
        payload, _ = self._request("POST", "/keys", body=body)
        key = payload["key"]
        return CloudKey(
            id=key["id"],
            name=key["name"],
            created_at=key.get("createdAt"),
            api_key=key["apiKey"],
        )

    def revoke_key(self, key_id):
        self._request("DELETE", f"/keys/{_segment(key_id, 'key_id')}")
        return True
