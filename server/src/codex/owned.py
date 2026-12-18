"""Linux-only cleanup for previously captured children of one private Codex host."""
import json
import os
import signal
import sys
from pathlib import Path


def stop(pid, expected_start):
    # Check identity *after* opening the pidfd. A recycled PID cannot redirect a signal.
    try:
        fd = os.pidfd_open(pid)
    except ProcessLookupError:
        return
    try:
        proc = Path("/proc") / str(pid)
        fields = (proc / "stat").read_text().rsplit(") ", 1)[1].split()
        if proc.stat().st_uid == os.getuid() and fields[19] == expected_start and fields[0] != "Z":
            signal.pidfd_send_signal(fd, signal.SIGTERM)
    except (FileNotFoundError, ProcessLookupError):
        pass
    finally:
        os.close(fd)


if __name__ == "__main__":
    for child_pid, start in json.load(sys.stdin):
        stop(child_pid, start)
