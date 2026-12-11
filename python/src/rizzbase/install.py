"""Explicit engine installation for the Python SDK.

Nothing in this module runs on import or as a side effect of using the SDK.
The engine is downloaded only when a caller invokes :func:`install_engine`
directly.
"""

import hashlib
import hmac
import json
import os
import pathlib
import platform
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request

from .errors import ErrorCode, RizzbaseError

DEFAULT_RELEASE_BASE_URL = "https://github.com/Rizzbase/Rizzbase/releases/download"
DEFAULT_RELEASE_API_URL = "https://api.github.com/repos/Rizzbase/Rizzbase/releases/latest"

_MAX_API_RESPONSE_SIZE = 1 << 20
_MAX_CHECKSUM_SIZE = 1 << 20
_MAX_ASSET_SIZE = 128 << 20
_DOWNLOAD_TIMEOUT_S = 60
_USER_AGENT = "rizzbase-python/1.3.0"
_STABLE_VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
_CHECKSUM_LINE = re.compile(r"([0-9a-fA-F]{64})[ \t]+\*?(\S+)")


def _invalid(message):
    raise RizzbaseError(message, ErrorCode.INVALID_ARGUMENT)


def _install_failed(message):
    raise RizzbaseError(message, ErrorCode.BINARY_UNAVAILABLE)


def _validate_version(version):
    if not isinstance(version, str):
        _invalid("version must be a stable semantic version such as 1.3.0, or None for the latest release.")
    candidate = version[1:] if version.startswith("v") else version
    if not _STABLE_VERSION.fullmatch(candidate):
        _invalid("version must be a stable semantic version such as 1.3.0, or None for the latest release.")
    return candidate


def _validate_base_url(value, name):
    if not isinstance(value, str) or not value.strip():
        _invalid(f"{name} must be a non empty URL string.")
    candidate = value.strip().rstrip("/")
    _validate_url(candidate, name)
    parsed = urllib.parse.urlsplit(candidate)
    if parsed.query or parsed.fragment:
        _invalid(f"{name} must not contain a query string or fragment.")
    return candidate


def _validate_url(url, name="URL"):
    if not isinstance(url, str) or any(character.isspace() for character in url):
        _invalid(f"{name} is not a valid URL.")
    try:
        parsed = urllib.parse.urlsplit(url)
        # Accessing port validates it when one is present.
        parsed.port
    except ValueError:
        _invalid(f"{name} is not a valid URL.")
    host = parsed.hostname.lower() if parsed.hostname else ""
    if parsed.username or parsed.password:
        _invalid(f"{name} must not contain credentials.")
    if parsed.scheme == "https" and host:
        return
    if parsed.scheme == "http" and host in ("localhost", "127.0.0.1"):
        return
    _invalid(f"{name} must use HTTPS. Plain HTTP is allowed only for localhost and 127.0.0.1.")


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _validate_url(newurl, "Redirect URL")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open(url, accept):
    _validate_url(url)
    request = urllib.request.Request(
        url,
        headers={"Accept": accept, "User-Agent": _USER_AGENT},
        method="GET",
    )
    opener = urllib.request.build_opener(_SafeRedirectHandler())
    try:
        response = opener.open(request, timeout=_DOWNLOAD_TIMEOUT_S)
    except urllib.error.HTTPError as error:
        status = error.code
        error.close()
        _install_failed(f"Could not download {url}: the server answered with status {status}.")
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        reason = getattr(error, "reason", error)
        _install_failed(f"Could not download {url}: {reason}.")
    try:
        _validate_url(response.geturl(), "Redirect URL")
    except BaseException:
        response.close()
        raise
    return response


def _check_content_length(response, url, limit, description):
    raw = response.headers.get("Content-Length")
    if raw is None:
        return
    try:
        length = int(raw)
    except (TypeError, ValueError):
        _install_failed(f"Could not download {description} from {url}: invalid Content Length header.")
    if length < 0 or length > limit:
        _install_failed(f"The {description} at {url} exceeds the {limit} byte size limit.")


def _download_bytes(url, limit, description, accept="*/*"):
    with _open(url, accept) as response:
        _check_content_length(response, url, limit, description)
        try:
            payload = response.read(limit + 1)
        except (OSError, TimeoutError) as error:
            _install_failed(f"Could not download {description} from {url}: {error}.")
    if len(payload) > limit:
        _install_failed(f"The {description} at {url} exceeds the {limit} byte size limit.")
    return payload


def _latest_version(release_api_url):
    # Accept either the full latest release endpoint (the default) or a
    # repository API base such as the one the shell installer uses.
    url = release_api_url if release_api_url.endswith("/releases/latest") else f"{release_api_url}/releases/latest"
    payload = _download_bytes(
        url,
        _MAX_API_RESPONSE_SIZE,
        "latest release response",
        accept="application/vnd.github+json",
    )
    try:
        data = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        _install_failed("Could not determine the latest Rizzbase release: the release API returned invalid JSON.")
    tag = data.get("tag_name") if isinstance(data, dict) else None
    if not isinstance(tag, str):
        _install_failed("Could not determine the latest Rizzbase release: the release API returned no tag_name.")
    try:
        return _validate_version(tag)
    except RizzbaseError:
        _install_failed(
            f"Could not install the latest Rizzbase release: tag {tag!r} is not a stable semantic version."
        )


def _release_asset(system=None, machine=None):
    system_name = (system if system is not None else platform.system()).lower()
    machine_name = (machine if machine is not None else platform.machine()).lower()
    if system_name not in ("linux", "darwin", "windows"):
        _install_failed(
            f"Unsupported operating system: {system_name or 'unknown'}. "
            "Rizzbase engine releases support Linux, macOS, and Windows."
        )
    if machine_name in ("x86_64", "amd64", "x64"):
        architecture = "amd64"
    elif machine_name in ("aarch64", "arm64"):
        architecture = "arm64"
    else:
        _install_failed(
            f"Unsupported architecture: {machine_name or 'unknown'}. "
            "Rizzbase engine releases support x64 and arm64."
        )
    asset = f"rizzbase-{system_name}-{architecture}"
    if system_name == "windows":
        asset += ".exe"
    return asset


def _expected_checksum(manifest, asset):
    try:
        text = manifest.decode("utf-8")
    except UnicodeDecodeError:
        _install_failed("The SHA256SUMS manifest is not valid UTF-8 text.")
    matches = []
    for line in text.splitlines():
        match = _CHECKSUM_LINE.fullmatch(line.strip())
        if match and match.group(2) == asset:
            matches.append(match.group(1).lower())
    if len(matches) != 1:
        _install_failed(
            f"The SHA256SUMS manifest must contain exactly one checksum entry for {asset}; found {len(matches)}."
        )
    return matches[0]


def _download_asset(url, destination_stream):
    digest = hashlib.sha256()
    total = 0
    with _open(url, "application/octet-stream") as response:
        _check_content_length(response, url, _MAX_ASSET_SIZE, "engine asset")
        while True:
            try:
                chunk = response.read(64 << 10)
            except (OSError, TimeoutError) as error:
                _install_failed(f"Could not download the engine asset from {url}: {error}.")
            if not chunk:
                break
            total += len(chunk)
            if total > _MAX_ASSET_SIZE:
                _install_failed(f"The engine asset at {url} exceeds the {_MAX_ASSET_SIZE} byte size limit.")
            digest.update(chunk)
            destination_stream.write(chunk)
    if total == 0:
        _install_failed(f"The engine asset at {url} is empty.")
    return digest.hexdigest()


def install_engine(
    version=None,
    install_dir=None,
    release_base_url=DEFAULT_RELEASE_BASE_URL,
    release_api_url=DEFAULT_RELEASE_API_URL,
):
    """Download, verify, and install the Rizzbase engine binary.

    This helper is explicit opt in only. Importing the SDK, constructing
    :class:`~rizzbase.Rizzbase`, and every other SDK operation leave the
    engine exactly as they found it; nothing is downloaded unless this
    function is called.

    ``version`` pins a stable semantic version such as ``"1.3.0"`` (a
    leading ``"v"`` is accepted). When it is ``None`` or ``"latest"``, the
    latest release is resolved through the GitHub API for
    ``Rizzbase/Rizzbase``. ``install_dir`` defaults to ``~/.rizzbase/bin``.

    The platform asset and its ``SHA256SUMS`` manifest are downloaded over
    HTTPS (plain HTTP is accepted only for localhost test servers), the
    asset is checked against the single exact checksum entry for its name,
    and only then is it moved into place atomically. A failure at any point
    leaves an existing installation untouched. Returns the installed binary
    path as a string.
    """
    release_base = _validate_base_url(release_base_url, "release_base_url")
    release_api = _validate_base_url(release_api_url, "release_api_url")
    asset = _release_asset()
    is_windows = asset.endswith(".exe")

    if install_dir is None:
        target_dir = pathlib.Path.home() / ".rizzbase" / "bin"
    elif isinstance(install_dir, (str, os.PathLike)) and str(install_dir).strip():
        target_dir = pathlib.Path(install_dir).expanduser()
    else:
        _invalid("install_dir must be a non empty path or None.")

    if version is None or version == "latest":
        resolved_version = _latest_version(release_api)
    else:
        resolved_version = _validate_version(version)
    try:
        target_dir = target_dir.resolve()
        target_dir.mkdir(parents=True, exist_ok=True)
    except (OSError, RuntimeError) as error:
        _install_failed(f"Could not create the install directory {target_dir}: {error}.")
    if not target_dir.is_dir():
        _install_failed(f"Install directory {target_dir} is not a directory.")

    destination = target_dir / ("rizzbase.exe" if is_windows else "rizzbase")
    release_url = f"{release_base}/v{resolved_version}"

    manifest = _download_bytes(
        f"{release_url}/SHA256SUMS",
        _MAX_CHECKSUM_SIZE,
        "checksum manifest",
    )
    expected = _expected_checksum(manifest, asset)

    temporary_path = None
    try:
        descriptor, temporary_name = tempfile.mkstemp(
            dir=str(target_dir),
            prefix=".rizzbase-install-",
        )
        temporary_path = pathlib.Path(temporary_name)
        with os.fdopen(descriptor, "wb") as stream:
            actual = _download_asset(f"{release_url}/{asset}", stream)
            stream.flush()
            os.fsync(stream.fileno())
        if not hmac.compare_digest(actual, expected):
            _install_failed(
                f"Checksum mismatch for {asset}; the existing installation was not changed."
            )
        if not is_windows:
            os.chmod(temporary_path, 0o755)
        os.replace(temporary_path, destination)
        temporary_path = None
    except RizzbaseError:
        raise
    except OSError as error:
        _install_failed(
            f"Could not install the Rizzbase engine at {destination}: {error}. "
            "The existing installation was not changed."
        )
    finally:
        if temporary_path is not None:
            try:
                temporary_path.unlink()
            except OSError:
                pass

    if not is_windows:
        # Best effort durability for the rename itself.
        try:
            directory_fd = os.open(target_dir, os.O_RDONLY)
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
        except OSError:
            pass
    return str(destination)
