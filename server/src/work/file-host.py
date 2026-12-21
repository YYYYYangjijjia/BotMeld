"""One Linux file request, sent as source over SSH stdin. No remote daemon."""
import base64
import errno
import fcntl
import hashlib
import json
import os
import pwd
import re
import signal
import stat
from contextlib import contextmanager
from pathlib import Path


LIMIT = 128 * 1024
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
PRIVATE = re.compile(
    r"^(?:node_modules|auth|tokens?|credentials?|secrets?|private[-_]keys?|ssh|gnupg|keyrings?|"
    r"keystores?|passwords?|api[-_]keys?|access[-_]tokens?|refresh[-_]tokens?|oauth[-_]tokens?|"
    r"service[-_]accounts?|id_(?:rsa|ed25519|ecdsa|dsa))(?:[.-]|$)|"
    r"\.(?:key|pem|p8|p12|pfx|kdbx?|jks|ppk|keystore|gpg|asc|private|env|sqlite3?|db|bak)$", re.I)


class Blocked(Exception):
    pass


def check(ok, code="remote_unsafe"):
    if not ok:
        raise Blocked(code)


def code(exc):
    if isinstance(exc, Blocked):
        return str(exc)
    if isinstance(exc, OSError):
        return {errno.EACCES: "remote_denied", errno.EPERM: "remote_denied", errno.EROFS: "remote_denied",
                errno.ENOENT: "remote_missing", errno.ELOOP: "remote_unsafe", errno.ENOTDIR: "remote_unsafe",
                errno.EEXIST: "remote_exists"}.get(exc.errno, "remote_io")
    return "remote_invalid"


def valid(name):
    return (isinstance(name, str) and name and not name.startswith(".") and not PRIVATE.search(name)
            and not re.search(r"[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ud800-\udfff]", name)
            and len(name.encode()) <= 255)


def parts(relative):
    check(isinstance(relative, str) and len(relative) <= 4096)
    result = relative.removesuffix("/").split("/")
    check(all(valid(p) for p in result))
    return result


def trusted(s):
    return (s.st_uid == os.getuid() and not s.st_mode & 0o002
            and (not s.st_mode & 0o020 or s.st_gid == os.getgid()))


def digest(*values):
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()


def revision(s):
    return digest(s.st_dev, s.st_ino, s.st_size, s.st_ctime_ns, s.st_mtime_ns, s.st_nlink)


def mount(fd):
    # st_dev alone does not detect a bind mount into another subtree.
    with open(f"/proc/self/fdinfo/{fd}", "rb") as stream:
        for line in stream:
            if line.startswith(b"mnt_id:"):
                return line.split()[1]
    raise Blocked("remote_unverified")


def pinned(fd, path):
    check(trusted(os.fstat(fd)) and os.readlink(f"/proc/self/fd/{fd}") == path, "remote_changed")


@contextmanager
def directory(home, roots, folders, grant):
    fd = os.open(home, DIR)
    try:
        pinned(fd, home)
        for i, name in enumerate(roots + folders, 1):
            child = os.open(name, DIR, dir_fd=fd)
            os.close(fd)
            fd = child
            s = os.fstat(fd)
            check(trusted(s))
            if i == len(roots):
                device = mount(fd)
                machine = Path("/etc/machine-id").read_bytes().strip()
                check(re.fullmatch(b"[a-f0-9]{32}", machine), "remote_unverified")
                identity = digest(machine.decode(), os.getuid(), home, roots, s.st_dev, s.st_ino)
            if i > len(roots):
                check(mount(fd) == device)
            if grant and i == grant[0]:
                check(digest(s.st_dev, s.st_ino) == grant[1], "remote_changed")
        yield fd, device, identity, digest(s.st_dev, s.st_ino)
    finally:
        os.close(fd)


def entry(fd, name):
    return os.stat(name, dir_fd=fd, follow_symlinks=False)


@contextmanager
def regular(fd, name, device):
    before = entry(fd, name)
    check(stat.S_ISREG(before.st_mode) and trusted(before) and before.st_nlink == 1)
    f = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    try:
        s = os.fstat(f)
        check(mount(f) == device)
        check(revision(before) == revision(s), "remote_changed")
        yield f, s
    finally:
        os.close(f)


def busy(f):
    # Same-UID /proc may be restricted on shared hosts. Ask the kernel about
    # this inode only. Do not hold the lease while hashing. The read-only fd
    # closes immediately after the final check or mutation, releasing it.
    try:
        signal.signal(signal.SIGIO, signal.SIG_IGN)
        fcntl.fcntl(f, fcntl.F_SETLEASE, fcntl.F_WRLCK)
        return fcntl.fcntl(f, fcntl.F_GETLEASE) != fcntl.F_WRLCK
    except BlockingIOError:
        return True
    except (OSError, AttributeError):
        return None


def unchanged(fd, parent, name, s):
    pinned(fd, parent)
    check(revision(entry(fd, name)) == revision(s), "remote_changed")


def inactive(value):
    check(value is False, "remote_busy" if value else "remote_unverified")


def inspect(fd, parent, device, files, hashing, delete):
    check(isinstance(files, list) and 1 <= len(files) <= 24 and
          all(isinstance(x, dict) and valid(x.get("name")) for x in files) and
          len({x["name"] for x in files}) == len(files), "remote_invalid")
    if delete:
        check(hashing and all(type(x.get("bytes")) is int and x["bytes"] >= 0 and
                              all(re.fullmatch("[a-f0-9]{64}", str(x.get(k))) for k in ("revision", "sha256"))
                              for x in files), "remote_invalid")
    items = []
    for spec in files:
        name = spec["name"]
        item = {"name": name}
        items.append(item)
        try:
            info = entry(fd, name)
            if stat.S_ISREG(info.st_mode) and trusted(info) and info.st_nlink > 1:
                item["links"] = info.st_nlink
                raise Blocked("remote_unsafe")
            with regular(fd, name, device) as (f, s):
                item.update(bytes=s.st_size, allocated=s.st_blocks * 512, links=s.st_nlink,
                            revision=revision(s))
                if delete:
                    check(item["revision"] == spec["revision"] and item["bytes"] == spec["bytes"], "remote_changed")
                if hashing:
                    sha = hashlib.sha256()
                    remaining = s.st_size
                    while remaining:
                        chunk = os.read(f, min(remaining, 1024 * 1024))
                        check(chunk, "remote_changed")
                        sha.update(chunk)
                        remaining -= len(chunk)
                    item["sha256"] = sha.hexdigest()
                    if delete:
                        check(item["sha256"] == spec["sha256"], "remote_changed")
                item["busy"] = busy(f)
                unchanged(fd, parent, name, s)
                if delete:
                    inactive(item["busy"])
                    check(fcntl.fcntl(f, fcntl.F_GETLEASE) == fcntl.F_WRLCK, "remote_busy")
                    os.unlink(name, dir_fd=fd)
                    item["deleted"] = True
        except (Blocked, OSError) as exc:
            item["error"] = code(exc)
    return items


def listing(fd, device):
    items = []
    with os.scandir(fd) as rows:
        for i, row in enumerate(rows):
            if len(items) == 128 or i >= 2048:
                return dict(items=items, truncated=True)
            name = row.name
            if not valid(name):
                continue
            try:
                s = entry(fd, name)
                folder = stat.S_ISDIR(s.st_mode)
                if not trusted(s) or not (folder or (stat.S_ISREG(s.st_mode) and s.st_nlink == 1)):
                    continue
                child = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=fd)
                try:
                    if mount(child) == device and revision(os.fstat(child)) == revision(s):
                        items.append(dict(name=name, folder=folder, bytes=s.st_size, revision=revision(s)))
                finally:
                    os.close(child)
            except (FileNotFoundError, PermissionError):
                continue
    return dict(items=items)


def write(fd, parent, name, device, request):
    body = request.get("content")
    check(isinstance(body, str) and "\0" not in body, "remote_not_text")
    data = body.encode()
    check(len(data) <= LIMIT, "remote_too_large")
    tmp = ".botmeld-" + os.urandom(16).hex()
    f = os.open(tmp, os.O_CREAT | os.O_WRONLY | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
    try:
        with os.fdopen(f, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(f)
        if request["action"] == "create":
            pinned(fd, parent)
            os.link(tmp, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        else:
            with regular(fd, name, device) as (original, s):
                check(request.get("revision") == revision(s), "remote_changed")
                read(original, s)
                inactive(busy(original))
                unchanged(fd, parent, name, s)
                os.replace(tmp, name, src_dir_fd=fd, dst_dir_fd=fd)
    finally:
        try:
            os.unlink(tmp, dir_fd=fd)
        except FileNotFoundError:
            pass
    return revision(entry(fd, name))


def read(f, s):
    check(s.st_size <= LIMIT, "remote_too_large")
    try:
        with os.fdopen(f, "rb", closefd=False) as stream:
            data = stream.read(LIMIT + 1)
        check(len(data) == s.st_size, "remote_changed")
        check(b"\0" not in data, "remote_not_text")
        return data.decode()
    except UnicodeDecodeError:
        raise Blocked("remote_not_text")


def free(fd):
    info = os.fstatvfs(fd)
    return info.f_bavail * info.f_frsize


def execute(request):
    action = request.get("action")
    check(action in ("probe", "list", "read", "create", "replace", "inspect", "delete"), "remote_invalid")
    check("home" not in request, "remote_invalid")
    home = str(Path.home())
    check(home.startswith("/") and home != "/")
    roots = parts(request.get("root"))
    root = os.path.join(home, *roots)
    path = request.get("path", root)
    check(isinstance(path, str))
    if path.startswith("/"):
        check(path == root or path.startswith(root + "/"),
              "remote_path_not_linked" if action == "probe" else "remote_unsafe")
        path = path[len(root) + 1:]
    folders = parts(path) if path else []
    absolute = os.path.join(root, *folders)
    if action in ("read", "create", "replace"):
        check(folders)
        name = folders.pop()
    parent = os.path.join(root, *folders)
    grant = None
    if "folder" in request or "folderIdentity" in request:
        folder = request.get("folder")
        check(isinstance(folder, str) and folder.startswith("/") and
              (folder == root or folder.startswith(root + "/")) and
              (parent == folder or parent.startswith(folder + "/")))
        grant = (folder.count("/") - home.count("/"), request.get("folderIdentity"))
    with directory(home, roots, folders, grant) as (fd, device, identity, folder_id):
        pinned(fd, parent)
        mutation = action in ("create", "replace", "delete")
        if mutation or "identity" in request:
            check(identity == request.get("identity"), "remote_changed")
        if mutation:
            # Serialize helper mutations in this directory without a persistent lock file.
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Blocked("remote_busy")
        result = dict(hostIdentity=identity, folderIdentity=folder_id, user=pwd.getpwuid(os.getuid()).pw_name, root=root,
                      path=absolute, writable=os.access(".", os.W_OK | os.X_OK, dir_fd=fd), freeBytes=free(fd))
        if action == "list":
            result.update(listing(fd, device))
        if action == "read":
            with regular(fd, name, device) as (f, s):
                result.update(text=read(f, s), revision=revision(s))
                unchanged(fd, parent, name, s)
        if action in ("inspect", "delete"):
            result["items"] = inspect(fd, parent, device, request.get("files"), request.get("hash") is not False,
                                      action == "delete")
        if action in ("create", "replace"):
            result["revision"] = write(fd, parent, name, device, request)
        if mutation:
            result["freeAfter"] = free(fd)
        return result


def handle(request):
    try:
        check(isinstance(request, dict), "remote_invalid")
        result = execute(request)
    except (Blocked, OSError, ValueError, KeyError) as exc:
        result = {"error": code(exc)}
    print(json.dumps(result))
