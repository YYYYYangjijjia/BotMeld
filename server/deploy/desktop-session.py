"""Foreground supervisor for the dedicated Linux desktop pairing console."""
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import time


def tmux(*args):
    # Never copy the terminal or the pairing code into the journal.
    return subprocess.check_output(
        ['tmux', '-L', 'botmeld', '-f', '/dev/null', *args], text=True, timeout=5
    ).strip()


def run():
    os.umask(0o077)
    root = Path(__file__).resolve().parents[1]
    node = shutil.which('node')
    if not node or not hasattr(os, 'pidfd_open'):
        raise RuntimeError('Node and Linux pidfd support required')
    # A detached tmux client exits before Node starts. Watch both the actual
    # Server and the tmux daemon, even when another process keeps the tty open.
    # Some Linux tmux builds move new panes to a transient user scope.
    # Keep the console in this unit. The Node process still needs the user
    # bus so independent jobs can be put into scopes of their own.
    pane_env = []
    for key in ('XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'):
        value = os.environ.pop(key, None)
        if value is not None:
            pane_env.extend(['-e', key + '=' + value])
    identity = '#{pid}:#{pane_pid}'
    pair = tmux('new-session', '-d', '-P', '-F', identity,
                *pane_env, '-s', 'server', '-x', '115', '-y', '22', '-c', str(root),
                node, 'src/main.ts', '--desktop', ';',
                'set-window-option', '-t', 'server:', 'remain-on-exit', 'on')
    daemon, server = map(int, pair.split(':'))
    watcher = select.poll()
    group = Path('/proc/self/cgroup').read_bytes()
    for pid in (daemon, server):
        watcher.register(os.pidfd_open(pid), select.POLLIN)
        if Path(f'/proc/{pid}/cgroup').read_bytes() != group:
            raise RuntimeError('dedicated tmux server required')
    watcher.poll()
    # Allow tmux to reap Node. A signal or lost console is a failure. The
    # unit's KillMode=control-group reaps the retained terminal before restart.
    for _ in range(20):
        result = tmux('display-message', '-p', '-t', 'server:',
                      identity + ':#{pane_dead}:#{pane_dead_status}:#{pane_dead_signal}')
        if result.startswith(pair + ':1:'):
            return result == pair + ':1:0:'
        time.sleep(0.05)
    return False


if __name__ == '__main__':
    try:
        if run():
            sys.exit(0)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        print('BotMeld desktop supervisor:', type(error).__name__, file=sys.stderr)
    sys.exit(1)
