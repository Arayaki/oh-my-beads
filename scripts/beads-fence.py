#!/usr/bin/env python3
"""oh-my-beads fence: run a command with writes denied under some paths (`.beads`, the OMB system root, the plugin, `~/.claude`, `.mcp.json`,
`.claude/settings*.json`; a path can be a directory or a file).

usage:  beads-fence.py --probe [--deny DIR]...
        beads-fence.py [--backend bwrap|landlock] [--deny DIR]... -- CMD [ARG]...

--probe prints the backend that would be used (`bwrap`, `landlock` or `none`) and exits 0, or exits 3 for `none`.
A run exits 126 with a message when no backend can start (it never runs CMD unfenced).

Backends, in order:
  bwrap     `bwrap --dev-bind / / --ro-bind DIR DIR ...`. Needs user namespaces. No side effects on the rest of the tree.
  landlock  Linux 5.13+, Python 3 + ctypes, no helper binary. Landlock only allows: a right granted on a directory covers
            everything beneath it and a deny cannot be carved out of a grant. So the fence grants write on every entry that
            is NOT on the path from `/` to a DENY dir, and grants nothing on the directories on that path.
            shortcut (known limit): a fenced process cannot create, remove or rename an entry directly inside a directory on
            that path: the project root (`<cwd>`), its parents, and for the state root also `~/.oh-my-beads` and `$HOME`.
            `echo x > newfile` in the project root fails; writes to existing entries and anything below them work, and
            the Write/Edit tools are not affected. Least-bad grant: granting the project root itself would also grant `.beads`.
            Upgrade: use bwrap where user namespaces work.
Neither backend sees processes the fenced command does not start itself (at, cron, systemd-run, ssh, docker, a running tmux).
The fence sets no_new_privs (Landlock), so sudo and setuid helpers do not work inside it.
"""
import ctypes
import os
import shutil
import subprocess
import sys

# Landlock filesystem access rights (include/uapi/linux/landlock.h)
EXECUTE, WRITE_FILE, READ_FILE, READ_DIR = 1 << 0, 1 << 1, 1 << 2, 1 << 3
REMOVE_DIR, REMOVE_FILE = 1 << 4, 1 << 5
MAKE_CHAR, MAKE_DIR, MAKE_REG, MAKE_SOCK, MAKE_FIFO, MAKE_BLOCK, MAKE_SYM = (1 << 6, 1 << 7, 1 << 8, 1 << 9, 1 << 10, 1 << 11, 1 << 12)
REFER, TRUNCATE = 1 << 13, 1 << 14  # ABI 2, ABI 3
WRITE = (WRITE_FILE | REMOVE_DIR | REMOVE_FILE | MAKE_CHAR | MAKE_DIR | MAKE_REG | MAKE_SOCK | MAKE_FIFO | MAKE_BLOCK | MAKE_SYM)
FILE_RIGHTS = WRITE_FILE | TRUNCATE

SYS_CREATE, SYS_ADD, SYS_RESTRICT = 444, 445, 446  # x86-64 and arm64 share these numbers
PR_SET_NO_NEW_PRIVS = 38


def usage(msg):
    sys.stderr.write("beads-fence: %s\n" % msg)
    sys.exit(2)


def landlock_abi():
    """Landlock ABI version of this kernel, 0 when unavailable."""
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        v = libc.syscall(SYS_CREATE, None, 0, 1)  # LANDLOCK_CREATE_RULESET_VERSION
        return v if v > 0 else 0
    except OSError:
        return 0


def bwrap_argv(denies):
    argv = ["bwrap", "--dev-bind", "/", "/"]
    for d in denies:
        if os.path.exists(d):  # a dir or a file; a missing path cannot be bind-mounted: nothing to protect until it exists
            argv += ["--ro-bind", d, d]
    return argv + ["--die-with-parent"]


def bwrap_works(denies):
    if not shutil.which("bwrap"):
        return False
    try:
        r = subprocess.run(bwrap_argv(denies) + ["--", "true"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=10)
        return r.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def pick_backend(denies, wanted=None):
    if wanted in (None, "bwrap") and bwrap_works(denies):
        return "bwrap"
    if wanted in (None, "landlock") and landlock_abi() >= 1:
        return "landlock"
    return "none"


class RS(ctypes.Structure):
    _fields_ = [("handled", ctypes.c_uint64)]


class PB(ctypes.Structure):
    _pack_ = 1
    _fields_ = [("allowed", ctypes.c_uint64), ("fd", ctypes.c_int32)]


def landlock_exec(denies, cmd):
    abi = landlock_abi()
    libc = ctypes.CDLL(None, use_errno=True)
    handled = WRITE
    if abi >= 2:
        handled |= REFER  # not handled = every cross-directory rename/link is refused
    if abi >= 3:
        handled |= TRUNCATE  # truncate(2) of a path is not covered by WRITE_FILE
    rs = RS(handled)
    fd = libc.syscall(SYS_CREATE, ctypes.byref(rs), ctypes.sizeof(rs), 0)
    if fd < 0:
        sys.stderr.write("beads-fence: landlock_create_ruleset failed (errno %d)\n" % ctypes.get_errno())
        sys.exit(126)
    grant = handled  # every handled right, on every entry that is off the deny path

    def allow(path):
        try:
            p = os.open(path, os.O_PATH | os.O_CLOEXEC)
        except OSError:
            return
        try:
            rights = grant if os.path.isdir(path) else (grant & FILE_RIGHTS)
            if rights:
                libc.syscall(SYS_ADD, fd, 1, ctypes.byref(PB(rights, p)), 0)  # a failure leaves that entry read-only: fails closed
        finally:
            os.close(p)

    real = [os.path.realpath(d) for d in denies]

    def walk(d):
        try:
            names = sorted(os.listdir(d))
        except OSError:
            return
        for e in names:
            c = os.path.join(d, e)
            rc = os.path.realpath(c)  # a symlink is judged by where it points: granting its target would grant the deny dir
            if rc in real or any(rc.startswith(x + "/") for x in real):
                continue
            if any(x.startswith(rc + "/") for x in real):
                if rc == c:
                    walk(c)  # on the path to a deny dir: no grant here, recurse
                continue  # a symlink onto that path: its real parent chain is walked on its own
            allow(c)

    walk("/")
    libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)
    if libc.syscall(SYS_RESTRICT, fd, 0) != 0:
        sys.stderr.write("beads-fence: landlock_restrict_self failed (errno %d)\n" % ctypes.get_errno())
        sys.exit(126)
    os.close(fd)
    os.execvp(cmd[0], cmd)


def main(argv):
    denies, backend, probe, cmd = [], None, False, []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--":
            cmd = argv[i + 1:]
            break
        if a == "--probe":
            probe = True
        elif a == "--deny" and i + 1 < len(argv):
            i += 1
            denies.append(argv[i])
        elif a == "--backend" and i + 1 < len(argv):
            i += 1
            backend = argv[i]
            if backend not in ("bwrap", "landlock"):
                usage("unknown backend %r" % backend)
        else:
            usage("bad argument %r" % a)
        i += 1
    if probe:
        b = pick_backend(denies, backend)
        print(b)
        return 0 if b != "none" else 3
    if not cmd:
        usage("no command (use -- CMD)")
    denies = [os.path.abspath(d) for d in denies]
    b = pick_backend(denies, backend)
    if b == "none":
        sys.stderr.write("beads-fence: no fence can start here (no working bwrap, no Landlock); refusing to run unfenced\n")
        return 126
    try:
        if b == "bwrap":
            os.execvp("bwrap", bwrap_argv(denies) + ["--"] + cmd)
        landlock_exec(denies, cmd)
    except OSError as e:
        sys.stderr.write("beads-fence: cannot run %s: %s\n" % (cmd[0], e))
        return 127
    return 126


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
