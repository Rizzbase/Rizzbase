import hashlib
import http.server
import json
import os
import pathlib
import stat
import tempfile
import threading
import unittest

from rizzbase import install_engine
from rizzbase.errors import ErrorCode, RizzbaseError
from rizzbase.install import _expected_checksum, _release_asset


class _ReleaseServer:
    """Serve fixed routes over plain HTTP on 127.0.0.1 for install tests."""

    def __init__(self, routes):
        self.routes = routes
        self.requests = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                outer.requests.append(self.path)
                payload = outer.routes.get(self.path)
                if payload is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *args):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    @property
    def base_url(self):
        return f"http://127.0.0.1:{self.server.server_address[1]}"


def _routes(asset, payload, manifest=None, version="1.3.0"):
    if manifest is None:
        digest = hashlib.sha256(payload).hexdigest()
        manifest = f"{digest}  {asset}\n".encode()
    return {
        f"/releases/download/v{version}/{asset}": payload,
        f"/releases/download/v{version}/SHA256SUMS": manifest,
    }


class InstallEngineTests(unittest.TestCase):
    def test_pinned_install_replaces_existing_binary(self):
        asset = _release_asset()
        payload = b"new engine bytes"
        with tempfile.TemporaryDirectory() as directory:
            install_dir = pathlib.Path(directory) / "bin"
            install_dir.mkdir()
            destination = install_dir / ("rizzbase.exe" if os.name == "nt" else "rizzbase")
            destination.write_bytes(b"old engine bytes")
            with _ReleaseServer(_routes(asset, payload)) as server:
                installed = install_engine(
                    version="v1.3.0",
                    install_dir=str(install_dir),
                    release_base_url=f"{server.base_url}/releases/download",
                )
            self.assertEqual(installed, str(destination.resolve()))
            self.assertEqual(destination.read_bytes(), payload)
            self.assertEqual([entry.name for entry in install_dir.iterdir()], [destination.name])
            if os.name != "nt":
                self.assertEqual(stat.S_IMODE(destination.stat().st_mode), 0o755)

    def test_latest_version_resolves_through_release_api(self):
        asset = _release_asset()
        payload = b"latest engine bytes"
        routes = _routes(asset, payload, version="1.4.2")
        routes["/repos/Rizzbase/Rizzbase/releases/latest"] = json.dumps(
            {"tag_name": "v1.4.2"}
        ).encode()
        with tempfile.TemporaryDirectory() as directory:
            install_dir = pathlib.Path(directory) / "nested" / "bin"
            with _ReleaseServer(routes) as server:
                installed = install_engine(
                    install_dir=install_dir,
                    release_base_url=f"{server.base_url}/releases/download",
                    release_api_url=f"{server.base_url}/repos/Rizzbase/Rizzbase/releases/latest",
                )
                self.assertIn("/repos/Rizzbase/Rizzbase/releases/latest", server.requests)
            self.assertEqual(pathlib.Path(installed).read_bytes(), payload)

    def test_checksum_mismatch_preserves_existing_binary(self):
        asset = _release_asset()
        manifest = f"{'0' * 64}  {asset}\n".encode()
        with tempfile.TemporaryDirectory() as directory:
            install_dir = pathlib.Path(directory) / "bin"
            install_dir.mkdir()
            destination = install_dir / ("rizzbase.exe" if os.name == "nt" else "rizzbase")
            destination.write_bytes(b"working engine")
            with _ReleaseServer(_routes(asset, b"tampered", manifest)) as server:
                with self.assertRaises(RizzbaseError) as caught:
                    install_engine(
                        version="1.3.0",
                        install_dir=str(install_dir),
                        release_base_url=f"{server.base_url}/releases/download",
                    )
            self.assertEqual(caught.exception.code, ErrorCode.BINARY_UNAVAILABLE)
            self.assertIn("Checksum mismatch", str(caught.exception))
            self.assertEqual(destination.read_bytes(), b"working engine")
            self.assertEqual([entry.name for entry in install_dir.iterdir()], [destination.name])

    def test_duplicate_checksum_entry_preserves_existing_binary(self):
        asset = _release_asset()
        payload = b"engine bytes"
        digest = hashlib.sha256(payload).hexdigest()
        manifest = f"{digest}  {asset}\n{digest} *{asset}\n".encode()
        with tempfile.TemporaryDirectory() as directory:
            install_dir = pathlib.Path(directory) / "bin"
            install_dir.mkdir()
            destination = install_dir / ("rizzbase.exe" if os.name == "nt" else "rizzbase")
            destination.write_bytes(b"working engine")
            with _ReleaseServer(_routes(asset, payload, manifest)) as server:
                with self.assertRaises(RizzbaseError) as caught:
                    install_engine(
                        version="1.3.0",
                        install_dir=str(install_dir),
                        release_base_url=f"{server.base_url}/releases/download",
                    )
            self.assertIn("exactly one checksum entry", str(caught.exception))
            self.assertEqual(destination.read_bytes(), b"working engine")

    def test_rejects_unstable_versions_and_plain_http(self):
        for version in ("1.3", "1.3.0-beta", "01.3.0", "", 130):
            with self.subTest(version=version):
                with self.assertRaises(RizzbaseError) as caught:
                    install_engine(version=version)
                self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
        with self.assertRaises(RizzbaseError) as caught:
            install_engine(
                version="1.3.0",
                release_base_url="http://example.com/releases/download",
            )
        self.assertEqual(caught.exception.code, ErrorCode.INVALID_ARGUMENT)
        self.assertIn("HTTPS", str(caught.exception))

    def test_platform_asset_mapping(self):
        self.assertEqual(_release_asset("Linux", "x86_64"), "rizzbase-linux-amd64")
        self.assertEqual(_release_asset("Linux", "aarch64"), "rizzbase-linux-arm64")
        self.assertEqual(_release_asset("Darwin", "arm64"), "rizzbase-darwin-arm64")
        self.assertEqual(_release_asset("Darwin", "x64"), "rizzbase-darwin-amd64")
        self.assertEqual(_release_asset("Windows", "AMD64"), "rizzbase-windows-amd64.exe")
        self.assertEqual(_release_asset("Windows", "arm64"), "rizzbase-windows-arm64.exe")
        for system, machine in (("FreeBSD", "x86_64"), ("Linux", "i386")):
            with self.subTest(system=system, machine=machine):
                with self.assertRaises(RizzbaseError):
                    _release_asset(system, machine)

    def test_checksum_manifest_requires_exact_asset_name(self):
        digest = "a" * 64
        manifest = f"{digest}  rizzbase-linux-amd64\n".encode()
        self.assertEqual(_expected_checksum(manifest, "rizzbase-linux-amd64"), digest)
        with self.assertRaises(RizzbaseError):
            _expected_checksum(manifest, "rizzbase-linux-arm64")


if __name__ == "__main__":
    unittest.main()
