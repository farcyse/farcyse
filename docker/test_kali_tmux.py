import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import kali_tmux


@unittest.skipUnless(shutil.which("tmux"), "requires tmux")
class ShellTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {"TMUX_TMPDIR": tmp, "TMUX": ""}))
        subprocess.run(["tmux", "-f", "/dev/null", "new-session", "-d", "-s", "farcyse"], check=True)
        self.addCleanup(subprocess.run, ["tmux", "kill-server"], check=False)

    def test_runs_arbitrary_shell_syntax_in_the_session(self):
        data, status = kali_tmux.run("printf '%s\\n' b a | sort | tr '\\n' ' '", 5)
        self.assertEqual((data, status), (b"a b ", "Exit code 0"))
        data, status = kali_tmux.run('printf "%s-%s" "$((1 + 1))" ok; exit 7', 5)
        self.assertEqual((data, status), (b"2-ok", "Exit code 7"))

    def test_reads_paths_outside_the_artifact_mount(self):
        with tempfile.TemporaryDirectory() as directory:
            note = Path(directory, "note.txt")
            note.write_text("CTF{outside}")
            self.assertEqual(
                kali_tmux.run(f"cat {shlex.quote(str(note))}", 5),
                (b"CTF{outside}", "Exit code 0"),
            )

    def test_marker_timeout_and_isolated_panes(self):
        slow = f"{shlex.quote(sys.executable)} -c 'import time; print(\"partial\", flush=True); time.sleep(10)'"
        with ThreadPoolExecutor() as pool:
            interrupted = pool.submit(kali_tmux.run, slow, 1)
            data, status = kali_tmux.run("printf done", 5)
            self.assertEqual((data, status), (b"done", "Exit code 0"))
            self.assertEqual(interrupted.result(timeout=5), (b"partial\n", "Timed out; partial output"))
        self.assertEqual(kali_tmux.tmux("list-panes", "-s", "-t", "farcyse").stdout.count("\n"), 1)
