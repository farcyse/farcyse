import contextlib
import hashlib
import io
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


class FakeResponse:
    def __init__(self, body, content_length):
        self.body = body
        self.headers = {"Content-Length": content_length}

    def read(self, size=-1):
        if not self.body:
            return b""
        if size == -1 or size >= len(self.body):
            data, self.body = self.body, b""
            return data
        data, self.body = self.body[:size], self.body[size:]
        return data

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class GatekeeperTests(unittest.TestCase):
    def setUp(self):
        self.project = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.files = ["/files/README.md?token=signed", "/files/a%2Fb.bin", "/files/CON.txt"]
        self.extra = {}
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
                    body = {
                        "success": True,
                        "data": {
                            "name": "Demo / 漢字",
                            "description": "Look at the sample.",
                            "files": parent.files,
                            **parent.extra,
                        },
                    }
                elif self.path == "/files/redirect":
                    self.send_response(302)
                    self.send_header("Location", "http://example.invalid/private")
                    self.end_headers()
                    return
                elif self.path == "/files/missing":
                    self.send_error(404)
                    return
                elif self.path == "/files/quota":
                    self.send_error(403)
                    return
                elif self.path == "/files/down":
                    self.send_error(500)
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

    def test_deleted_attachment_is_classified_and_recorded_without_retry(self):
        self.files = ["/files/example", "/files/missing"]
        gate.sync(self.url, "demo", self.project)
        folder = self.project / ".farcyse/inbox/demo-7"
        self.assertEqual(sorted(p.name for p in folder.iterdir()), ["README.md", "blockers.json", "example"])
        blockers = json.loads((folder / "blockers.json").read_text(encoding="utf-8"))
        self.assertEqual([b["label"] for b in blockers["blockers"]], ["deleted"])
        self.assertEqual(blockers["blockers"][0]["attempts"], 1)
        self.assertEqual([path for path, _ in self.seen].count("/files/missing"), 1)
        self.assertTrue((self.project / ".farcyse/sync-manifest.json").exists())

    def test_quota_attachment_is_classified_without_retry(self):
        self.files = ["/files/quota"]
        gate.sync(self.url, "demo", self.project)
        folder = self.project / ".farcyse/inbox/demo-7"
        blockers = json.loads((folder / "blockers.json").read_text(encoding="utf-8"))
        self.assertEqual([b["label"] for b in blockers["blockers"]], ["per_file_quota"])
        self.assertEqual([path for path, _ in self.seen].count("/files/quota"), 1)

    def test_target_down_retries_then_records_a_blocker(self):
        self.files = ["/files/down"]
        gate.sync(self.url, "demo", self.project)
        folder = self.project / ".farcyse/inbox/demo-7"
        blockers = json.loads((folder / "blockers.json").read_text(encoding="utf-8"))
        self.assertEqual([b["label"] for b in blockers["blockers"]], ["target_down"])
        self.assertEqual(blockers["blockers"][0]["attempts"], 2)
        self.assertEqual([path for path, _ in self.seen].count("/files/down"), 2)

    def test_cross_origin_redirect_is_a_hard_error_and_does_not_publish(self):
        self.files = ["/files/redirect"]
        with self.assertRaisesRegex(ValueError, "different origin"):
            gate.sync(self.url, "demo", self.project)
        self.assertEqual(list((self.project / ".farcyse/inbox").iterdir()), [])
        self.assertEqual([p.name for p in (self.project / ".farcyse").iterdir()], ["inbox"])

    def test_drift_detection_reports_solved_and_attempt_changes(self):
        self.extra = {"max_attempts": 0, "solved_by_me": False}
        gate.sync(self.url, "demo", self.project)
        self.extra = {"max_attempts": 5, "solved_by_me": True}
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            gate.sync(self.url, "demo", self.project)
        self.assertIn("Drift: max_attempts changed for demo-7", output.getvalue())
        self.assertIn("Drift: solved_by_me changed for demo-7", output.getvalue())

    def test_classify_http_error_labels_each_structural_failure(self):
        self.assertEqual(gate.classify_http_error(403, b""), ("per_file_quota", "HTTP 403"))
        self.assertEqual(gate.classify_http_error(404, b""), ("deleted", "HTTP 404"))
        self.assertEqual(gate.classify_http_error(410, b""), ("deleted", "HTTP 410"))
        self.assertEqual(gate.classify_http_error(503, b"usage_exceeded"), ("html_error", "HTTP 503 usage_exceeded"))
        self.assertEqual(gate.classify_http_error(503, b""), ("target_down", "HTTP 503"))
        self.assertEqual(gate.classify_http_error(500, b""), ("target_down", "HTTP 500"))
        self.assertEqual(gate.classify_http_error(401, b""), (None, None))

    def test_write_verified_rejects_size_mismatch_as_derivative(self):
        with tempfile.TemporaryDirectory() as tmp:
            destination = Path(tmp) / "out.bin"
            with self.assertRaises(gate.AttachmentFailure) as ctx:
                gate.write_verified(FakeResponse(b"short", "100"), destination)
            self.assertEqual(ctx.exception.label, "derivative")
            self.assertFalse(destination.exists())

    def test_write_verified_writes_and_hashes_on_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            destination = Path(tmp) / "out.bin"
            digest = gate.write_verified(FakeResponse(b"\x00sample", "7"), destination)
            self.assertEqual(destination.read_bytes(), b"\x00sample")
            self.assertEqual(digest, hashlib.sha256(b"\x00sample").hexdigest())


if __name__ == "__main__":
    unittest.main()
