"""Per-job Linux supervisor. Sent over stdin, with no resident host agent."""
import base64
import hashlib
import json
import os
import re
import selectors
import signal
import subprocess
import sys
import time
from pathlib import Path


def timestamp():
    return int(time.time() * 1000)


def ticks(pid):
    stat = Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1].split()
    return stat[19] if stat[0] not in ("Z", "X") else None


def check_dir(path):
    st = path.lstat()
    if not path.is_dir() or path.is_symlink() or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise ValueError("private directory required")


def save(path, value):
    tmp = path.with_suffix(".tmp")
    with tmp.open("x") as f:
        json.dump(value, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def project_command(request):
    if "rootDir" not in request:
        if "scriptHash" in request:
            cwd = Path(request["cwd"])
            script = cwd / request["argv"][1]
            if not script.is_relative_to(cwd) or script.resolve(strict=True) != script:
                raise ValueError("invalid script path")
            st = script.stat()
            if not script.is_file() or st.st_nlink != 1 or st.st_size > 2 * 1024 * 1024:
                raise ValueError("invalid script")
            if hashlib.sha256(script.read_bytes()).hexdigest() != request["scriptHash"]:
                raise ValueError("changed script")
        return request["cwd"], request["argv"]

    def within(base, name, directory=False):
        path = base / name
        if not path.is_relative_to(base) or path.resolve(strict=True) != path:
            raise ValueError("invalid project path")
        st = path.stat()
        if st.st_uid != os.getuid() or st.st_mode & 0o002 or (st.st_mode & 0o020 and st.st_gid != os.getgid()):
            raise ValueError("untrusted project path")
        if not (path.is_dir() if directory else path.is_file() and st.st_nlink == 1):
            raise ValueError("invalid project entry")
        return path

    root = within(Path(request.get("root") or Path.home()), request["rootDir"], True)
    cwd = within(root, request["cwd"], True)
    script = within(root, request["script"])
    if script.suffix == ".sh":
        executable = "/bin/bash"
    elif script.suffix == ".py":
        executable = within(root, request["python"]) if request.get("python") else "/usr/bin/python3"
    else:
        raise ValueError("unsupported program")
    return cwd, [str(executable), str(script), *request["args"]]


def supervise(folder, request, boot):
    state = folder / "state.json"
    start = timestamp()
    info = {"status": "running", "started": start, "bootId": boot}
    env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "LC_ALL", "USER", "TZ") if k in os.environ}
    env["BOTMELD_PROGRESS_FILE"] = str(folder / "progress.json")
    env["BOTMELD_JOB_ID"] = folder.name
    try:
        cwd, argv = project_command(request)
        child = subprocess.Popen(argv, cwd=cwd, env=env,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                 stderr=subprocess.STDOUT, start_new_session=True)
    except (OSError, ValueError):
        save(state, {**info, "status": "failed", "finished": timestamp(), "exitCode": 127})
        return
    # The supervisor alone signals its own unreaped process group. Server-side
    # probes never send signals to numeric PIDs or to another experiment.
    info.update(pid=child.pid, startTicks=ticks(child.pid))
    save(state, info)
    sel = selectors.DefaultSelector()
    sel.register(child.stdout, selectors.EVENT_READ)
    stopping = None
    with (folder / "output.log").open("xb") as log:
        while True:
            if not stopping and (folder / "cancel").exists() and child.poll() is None:
                stopping = time.monotonic()
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            if stopping and time.monotonic() - stopping > 12 and child.poll() is None:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            ready = sel.select(0.5) if sel.get_map() else []
            if ready:
                data = os.read(child.stdout.fileno(), 65536)
                if not data:
                    sel.unregister(child.stdout)
                elif log.tell() < 1024 * 1024:
                    log.write(data[:1024*1024-log.tell()])
                    log.flush()
            elif not sel.get_map():
                time.sleep(.2)
            code = child.poll()
            if code is not None and not ready:
                break
    status = "cancelled" if stopping else "succeeded" if code == 0 else "failed"
    save(state, {**info, "status": status, "finished": timestamp(), "exitCode": code})


def probe(folder, cmd, boot, expected):
    check_dir(folder)
    file = folder / "state.json"
    if file.is_symlink() or not file.is_file() or file.stat().st_size > 4096:
        return {"status": "unknown"}
    info = json.loads(file.read_bytes()[:4096])
    if info["status"] == "running":
        if info["bootId"] != boot or ticks(info["pid"]) != info["startTicks"]:
            return {"status": "unknown"}
        if cmd == "cancel":
            if not expected or any(expected.get(k) != info[k] for k in ("bootId", "pid", "startTicks")):
                return {"status": "unknown"}
            try:
                (folder / "cancel").open("xb").close()
            except FileExistsError:
                pass
    try:
        p = folder / "progress.json"
        if p.is_file() and not p.is_symlink() and p.stat().st_size < 1024:
            info["progress"] = json.loads(p.read_bytes()[:1024])
    except (OSError, ValueError):
        pass
    return info


def handle(request):
    os.umask(0o077)
    base = Path(request.get("root") or Path.home() / ".local/state/botmeld-jobs")
    key, cmd = request["id"], request["action"]
    if not re.fullmatch("job_[a-f0-9]{32}", key):
        raise ValueError("invalid job")
    base.mkdir(parents=True, exist_ok=True)
    check_dir(base)
    folder = base / key
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    if cmd == "start":
        try:
            folder.mkdir()
        except FileExistsError:
            pass  # The durable reservation is consumed, even after a crash.
        else:
            if not os.fork():
                os.setsid()
                for fd in range(3):
                    os.dup2(os.open(os.devnull, os.O_RDWR), fd)
                os.closerange(3, 65536)
                if os.fork():
                    os._exit(0)
                supervise(folder, request, boot)
                os._exit(0)
            for _ in range(100):
                if (folder / "state.json").exists():
                    break
                time.sleep(.02)
    try:
        print(json.dumps(probe(folder, cmd, boot, request.get("expected"))))
    except (OSError, ValueError, KeyError):
        print(json.dumps({"status": "unknown"}))
