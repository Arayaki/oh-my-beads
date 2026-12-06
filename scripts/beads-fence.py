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
    seen = set()
    for d in denies:
        # AUD-13: protect both the original path and its realpath so a symlinked target cannot leave the real path writable.
        candidates = [d]
        real = os.path.realpath(d)
        if real != d:
            candidates.append(real)
        for p in candidates:
            if p not in seen and os.path.exists(p):  # a dir or a file; a missing path cannot be bind-mounted: nothing to protect until it exists
                seen.add(p)
                argv += ["--ro-bind", p, p]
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
    _layout_ = "ms"
    _pack_ = 1
    _fields_ = [("allowed", ctypes.c_uint64), ("fd", ctypes.c_int32)]


class SockFilter(ctypes.Structure):
    _fields_ = [("code", ctypes.c_uint16), ("jt", ctypes.c_uint8), ("jf", ctypes.c_uint8), ("k", ctypes.c_uint32)]


class SockFprog(ctypes.Structure):
    _fields_ = [("len", ctypes.c_uint16), ("filter", ctypes.POINTER(SockFilter))]


# chmod/chown/xattr family: Landlock has no right for them, so a denied file can still be made unreadable: `chmod 000 config.json`, or a POSIX
# ACL (`setfacl -m u::--- session.json` is `setxattr("system.posix_acl_access")`) that rewrites the owner bits. The hook then reads "no config" or
# "no session" and runs the next call unfenced (r3-verify P1-1, r4-verify P1-1). seccomp turns them into EPERM. io_uring_setup: io_uring has
# setxattr and chmod-like ops of its own. Syscall numbers per architecture.
AUDIT_X86_64, AUDIT_AARCH64 = 0xC000003E, 0xC00000B7
CHMOD_FAMILY = {
    # chmod fchmod chown fchown lchown | fchownat fchmodat fchmodat2 | setxattr lsetxattr fsetxattr removexattr lremovexattr fremovexattr | io_uring_setup setxattrat removexattrat
    AUDIT_X86_64: [90, 91, 92, 93, 94, 260, 268, 452, 188, 189, 190, 197, 198, 199, 425, 463, 466],
    # fchmod fchmodat fchownat fchown | fchmodat2 | setxattr lsetxattr fsetxattr removexattr lremovexattr fremovexattr | io_uring_setup setxattrat removexattrat
    AUDIT_AARCH64: [52, 53, 54, 55, 452, 5, 6, 7, 14, 15, 16, 425, 463, 466],
}
# AUD-13: Landlock ABI 1/2 (Linux 5.13-6.1) does not support LANDLOCK_ACCESS_FS_TRUNCATE, so block truncate/ftruncate via seccomp.
TRUNCATE_FAMILY = {
    # truncate ftruncate
    AUDIT_X86_64: [76, 77],
    AUDIT_AARCH64: [45, 46],
}


def machine_audit_arch():
    m = os.uname().machine
    return AUDIT_X86_64 if m == "x86_64" else AUDIT_AARCH64 if m in ("aarch64", "arm64") else None


def deny_chmod_family(abi=None):
    """Install a seccomp filter: chmod, fchmod, fchmodat, fchmodat2, chown, fchown, lchown, fchownat, the setxattr and removexattr families (also setxattrat)
    and io_uring_setup return EPERM; on Landlock ABI < 3 also truncate and ftruncate. no_new_privs is set.
    shortcut: x86-64 and arm64 only (a 32-bit or x32 process gets EPERM for every syscall); elsewhere (or when the kernel has no seccomp filter) the hook's own check (unreadable state = deny) is the guard.
    Cost: a fenced shell cannot `chmod +x` either, and `npm install` / `git checkout` of an executable file fail (use the Write tool and `git update-index --chmod=+x`); it cannot set extended attributes or ACLs (`cp -a`, `tar --xattrs`, `setfacl`, `rsync -X` fail); a program that needs io_uring falls back or fails."""
    arch = machine_audit_arch()
    if arch is None:
        return False
    nrs = list(CHMOD_FAMILY[arch])
    if abi is not None and abi < 3:
        nrs.extend(TRUNCATE_FAMILY[arch])
    BPF_LD_W_ABS, BPF_JEQ_K, BPF_JGE_K, BPF_RET_K = 0x20, 0x15, 0x35, 0x06
    ALLOW, EPERM = 0x7FFF0000, 0x00050000 | 1
    # layout: arch check, load nr, [x32 check], one JEQ per call, ALLOW, EPERM. A match jumps to the last instruction.
    # A process of another ABI (32-bit `int 0x80`, the x32 ABI on x86-64: nr >= 0x40000000) would name the same calls with other numbers: EPERM for all of it.
    head = [("ld", 4), ("jeq_arch", arch), ("ret", EPERM), ("ld", 0)]
    if arch == AUDIT_X86_64:
        head.append(("jge", 0x40000000))
    body = [("jeq", nr) for nr in nrs]
    seq = head + body + [("ret", ALLOW), ("ret", EPERM)]
    last = len(seq) - 1
    prog = []
    for idx, (kind, val) in enumerate(seq):
        if kind == "ld":
            prog.append(SockFilter(BPF_LD_W_ABS, 0, 0, val))
        elif kind == "jeq_arch":
            prog.append(SockFilter(BPF_JEQ_K, 1, 0, val))  # right arch: skip the EPERM that follows
        elif kind in ("jeq", "jge"):
            prog.append(SockFilter(BPF_JEQ_K if kind == "jeq" else BPF_JGE_K, last - idx - 1, 0, val))
        else:
            prog.append(SockFilter(BPF_RET_K, 0, 0, val))
    arr = (SockFilter * len(prog))(*prog)
    fp = SockFprog(len(prog), arr)
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        return False
    return libc.prctl(22, 2, ctypes.byref(fp), 0, 0) == 0  # PR_SET_SECCOMP, SECCOMP_MODE_FILTER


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
    if not deny_chmod_family(abi) and machine_audit_arch() is not None:
        sys.stderr.write("beads-fence: seccomp filter installation failed (errno %d)\n" % ctypes.get_errno())
        sys.exit(126)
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
    # W2.1: When --backend bwrap is explicitly requested (already probed by fence.mjs),
    # skip redundant bwrap_works() spawn (~41ms/cmd) and let os.execvp("bwrap", ...) fail closed.
    b = ("bwrap" if shutil.which("bwrap") else "none") if backend == "bwrap" else pick_backend(denies, backend)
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
