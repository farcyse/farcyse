"""Run one shell command in its own window of the persistent farcyse session."""

import subprocess
import sys
import tempfile
import time
from pathlib import Path


def tmux(*args, check=True):
    return subprocess.run(["tmux", *args], check=check, capture_output=True, text=True, timeout=5)


def run(command, seconds):
    with tempfile.TemporaryDirectory(prefix="farcyse-") as tmp:
        output = Path(tmp, "output")
        done = Path(tmp, "done")
        # tmux execs the fixed shell wrapper directly. The operator command crosses as one argument,
        # so tmux never parses it as extra argv and bash runs the requested pipeline or redirection.
        wrapper = (
            'out=$1; donefile=$2; shift 2; '
            '(ulimit -f 8192; exec /bin/bash -c "$1") >"$out" 2>&1; '
            'echo "$?" >"$donefile"'
        )
        pane = tmux("new-window", "-dP", "-F", "#{pane_id}", "-t", "farcyse:",
                    "/bin/bash", "-c", wrapper, "shell", str(output), str(done), command).stdout.strip()
        try:
            deadline = time.monotonic() + seconds
            while not done.exists() or not done.stat().st_size:
                if time.monotonic() >= deadline:
                    tmux("send-keys", "-t", pane, "C-c", check=False)
                    break
                time.sleep(0.05)
            else:
                code = done.read_text().strip()
                status = "Output exceeded the 8 MiB capture limit" if code == "153" else "Exit code " + code
                return output.read_bytes(), status
            return output.read_bytes() if output.exists() else b"", "Timed out; partial output"
        finally:
            tmux("kill-pane", "-t", pane, check=False)


if __name__ == "__main__":
    try:
        seconds = int(sys.argv[2])
        if not 1 <= seconds <= 300:
            raise ValueError("Timeout must be between 1 and 300 seconds")
        data, status = run(sys.argv[1], seconds)
        sys.stdout.buffer.write(data + b"\n[" + status.encode() + b"]\n")
    except (IndexError, ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
