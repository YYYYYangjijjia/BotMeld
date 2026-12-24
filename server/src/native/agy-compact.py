"""Drive only the local interactive /compact command. Never relay terminal text."""
import fcntl
import os
import pty
import re
import select
import signal
import sqlite3
import stat
import struct
import sys
import termios
import time
from pathlib import Path

CSI = re.compile(rb'\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]')
REPLIES = {b'\033[6n': b'\033[1;1R', b'\033]11;?': b'\033]11;rgb:0000/0000/0000\033\\', b'\033[c': b'\033[?1;2c'}


def read_screen(fd, deadline, accepted):
    buf = b''
    while time.monotonic() < deadline:
        ready, _, _ = select.select([fd, 0], [], [], .25)
        if 0 in ready:
            raise InterruptedError
        if not ready:
            if buf and accepted(text):
                return text
            continue
        block = os.read(fd, 32768)
        if not block:
            raise EOFError
        for query, reply in REPLIES.items():
            if query in buf[-5:] + block and query not in buf[-5:]:
                os.write(fd, reply)
        buf = (buf + block)[-65536:]
        screen = CSI.sub(b' ', buf).decode(errors='replace').replace('─', ' ')
        text = ' '.join(screen.split())
    raise TimeoutError


def checkpoint(path, sid, after=None):
    # agy 1.6 stores the persistent session ID in cascade_id. Return only
    # metadata and a match flag, never messages, reasoning, or summaries.
    if path.resolve(strict=True) != path:
        raise ValueError
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
        raise ValueError
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=1)
    try:
        if db.execute('SELECT DISTINCT cascade_id FROM trajectory_meta').fetchall() != [(sid,)]:
            raise ValueError
        end = db.execute('SELECT max(idx) FROM steps').fetchone()[0]
        if end is None:
            raise ValueError
        if after is not None:
            if (info.st_dev, info.st_ino) != after[:2]:
                raise ValueError
            # The interactive CLI may persist the slash command itself as
            # user input (14). Reject any other input or normal reply (15).
            rows = db.execute(
                'SELECT step_type, status, CASE WHEN step_type=14 THEN instr(step_payload,?) END '
                'FROM steps WHERE idx>? ORDER BY idx', (b'\x12\x08/compact', after[2])
            ).fetchall()
            inputs = [match for kind, _, match in rows if kind == 14]
            if len(inputs) > 1 or not all(inputs) or any(kind == 15 for kind, _, _ in rows):
                raise ValueError
            return any(kind == 23 and status == 3 for kind, status, _ in rows)
        return info.st_dev, info.st_ino, end
    finally:
        db.close()


def dialog(fd, sid, path, before):
    deadline = time.monotonic() + 35
    trust = 'Do you trust the contents of this project?'
    def prompt(s):
        return '> ? for shortcuts' in s
    first = read_screen(fd, deadline, lambda s: trust in s or prompt(s))
    if trust in first and not prompt(first):
        # This is an isolated Server-created text-only workspace, never a
        # user's project. Do not answer a trust request for any other path.
        if 'Accessing workspace: ' + os.getcwd() + ' ' + trust not in first:
            raise ValueError
        os.write(fd, b'\r')
        read_screen(fd, deadline, prompt)
    # The input opens before the built-in commands finish loading. Refresh
    # the partial match after startup without ever submitting an unknown verb.
    os.write(fd, b'/compac')
    while True:
        try:
            read_screen(fd, min(deadline, time.monotonic() + 3),
                        lambda s: '> /compac > /compact Compact the conversation now' in s)
            break
        except TimeoutError:
            if time.monotonic() >= deadline:
                raise
            os.write(fd, b'\x15')
            time.sleep(.15)
            os.write(fd, b'/compac')
    os.write(fd, b't')
    read_screen(fd, deadline, lambda s: s.endswith('/compact') or '> /compact ' in s)
    if checkpoint(path, sid) != before:
        raise ValueError
    print('ready', flush=True)
    if not select.select([0], [], [], 10)[0] or sys.stdin.readline() != 'submit\n':
        return
    os.write(fd, b'\r')
    end = time.monotonic() + 590
    read_screen(fd, end, lambda s: 'Conversation compacted' in s and 'steps summarized' in s)
    for _ in range(30):
        if checkpoint(path, sid, before):
            print('confirmed', flush=True)
            return
        time.sleep(.1)


def run(binary, sid):
    if not re.fullmatch(r'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}', sid):
        raise ValueError
    path = Path.home() / '.gemini/antigravity-cli/conversations' / (sid + '.db')
    before = checkpoint(path, sid)
    pid, fd = pty.fork()
    if not pid:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 42, 128, 0, 0))
        os.execvp(binary, [binary, '--conversation', sid, '--agent', 'botmeld-chat',
                           '--sandbox', '--no-server'])
    try:
        dialog(fd, sid, path, before)
    finally:
        os.close(fd)
        for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGKILL):
            if os.waitpid(pid, os.WNOHANG)[0]:
                break
            os.kill(pid, sig)
            time.sleep(.12)
        else:
            os.waitpid(pid, 0)


if __name__ == '__main__':
    try:
        run(*sys.argv[1:])
    except TimeoutError:
        print('timeout', flush=True)
    except (ValueError, OSError, EOFError, sqlite3.Error):
        print('unverified', flush=True)
