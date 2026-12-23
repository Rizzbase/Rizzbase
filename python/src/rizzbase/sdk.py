import json
import math
import os
import pathlib
import random
import re
import shutil
import subprocess
import tempfile
import threading
import time
from copy import deepcopy
from datetime import datetime, timedelta, timezone

from .errors import ErrorCode, RizzbaseError

MIN_ENGINE_VERSION = (1, 1, 0)
MAX_ENGINE_MAJOR = 2
MIN_PROJECT_FORMAT_VERSION = 1
MAX_PROJECT_FORMAT_VERSION = 2
MAX_REQUEST_SIZE = 64 << 10
MAX_RESPONSE_SIZE = 64 << 20
MAX_BACKUP_SIZE = 64 << 20

_VERSION_LOCK = threading.Lock()
_CHECKED_BINARIES: set[str] = set()
_ENGINE_ERROR_CODES = {
    ErrorCode.INVALID_ARGUMENT,
    ErrorCode.AUTHENTICATION_FAILED,
    ErrorCode.INVALID_FORMAT,
    ErrorCode.PROJECT_BUSY,
    ErrorCode.LOBBY_NOT_FOUND,
    ErrorCode.LOBBY_EXISTS,
    ErrorCode.YAP_NOT_FOUND,
    ErrorCode.YAP_EXISTS,
    ErrorCode.INDEX_NOT_FOUND,
    ErrorCode.INDEX_EXISTS,
    ErrorCode.INDEX_LIMIT,
    "TIME_SERIES_NOT_FOUND",
    "TIME_SERIES_EXISTS",
    ErrorCode.FILE_NOT_FOUND,
    ErrorCode.FILE_EXISTS,
    ErrorCode.PERMISSION_DENIED,
    ErrorCode.INVALID_BACKUP,
    ErrorCode.INVALID_CURSOR,
    ErrorCode.ENGINE_ERROR,
    ErrorCode.SYNC_NOT_ENABLED,
    ErrorCode.SYNC_IDENTITY_UNAVAILABLE,
    ErrorCode.SYNC_ALREADY_ENABLED,
    ErrorCode.SYNC_CONFLICT,
    ErrorCode.SYNC_CONFLICT_NOT_FOUND,
    ErrorCode.SYNC_INVALID_STATE,
    ErrorCode.SYNC_HISTORY_LIMIT,
    ErrorCode.SYNC_UNSUPPORTED_KEY,
    ErrorCode.SYNC_STALE_MEMBERSHIP,
    ErrorCode.SYNC_NOT_MEMBER,
    ErrorCode.SYNC_PERMISSION_DENIED,
    ErrorCode.SYNC_INVALID_MEMBERSHIP,
    ErrorCode.SYNC_INVALID_SIGNATURE,
    ErrorCode.SYNC_INVALID_OPERATION,
    ErrorCode.SYNC_OPERATION_COLLISION,
    ErrorCode.SYNC_MERGE_LIMIT,
    ErrorCode.SYNC_INVALID_TRANSITION,
    ErrorCode.SYNC_INVALID_CHECKPOINT,
    ErrorCode.SYNC_INVALID_VALUE,
}
_READ_OPERATIONS = {
    "open",
    "lobby.list",
    "yap.get",
    "yap.list",
    "yap.query",
    "event.list",
    "event.query",
    "index.list", "relation.schema.get", "relation.schema.list", "yap.aggregate", "yap.join",
    "timeseries.list",
    "timeseries.query",
    "timeseries.latest",
    "timeseries.aggregate",
    "timeseries.downsample",
}
_WRITE_OPERATIONS = {
    "create.paged",
    "project.migrate",
    "project.batch",
    "lobby.create",
    "lobby.delete",
    "yap.create",
    "yap.bulkCreate",
    "yap.update",
    "yap.delete",
    "sync.initialize",
    "event.append",
    "timeseries.create",
    "timeseries.delete",
    "timeseries.append",
    "timeseries.prune",
    "relation.schema.set",
    "relation.schema.delete",
}


def _invalid(message: str):
    raise RizzbaseError(message, ErrorCode.INVALID_ARGUMENT)


_INDEX_NAME_PATTERN = re.compile(r"[A-Za-z][A-Za-z0-9_-]*")


def _validate_index_name(name):
    if not isinstance(name, str) or len(name) > 64 or not _INDEX_NAME_PATTERN.fullmatch(name):
        _invalid("Index name must be 1 to 64 ASCII letters, digits, underscores, or hyphens and start with a letter.")


def _validate_index_field_path(field_path):
    if not isinstance(field_path, str) or not 1 <= len(field_path.encode("utf-8")) <= 256:
        _invalid("Index field path must be 1 to 256 bytes.")
    segments = field_path.split(".")
    if len(segments) > 8:
        _invalid("Index field path must have at most 8 segments.")
    for segment in segments:
        if not 1 <= len(segment.encode("utf-8")) <= 64 or segment.strip() != segment:
            _invalid("Each index field path segment must be 1 to 64 bytes without surrounding whitespace.")


def _validate_json(value, ancestors=None):
    if value is None or isinstance(value, (str, bool)):
        return
    if isinstance(value, int) and not isinstance(value, bool):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            _invalid("Yaps and filter values must contain only finite JSON numbers.")
        return
    if not isinstance(value, (list, dict)):
        _invalid("Yaps and filter values must contain only JSON values.")
    ancestors = ancestors if ancestors is not None else set()
    identity = id(value)
    if identity in ancestors:
        _invalid("Circular JSON values are not supported.")
    ancestors.add(identity)
    if isinstance(value, list):
        for item in value:
            _validate_json(item, ancestors)
    else:
        for key, item in value.items():
            if not isinstance(key, str):
                _invalid("JSON object keys must be strings.")
            _validate_json(item, ancestors)
    ancestors.remove(identity)


def _resolve_binary(binary_path):
    if binary_path is not None:
        candidate = pathlib.Path(binary_path).expanduser().resolve()
        if _is_executable(candidate):
            return str(candidate)
        raise _binary_unavailable(f"binary_path: {candidate}")

    configured = os.environ.get("RIZZBASE_BINARY")
    if configured:
        candidate = pathlib.Path(configured).expanduser().resolve()
        if _is_executable(candidate):
            return str(candidate)
        raise _binary_unavailable(f"RIZZBASE_BINARY: {candidate}")

    executable = "rizzbase.exe" if os.name == "nt" else "rizzbase"
    search_path = os.environ.get("PATH", "")
    candidates = [str((pathlib.Path(entry or ".") / executable).resolve()) for entry in search_path.split(os.pathsep)]
    for candidate in candidates:
        if _is_executable(pathlib.Path(candidate)):
            return candidate
    raise _binary_unavailable(f"PATH: {', '.join(candidates) if candidates else '(empty)'}")


def _is_executable(path):
    try:
        if not path.is_file():
            return False
        return os.name == "nt" or os.access(path, os.X_OK)
    except (OSError, ValueError):
        return False


def _binary_unavailable(searched):
    return RizzbaseError(
        f"Rizzbase engine not found or not executable. Searched {searched}. "
        "Install the Rizzbase engine and set RIZZBASE_BINARY or add it to PATH.",
        ErrorCode.BINARY_UNAVAILABLE,
    )


def _parse_version(text):
    try:
        value = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        value = None
    if not isinstance(value, dict):
        raise _incompatible()
    version = value.get("version")
    if not isinstance(version, str):
        raise _incompatible()
    if not re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version):
        raise _incompatible()
    parts = version.split(".")
    numbers = tuple(int(part) for part in parts)
    format_version = value.get("projectFormatVersion")
    if (
        isinstance(format_version, bool)
        or not isinstance(format_version, int)
        or not MIN_PROJECT_FORMAT_VERSION <= format_version <= MAX_PROJECT_FORMAT_VERSION
        or not (numbers >= MIN_ENGINE_VERSION and numbers[0] < MAX_ENGINE_MAJOR)
    ):
        raise _incompatible()


def _incompatible():
    return RizzbaseError(
        "Could not verify engine compatibility. Use a Rizzbase engine version in "
        "the supported range and check its --version output.",
        ErrorCode.ENGINE_INCOMPATIBLE,
    )


def _normalize_retry_options(options, timeout_s):
    if options is None:
        options = {}
    if not isinstance(options, dict):
        _invalid("retry must be a mapping.")
    allowed = {"max_attempts", "base_delay_ms", "max_delay_ms", "total_budget_ms", "lock_wait_ms"}
    unknown = set(options) - allowed
    if unknown:
        _invalid(f"Unknown retry option: {sorted(unknown)[0]}.")
    timeout_ms = timeout_s * 1000
    result = {
        "max_attempts": options.get("max_attempts", 3),
        "base_delay_ms": options.get("base_delay_ms", 75),
        "max_delay_ms": options.get("max_delay_ms", 1000),
        "total_budget_ms": options.get("total_budget_ms", min(2000, max(0, math.ceil(timeout_ms) - 1))),
        "lock_wait_ms": options.get("lock_wait_ms", min(1000, max(0, math.ceil(timeout_ms) - 1))),
    }
    attempts = result["max_attempts"]
    if isinstance(attempts, bool) or not isinstance(attempts, int) or not 1 <= attempts <= 10:
        _invalid("retry.max_attempts must be an integer from 1 to 10.")
    for name in ("base_delay_ms", "max_delay_ms", "total_budget_ms", "lock_wait_ms"):
        value = result[name]
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            _invalid(f"retry.{name} must be a non-negative integer.")
    if result["max_delay_ms"] < result["base_delay_ms"]:
        _invalid("retry.max_delay_ms must be at least retry.base_delay_ms.")
    if result["total_budget_ms"] >= timeout_ms:
        _invalid("retry.total_budget_ms must be less than timeout_s.")
    if result["lock_wait_ms"] >= timeout_ms:
        _invalid("retry.lock_wait_ms must be less than timeout_s.")
    return result


class _OutputLimitExceeded(Exception):
    pass


def _run_bounded(command, input_data, timeout_s, max_output):
    process = subprocess.Popen(
        command,
        stdin=subprocess.PIPE if input_data is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    chunks = []
    output_size = 0
    output_exceeded = threading.Event()

    def collect_output():
        nonlocal output_size
        while True:
            chunk = process.stdout.read1(8192)
            if not chunk:
                return
            output_size += len(chunk)
            if output_size > max_output:
                output_exceeded.set()
                try:
                    process.kill()
                except OSError:
                    pass
            elif not output_exceeded.is_set():
                chunks.append(chunk)

    reader = threading.Thread(target=collect_output, daemon=True)
    reader.start()
    writer = None
    if input_data is not None:
        def write_input():
            try:
                process.stdin.write(input_data)
                process.stdin.flush()
            except (BrokenPipeError, OSError, ValueError):
                pass
            finally:
                try:
                    process.stdin.close()
                except (BrokenPipeError, OSError, ValueError):
                    pass

        writer = threading.Thread(target=write_input, daemon=True)
        writer.start()

    try:
        return_code = process.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired as error:
        try:
            process.kill()
        except OSError:
            pass
        process.wait()
        if writer:
            writer.join(timeout=1)
        reader.join(timeout=1)
        process.stdout.close()
        raise error
    if writer:
        writer.join(timeout=1)
    reader.join(timeout=1)
    process.stdout.close()
    if output_exceeded.is_set():
        raise _OutputLimitExceeded()
    return return_code, b"".join(chunks)


def _ensure_compatible(binary):
    with _VERSION_LOCK:
        if binary in _CHECKED_BINARIES:
            return
    try:
        return_code, output = _run_bounded(
            [binary, "--version"],
            input_data=None,
            timeout_s=5,
            max_output=4096,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        if isinstance(error, subprocess.TimeoutExpired):
            raise _incompatible() from error
        raise _binary_unavailable(f"binary_path: {binary}") from error
    except _OutputLimitExceeded as error:
        raise _incompatible() from error
    if return_code != 0:
        raise _incompatible()
    _parse_version(output.decode("utf-8", errors="replace"))
    with _VERSION_LOCK:
        _CHECKED_BINARIES.add(binary)


def _validate_query(options):
    if not isinstance(options, dict):
        _invalid("query options must be a mapping.")
    if "limit" in options:
        limit = options["limit"]
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 0:
            _invalid("limit must be a non-negative integer.")
    if "cursor" in options and (not isinstance(options["cursor"], str) or len(options["cursor"]) > 4096):
        _invalid("cursor must be a string no longer than 4096 characters.")
    where = options.get("where", [])
    if not isinstance(where, list):
        _invalid("where must be a list of filters.")
    for item in where:
        if not isinstance(item, dict):
            _invalid("Query filters must be mappings.")
        field = item.get("field")
        if not isinstance(field, str) or any(not part.strip() for part in field.split(".")):
            _invalid("Query fields must have non-empty path segments.")
        if item.get("operator") not in ("==", "!=", ">", ">=", "<", "<="):
            _invalid(f"Invalid query operator: {item.get('operator')}.")
        if "value" not in item:
            _invalid("Query filters require a JSON value.")
        _validate_json(item["value"])
    if "orderBy" in options:
        order_by = options["orderBy"]
        if not isinstance(order_by, dict):
            _invalid("orderBy must be a mapping.")
        field = order_by.get("field")
        if not isinstance(field, str) or any(not part.strip() for part in field.split(".")):
            _invalid("orderBy field must have non-empty path segments.")
        if order_by.get("direction") not in ("asc", "desc"):
            _invalid("orderBy direction must be asc or desc.")


def _validate_time_series_id(time_series_id):
    if not isinstance(time_series_id, str) or not time_series_id.strip() or len(time_series_id.encode("utf-8")) > 128:
        _invalid("Time series IDs must be between 1 and 128 bytes.")


def _validate_time_series_label(value, field):
    if not isinstance(value, str) or not value.strip() or len(value.encode("utf-8")) > 256:
        _invalid(f"{field} must be between 1 and 256 bytes.")
    return value


def _validate_positive_ms(value, field):
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 2**53 - 1:
        _invalid(f"{field} must be a positive safe integer.")
    return value


def _coerce_timestamp(value, field="timestamp"):
    """Return an aware UTC datetime for a supported timestamp value.

    Datetime values and ISO 8601 strings without an offset are read as UTC.
    Integer and float values are epoch milliseconds.
    """
    if isinstance(value, bool):
        _invalid(f"{field} must be a datetime, epoch milliseconds, or an ISO 8601 string.")
    if isinstance(value, datetime):
        moment = value
    elif isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            _invalid(f"{field} must be a finite epoch millisecond value.")
        try:
            moment = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=value)
        except (OverflowError, ValueError):
            _invalid(f"{field} is outside the supported timestamp range.")
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            _invalid(f"{field} must be a datetime, epoch milliseconds, or an ISO 8601 string.")
        candidate = text[:-1] + "+00:00" if text[-1] in ("Z", "z") else text
        try:
            moment = datetime.fromisoformat(candidate)
        except ValueError:
            _invalid(f"{field} must be a datetime, epoch milliseconds, or an ISO 8601 string.")
    else:
        _invalid(f"{field} must be a datetime, epoch milliseconds, or an ISO 8601 string.")
    if moment.tzinfo is None or moment.utcoffset() is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def _normalize_timestamp(value, field="timestamp"):
    return _coerce_timestamp(value, field).isoformat().replace("+00:00", "Z")


def _validate_time_series_tags(tags):
    if not isinstance(tags, dict):
        _invalid("Time series tags must be a mapping of strings to strings.")
    if len(tags) > 16:
        _invalid("Time series tags must have at most 16 entries.")
    for key, value in tags.items():
        if not isinstance(key, str) or not key.strip() or len(key.encode("utf-8")) > 128:
            _invalid("Time series tag names must be between 1 and 128 bytes.")
        if not isinstance(value, str) or len(value.encode("utf-8")) > 256:
            _invalid("Time series tag values must be strings of at most 256 bytes.")
    return dict(tags)


def _normalize_time_series_point(point):
    if not isinstance(point, dict):
        _invalid("Each time series point must be a mapping.")
    if not {"series", "timestamp", "value"} <= set(point) <= {"series", "metric", "tags", "timestamp", "value"}:
        _invalid("Each time series point requires series, timestamp, and value, with optional metric and tags.")
    value = point["value"]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        _invalid("Time series point values must be finite numbers.")
    normalized = {"series": _validate_time_series_label(point["series"], "Time series point series")}
    if "metric" in point:
        normalized["metric"] = _validate_time_series_label(point["metric"], "Time series point metric")
    if "tags" in point:
        normalized["tags"] = _validate_time_series_tags(point["tags"])
    normalized["timestamp"] = _normalize_timestamp(point["timestamp"])
    normalized["value"] = value
    return normalized


_TIME_SERIES_QUERY_ALIASES = {
    "from_": "from",
    "from_time": "from",
    "start": "from",
    "to_": "to",
    "to_time": "to",
    "end": "to",
    "bucket_ms": "bucketMs",
}


def _normalize_time_series_query(options, keyword_options, extra_fields=()):
    if options is None:
        options = {}
    if not isinstance(options, dict):
        _invalid("time series query options must be a mapping.")
    merged = dict(options)
    for key, value in keyword_options.items():
        if key in merged:
            _invalid(f"Duplicate time series query option: {key}.")
        merged[key] = value
    allowed = {"series", "metric", "tags", "from", "to", "limit", "order", *extra_fields}
    normalized = {}
    bounds = {}
    for key, value in merged.items():
        field = _TIME_SERIES_QUERY_ALIASES.get(key, key)
        if field not in allowed:
            _invalid(f"Unknown time series query option: {key}.")
        if field in normalized:
            _invalid(f"Duplicate time series query option: {field}.")
        if value is None:
            continue
        if field in ("series", "metric"):
            normalized[field] = _validate_time_series_label(value, f"Time series query {field}")
        elif field == "tags":
            normalized[field] = _validate_time_series_tags(value)
        elif field in ("from", "to"):
            bounds[field] = _coerce_timestamp(value, f"time series query {field}")
            normalized[field] = bounds[field].isoformat().replace("+00:00", "Z")
        elif field == "limit":
            if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 2**53 - 1:
                _invalid("time series query limit must be a non negative safe integer.")
            normalized[field] = value
        elif field == "order":
            if not isinstance(value, str) or value.strip().lower() not in ("asc", "desc"):
                _invalid("time series query order must be asc or desc.")
            normalized[field] = value.strip().lower()
        elif field == "aggregate":
            normalized[field] = _validate_time_series_aggregate(value)
        elif field == "bucketMs":
            normalized[field] = _validate_positive_ms(value, "bucket_ms")
    if "from" in bounds and "to" in bounds and bounds["from"] > bounds["to"]:
        _invalid("time series query from must not be after to.")
    return normalized


def _validate_time_series_aggregate(aggregate):
    if not isinstance(aggregate, str) or aggregate.strip().lower() not in (
        "count",
        "sum",
        "avg",
        "min",
        "max",
        "first",
        "last",
    ):
        _invalid("Time series aggregate must be one of count, sum, avg, min, max, first, or last.")
    return aggregate.strip().lower()


# Neutral collection/document names for batch mutations. Each entry maps a
# neutral operation to its engine operation and the field names it renames.
_NEUTRAL_BATCH_OPERATIONS = {
    "collection.create": ("lobby.create", {"collectionId": "lobbyId", "name": "name"}),
    "collection.update": ("lobby.update", {"collectionId": "lobbyId", "name": "name"}),
    "collection.delete": ("lobby.delete", {"collectionId": "lobbyId"}),
    "document.create": ("yap.create", {"collectionId": "lobbyId", "documentId": "yapId", "data": "data"}),
    "document.update": ("yap.update", {"collectionId": "lobbyId", "documentId": "yapId", "data": "data"}),
    "document.delete": ("yap.delete", {"collectionId": "lobbyId", "documentId": "yapId"}),
}


def _translate_batch_mutations(mutations):
    """Return batch mutations in engine lobby/yap terms.

    Neutral collection/document operations are renamed; legacy operations
    pass through unchanged, so both spellings may be mixed in one batch.
    The caller's list and mappings are never modified.
    """
    if not isinstance(mutations, list):
        return mutations
    translated = []
    for mutation in mutations:
        if not isinstance(mutation, dict):
            translated.append(mutation)
            continue
        operation = mutation.get("operation")
        neutral = _NEUTRAL_BATCH_OPERATIONS.get(operation) if isinstance(operation, str) else None
        if neutral is None:
            translated.append(mutation)
            continue
        engine_operation, field_names = neutral
        expected = {"operation", *field_names}
        if set(mutation) != expected:
            _invalid(f"{operation} requires exactly: {', '.join(sorted(expected))}.")
        translated.append({
            "operation": engine_operation,
            **{engine_field: mutation[neutral_field] for neutral_field, engine_field in field_names.items()},
        })
    return translated


def _validate_batch_mutations(mutations):
    mutations = _translate_batch_mutations(mutations)
    if not isinstance(mutations, list) or not 1 <= len(mutations) <= 100:
        _invalid("mutations must be a non-empty list of at most 100 items.")
    fields = {
        "lobby.create": {"operation", "lobbyId", "name"},
        "lobby.update": {"operation", "lobbyId", "name"},
        "lobby.delete": {"operation", "lobbyId"},
        "yap.create": {"operation", "lobbyId", "yapId", "data"},
        "yap.update": {"operation", "lobbyId", "yapId", "data"},
        "yap.delete": {"operation", "lobbyId", "yapId"},
    }
    for mutation in mutations:
        if not isinstance(mutation, dict):
            _invalid("Each batch mutation must be a mapping.")
        operation = mutation.get("operation")
        allowed = fields.get(operation) if isinstance(operation, str) else None
        if allowed is None:
            _invalid("Unsupported batch mutation operation.")
        if set(mutation) != allowed:
            _invalid(f"{operation} requires exactly: {', '.join(sorted(allowed))}.")
        lobby_id = mutation["lobbyId"]
        if not isinstance(lobby_id, str) or not lobby_id.strip() or len(lobby_id.encode("utf-8")) > 128:
            _invalid("Lobby IDs must be between 1 and 128 bytes.")
        if operation.startswith("lobby."):
            if operation != "lobby.delete":
                name = mutation["name"]
                if not isinstance(name, str) or not name.strip() or len(name.encode("utf-8")) > 256:
                    _invalid("Lobby names must be between 1 and 256 bytes.")
        else:
            yap_id = mutation["yapId"]
            if not isinstance(yap_id, str) or not yap_id.strip() or len(yap_id.encode("utf-8")) > 128:
                _invalid("Yap IDs must be between 1 and 128 bytes.")
            if operation != "yap.delete":
                _validate_json(mutation["data"])


class Rizzbase:
    def __init__(self, path, passphrase, *, binary_path=None, timeout_s=30, retry=None):
        if not isinstance(path, str) or not path.endswith(".rizz"):
            _invalid("Invalid project path: expected a .rizz file.")
        if not isinstance(passphrase, str) or not passphrase:
            _invalid("Passphrase must not be empty.")
        if (isinstance(timeout_s, bool) or not isinstance(timeout_s, (int, float))
                or not math.isfinite(timeout_s) or timeout_s <= 0 or timeout_s > 2_147_483_647):
            _invalid("timeout_s must be a positive 32-bit timeout.")
        self.path = str(pathlib.Path(path).expanduser().resolve())
        self._passphrase = passphrase
        self._binary_path = binary_path
        self._timeout_s = timeout_s
        self._retry = _normalize_retry_options(retry, timeout_s)
        self._operation_lock = threading.RLock()

    def _request(self, operation, **fields):
        body = {
            "operation": operation,
            "path": self.path,
            "passphrase": self._passphrase,
            **fields,
        }
        if operation in _WRITE_OPERATIONS:
            body["lockWaitMs"] = self._retry["lock_wait_ms"]
        try:
            encoded = json.dumps(body, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        except (TypeError, ValueError) as error:
            _invalid(f"Request contains values that are not valid JSON: {error}")
        if len(encoded) > MAX_REQUEST_SIZE:
            _invalid("Engine requests cannot exceed 64 KiB.")

        with self._operation_lock:
            binary = _resolve_binary(self._binary_path)
            _ensure_compatible(binary)
            retry_deadline = None
            for attempt in range(1, self._retry["max_attempts"] + 1):
                attempt_timeout = self._timeout_s if attempt == 1 else min(
                    self._timeout_s,
                    max(0, retry_deadline - time.monotonic()),
                )
                if attempt_timeout <= 0:
                    raise RizzbaseError("Safe retry budget expired.", ErrorCode.ENGINE_TIMEOUT)
                try:
                    return_code, output = _run_bounded(
                        [binary],
                        input_data=encoded,
                        timeout_s=attempt_timeout,
                        max_output=MAX_RESPONSE_SIZE,
                    )
                    break
                except subprocess.TimeoutExpired as error:
                    timeout_error = RizzbaseError(
                        "Engine request timed out; writes are not automatically retried because their outcome may be ambiguous.",
                        ErrorCode.ENGINE_TIMEOUT,
                    )
                    can_retry = operation in _READ_OPERATIONS and attempt < self._retry["max_attempts"]
                    if not can_retry:
                        raise timeout_error from error
                    if retry_deadline is None:
                        retry_deadline = time.monotonic() + self._retry["total_budget_ms"] / 1000
                    remaining_ms = (retry_deadline - time.monotonic()) * 1000
                    if remaining_ms <= 0:
                        raise timeout_error from error
                    ceiling = min(self._retry["max_delay_ms"], self._retry["base_delay_ms"] * (2 ** (attempt - 1)))
                    delay_ms = random.uniform(0, min(ceiling, remaining_ms))
                    time.sleep(delay_ms / 1000)
                except OSError as error:
                    raise _binary_unavailable(f"binary_path: {binary}") from error
                except _OutputLimitExceeded as error:
                    raise RizzbaseError("Engine response exceeded its size limit.", ErrorCode.ENGINE_PROTOCOL_ERROR) from error

        if len(output) > MAX_RESPONSE_SIZE:
            raise RizzbaseError("Engine response exceeded its size limit.", ErrorCode.ENGINE_PROTOCOL_ERROR)
        try:
            response = json.loads(output)
        except (json.JSONDecodeError, UnicodeDecodeError) as error:
            raise RizzbaseError("Engine returned an invalid response.", ErrorCode.ENGINE_PROTOCOL_ERROR) from error
        if not isinstance(response, dict) or not isinstance(response.get("ok"), bool):
            raise RizzbaseError("Engine returned an invalid response.", ErrorCode.ENGINE_PROTOCOL_ERROR)
        if response["ok"] is False:
            code = response.get("errorCode")
            if code not in _ENGINE_ERROR_CODES:
                code = ErrorCode.ENGINE_ERROR
            message = response.get("error")
            context = response.get("errorContext")
            raise RizzbaseError(
                message if isinstance(message, str) else "Engine operation failed.",
                code,
                context if isinstance(context, dict) else None,
            )
        if return_code != 0:
            raise RizzbaseError("Engine exited unsuccessfully.", ErrorCode.ENGINE_ERROR)
        return response

    def create(self, name):
        return self._request("create", name=name)["project"]

    def create_paged(self, name):
        return self._request("create.paged", name=name)["project"]

    def migrate_to_paged(self, destination_path):
        if not isinstance(destination_path, str) or not destination_path.endswith(".rizz"):
            _invalid("Invalid destination path: expected a .rizz file.")
        destination = pathlib.Path(destination_path).expanduser().resolve()
        if str(destination) == self.path:
            _invalid("Migration destination must differ from the source Project path.")
        return self._request("project.migrate", destinationPath=str(destination))["project"]

    def open(self):
        return self._request("open")["project"]

    def initialize_sync(self):
        return self._request("sync.initialize")["syncIdentity"]

    def doctor(self):
        """Return non-destructive project diagnostics; supplying a passphrase enables full validation."""
        return self._request("doctor")["doctor"]

    def export(self, backup_path):
        if not isinstance(backup_path, str) or not backup_path.endswith(".json"):
            _invalid("Invalid backup path: expected a .json file.")
        destination = pathlib.Path(backup_path).expanduser().resolve()
        if str(destination) == self.path:
            _invalid("Backup path must differ from the Project path.")
        project = self.open()
        data = (json.dumps(project, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
        if len(data) > MAX_BACKUP_SIZE:
            raise RizzbaseError("Project JSON backup exceeds the 64 MiB limit.", ErrorCode.EXPORT_FAILED)
        temporary_directory = None
        try:
            temporary_directory = tempfile.mkdtemp(prefix=".rizzbase-backup-", dir=destination.parent)
            temporary = pathlib.Path(temporary_directory) / "backup.json"
            descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "wb") as backup:
                backup.write(data)
            os.link(temporary, destination)
        except FileExistsError as error:
            raise RizzbaseError("Backup destination already exists; choose a new file path.", ErrorCode.FILE_EXISTS) from error
        except FileNotFoundError as error:
            raise RizzbaseError("Backup destination directory does not exist.", ErrorCode.FILE_NOT_FOUND) from error
        except PermissionError as error:
            raise RizzbaseError("Permission denied while writing the backup.", ErrorCode.PERMISSION_DENIED) from error
        except OSError as error:
            raise RizzbaseError("Could not export the Project to a JSON backup.", ErrorCode.EXPORT_FAILED) from error
        finally:
            if temporary_directory:
                shutil.rmtree(temporary_directory, ignore_errors=True)

    def import_backup(self, backup_path):
        if not isinstance(backup_path, str) or not backup_path.endswith(".json"):
            _invalid("Invalid backup path: expected a .json file.")
        source = pathlib.Path(backup_path).expanduser().resolve()
        if str(source) == self.path:
            _invalid("Backup path must differ from the Project path.")
        return self._request("project.import", backupPath=str(source))["project"]

    def create_lobby(self, name):
        return self._request("lobby.create", name=name)["lobby"]

    def list_lobbies(self):
        return self._request("lobby.list").get("lobbies", [])

    def delete_lobby(self, lobby_id):
        self._request("lobby.delete", lobbyId=lobby_id)

    # Neutral aliases. A collection is a lobby and a document is a yap;
    # both spellings operate on exactly the same data.
    def create_collection(self, name):
        return self.create_lobby(name)

    def list_collections(self):
        return self.list_lobbies()

    def delete_collection(self, collection_id):
        return self.delete_lobby(collection_id)

    def create_index(self, name, field_path):
        _validate_index_name(name)
        _validate_index_field_path(field_path)
        self._request("index.create", indexName=name, fieldPath=field_path)

    def list_indexes(self):
        return self._request("index.list").get("indexes", [])

    def drop_index(self, name):
        _validate_index_name(name)
        self._request("index.drop", indexName=name)

    def set_relational_schema(self, schema):
        return self._request("relation.schema.set", schema=schema)["schema"]

    def get_relational_schema(self, lobby_id):
        return self._request("relation.schema.get", lobbyId=lobby_id)["schema"]

    def list_relational_schemas(self):
        return self._request("relation.schema.list").get("schemas", [])

    def delete_relational_schema(self, lobby_id):
        self._request("relation.schema.delete", lobbyId=lobby_id)

    def aggregate_yaps(self, lobby_id, options):
        return self._request("yap.aggregate", lobbyId=lobby_id, aggregateOptions=options).get("aggregates", [])

    def join_yaps(self, options):
        return self._request("yap.join", joinOptions=options).get("joinRows", [])

    def apply_batch(self, mutations):
        mutations = _translate_batch_mutations(mutations)
        _validate_batch_mutations(mutations)
        self._request("project.batch", mutations=mutations)

    def create_yap(self, lobby_id, yap_id, data):
        _validate_json(data)
        return self._request("yap.create", lobbyId=lobby_id, yapId=yap_id, data=data)["yap"]

    def create_yaps(self, lobby_id, yaps):
        if not isinstance(yaps, list) or not 1 <= len(yaps) <= 1000:
            _invalid("yaps must be a non-empty list of at most 1000 items.")
        ids = set()
        for yap in yaps:
            if not isinstance(yap, dict) or set(yap) != {"id", "data"}:
                _invalid("Each batch Yap must contain exactly id and data.")
            identifier = yap["id"]
            if not isinstance(identifier, str) or not identifier.strip() or len(identifier.encode("utf-8")) > 128:
                _invalid("Each Yap requires an ID between 1 and 128 bytes.")
            if identifier in ids:
                _invalid(f"Duplicate Yap ID in batch: {identifier}.")
            ids.add(identifier)
            _validate_json(yap["data"])
        return self._request("yap.bulkCreate", lobbyId=lobby_id, yaps=yaps).get("yaps", [])

    def get_yap(self, lobby_id, yap_id):
        return self._request("yap.get", lobbyId=lobby_id, yapId=yap_id)["data"]

    def list_yaps(self, lobby_id):
        return self._request("yap.list", lobbyId=lobby_id).get("yaps", [])

    def update_yap(self, lobby_id, yap_id, data):
        _validate_json(data)
        return self._request("yap.update", lobbyId=lobby_id, yapId=yap_id, data=data)["yap"]

    def delete_yap(self, lobby_id, yap_id):
        self._request("yap.delete", lobbyId=lobby_id, yapId=yap_id)

    def append_event(self, kind, data, source=""):
        if not isinstance(kind, str) or not kind.strip() or len(kind.encode("utf-8")) > 256:
            _invalid("Event kind must be between 1 and 256 bytes.")
        if not isinstance(source, str) or len(source.encode("utf-8")) > 256:
            _invalid("Event source must be at most 256 bytes.")
        _validate_json(data)
        return self._request("event.append", kind=kind, source=source, data=data)["event"]

    def list_events(self):
        return self._request("event.list").get("events", [])

    def query_events(self, options=None):
        if options is None:
            options = {}
        if not isinstance(options, dict):
            _invalid("event query options must be a mapping.")
        options = dict(options)
        allowed = {"kind", "source", "limit", "cursor"}
        unknown = set(options) - allowed
        if unknown:
            _invalid(f"Unknown event query option: {sorted(unknown)[0]}.")
        for field in ("kind", "source"):
            value = options.get(field)
            if value is not None and (not isinstance(value, str) or len(value.encode("utf-8")) > 256):
                _invalid(f"event {field} filter must be a string of at most 256 bytes.")
        limit = options.get("limit")
        if limit is not None and (isinstance(limit, bool) or not isinstance(limit, int) or limit < 0 or limit > 2**53 - 1):
            _invalid("event query limit must be a non-negative safe integer.")
        cursor = options.get("cursor")
        if cursor is not None and (not isinstance(cursor, str) or len(cursor) > 4096):
            _invalid("event query cursor must be a string no longer than 4096 characters.")
        return self._request("event.query", eventQuery=options)["eventPage"]

    def create_time_series(self, name, retention_ms=None):
        fields = {"name": _validate_time_series_label(name, "Time series name")}
        if retention_ms is not None:
            fields["retentionMs"] = _validate_positive_ms(retention_ms, "retention_ms")
        return self._request("timeseries.create", **fields)["timeSeries"]

    def list_time_series(self):
        return self._request("timeseries.list").get("timeSeriesList", [])

    def delete_time_series(self, time_series_id):
        _validate_time_series_id(time_series_id)
        self._request("timeseries.delete", timeSeriesId=time_series_id)

    def append_time_series_points(self, time_series_id, points):
        _validate_time_series_id(time_series_id)
        if not isinstance(points, (list, tuple)) or not 1 <= len(points) <= 1000:
            _invalid("points must be a list of 1 to 1000 time series points.")
        normalized = [_normalize_time_series_point(point) for point in points]
        return self._request("timeseries.append", timeSeriesId=time_series_id, points=normalized).get("points", [])

    def query_time_series(self, time_series_id, options=None, **keyword_options):
        _validate_time_series_id(time_series_id)
        query = _normalize_time_series_query(options, keyword_options)
        return self._request(
            "timeseries.query",
            timeSeriesId=time_series_id,
            timeSeriesQuery=query,
        ).get("points", [])

    def latest_time_series(self, time_series_id, options=None, **keyword_options):
        _validate_time_series_id(time_series_id)
        query = _normalize_time_series_query(options, keyword_options)
        return self._request(
            "timeseries.latest",
            timeSeriesId=time_series_id,
            timeSeriesQuery=query,
        ).get("points", [])

    def aggregate_time_series(self, time_series_id, aggregate=None, options=None, **keyword_options):
        _validate_time_series_id(time_series_id)
        if isinstance(aggregate, dict) and isinstance(options, str):
            aggregate, options = options, aggregate
        elif isinstance(aggregate, dict):
            aggregate, options = None, aggregate
        query = _normalize_time_series_query(options, keyword_options, extra_fields={"aggregate"})
        if aggregate is not None:
            validated = _validate_time_series_aggregate(aggregate)
            if "aggregate" in query and query["aggregate"] != validated:
                _invalid("Duplicate time series query option: aggregate.")
            query["aggregate"] = validated
        elif "aggregate" not in query:
            _validate_time_series_aggregate(aggregate)
        return self._request(
            "timeseries.aggregate",
            timeSeriesId=time_series_id,
            timeSeriesQuery=query,
        )["aggregate"]

    def downsample_time_series(self, time_series_id, bucket_ms=None, aggregate=None, options=None, **keyword_options):
        _validate_time_series_id(time_series_id)
        if isinstance(bucket_ms, dict) and isinstance(aggregate, int) and not isinstance(aggregate, bool) and isinstance(options, str):
            bucket_ms, aggregate, options = aggregate, options, bucket_ms
        elif isinstance(bucket_ms, dict):
            bucket_ms, options = None, bucket_ms
        if isinstance(aggregate, dict):
            aggregate, options = None, aggregate
        query = _normalize_time_series_query(
            options,
            keyword_options,
            extra_fields={"aggregate", "bucketMs"},
        )
        if bucket_ms is not None:
            validated_bucket = _validate_positive_ms(bucket_ms, "bucket_ms")
            if "bucketMs" in query and query["bucketMs"] != validated_bucket:
                _invalid("Duplicate time series query option: bucketMs.")
            query["bucketMs"] = validated_bucket
        elif "bucketMs" not in query:
            _validate_positive_ms(bucket_ms, "bucket_ms")
        if aggregate is not None:
            validated_aggregate = _validate_time_series_aggregate(aggregate)
            if "aggregate" in query and query["aggregate"] != validated_aggregate:
                _invalid("Duplicate time series query option: aggregate.")
            query["aggregate"] = validated_aggregate
        elif "aggregate" not in query:
            _validate_time_series_aggregate(aggregate)
        return self._request(
            "timeseries.downsample",
            timeSeriesId=time_series_id,
            timeSeriesQuery=query,
        ).get("buckets", [])

    def prune_time_series(self, time_series_id, before):
        _validate_time_series_id(time_series_id)
        return self._request(
            "timeseries.prune",
    "relation.schema.set",
    "relation.schema.delete",
            timeSeriesId=time_series_id,
            before=_normalize_timestamp(before, "before"),
        )["pruned"]

    def query_yaps(self, lobby_id, options=None):
        options = deepcopy(options or {})
        _validate_query(options)
        return self._request("yap.query", lobbyId=lobby_id, query=options).get("yaps", [])

    def query_yap_page(self, lobby_id, options=None):
        options = deepcopy(options or {})
        _validate_query(options)
        return self._request("yap.query", lobbyId=lobby_id, query=options)["page"]

    def query(self, lobby_id):
        return YapQuery(self, lobby_id)

    # Neutral document aliases for the yap methods above.
    def create_document(self, collection_id, document_id, data):
        return self.create_yap(collection_id, document_id, data)

    def create_documents(self, collection_id, documents):
        return self.create_yaps(collection_id, documents)

    def get_document(self, collection_id, document_id):
        return self.get_yap(collection_id, document_id)

    def list_documents(self, collection_id):
        return self.list_yaps(collection_id)

    def update_document(self, collection_id, document_id, data):
        return self.update_yap(collection_id, document_id, data)

    def delete_document(self, collection_id, document_id):
        return self.delete_yap(collection_id, document_id)

    def query_documents(self, collection_id, options=None):
        return self.query_yaps(collection_id, options)

    def query_document_page(self, collection_id, options=None):
        return self.query_yap_page(collection_id, options)

    def query_collection(self, collection_id):
        return DocumentQuery(self, collection_id)


class YapQuery:
    def __init__(self, database, lobby_id, options=None):
        self._database = database
        self._lobby_id = lobby_id
        self._options = options or {}

    def where(self, field, operator, value):
        options = deepcopy(self._options)
        options.setdefault("where", []).append({"field": field, "operator": operator, "value": value})
        _validate_query(options)
        return type(self)(self._database, self._lobby_id, options)

    def order_by(self, field, direction="asc"):
        options = deepcopy(self._options)
        options["orderBy"] = {"field": field, "direction": direction}
        _validate_query(options)
        return type(self)(self._database, self._lobby_id, options)

    def limit(self, count):
        options = deepcopy(self._options)
        options["limit"] = count
        _validate_query(options)
        return type(self)(self._database, self._lobby_id, options)

    def after(self, cursor):
        options = deepcopy(self._options)
        options["cursor"] = cursor
        _validate_query(options)
        return type(self)(self._database, self._lobby_id, options)

    def execute(self):
        return self._database.query_yaps(self._lobby_id, self._options)

    def execute_page(self):
        return self._database.query_yap_page(self._lobby_id, self._options)


class DocumentQuery(YapQuery):
    """Neutral alias for :class:`YapQuery`, returned by ``query_collection``."""
