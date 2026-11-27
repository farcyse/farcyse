import contextlib
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import farcyse_sync_ctfd as gate


class GatekeeperTests(unittest.TestCase):
    def setUp(self):
        self.project = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.files = ["/files/README.md?token=signed", "/files/a%2Fb.bin", "/files/CON.txt"]
        self.seen = []
        parent = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                parent.seen.append((self.path, self.headers.get("Cookie")))
                if self.path == "/ctf/api/v1/challenges":
                    body = {"success": True, "data": [{"id": 7}]}
                elif self.path == "/ctf/api/v1/challenges/7":
                    body = {"success": True, "data": {"name": "Demo / 漢字", "description": "Look at the sample.", "files": parent.files}}
                elif self.path == "/files/redirect":
                    self.send_response(302)
                    self.send_header("Location", "http://example.invalid/private")
                    self.end_headers()
                    return
                elif self.path == "/files/missing":
                    self.send_error(404)
                    return
                else:
                    body = b"\x00sample"
                data = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}/ctf"

    def test_cli_environment_stages_a_flat_bundle_and_preserves_existing_files(self):
        result = subprocess.run(
            [sys.executable, gate.__file__], cwd=self.project, capture_output=True, text=True,
            env={**os.environ, "CTFD_URL": self.url, "CTFD_COOKIE": "session=demo"},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("/sync demo-7", result.stdout)
        folder = self.project / ".farcyse/inbox/demo-7"
        self.assertEqual(sorted(p.name for p in folder.iterdir()), ["2-README.md", "README.md", "_CON.txt", "a_b.bin"])
        self.assertIn("Look at the sample.", (folder / "README.md").read_text(encoding="utf-8"))
        self.assertEqual((folder / "a_b.bin").read_bytes(), b"\x00sample")
        self.assertTrue(all(cookie == "session=demo" for _, cookie in self.seen))
        (folder / "a_b.bin").write_bytes(b"reviewed")
        with contextlib.redirect_stdout(None):
            gate.sync(self.url, "demo", self.project)
        self.assertEqual((folder / "a_b.bin").read_bytes(), b"reviewed")

    def test_failed_download_or_cross_origin_redirect_never_publishes_partial_bundle(self):
        self.files = ["/files/example", "/files/missing"]
        with self.assertRaisesRegex(ValueError, "HTTP 404"):
            gate.sync(self.url, "demo", self.project)
        self.files = ["/files/redirect"]
        with self.assertRaisesRegex(ValueError, "different origin"):
            gate.sync(self.url, "demo", self.project)
        self.assertEqual(list((self.project / ".farcyse/inbox").iterdir()), [])
        self.assertEqual([p.name for p in (self.project / ".farcyse").iterdir()], ["inbox"])
