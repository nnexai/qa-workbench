"""Run a short analysis script in a private copy of one run's text files.

On Linux this helper is already inside a networkless bubblewrap namespace with
a size-limited, memory-backed working directory. On macOS the child runs under
a seatbelt profile. Only regular, bounded text files cross back to the runner.
"""
import json
import os
import re
import resource
import signal
import subprocess
import sys
import tempfile

MAX_FILE = 256 * 1024
MAX_TOTAL = 2 * 1024 * 1024
KEY = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,89}\Z")
request = json.loads(sys.stdin.buffer.readline())
interactive = request.get("interactive", False)
script = request["name"]
is_python = script.endswith(".py")
mac = sys.platform == "darwin"


def limit():
    for key, value in [(resource.RLIMIT_FSIZE, MAX_FILE), (resource.RLIMIT_CPU, 7),
                       (resource.RLIMIT_NOFILE, 64), (resource.RLIMIT_CORE, 0)]:
        resource.setrlimit(key, (value, value))
    if not mac:
        size = (384 if is_python else 3072) * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (size, size))
        if is_python:
            resource.setrlimit(resource.RLIMIT_NPROC, (0, 0))


def command(work):
    python = os.path.realpath(sys.executable) if mac else "/usr/bin/python3"
    node = os.path.realpath(sys.argv[1]) if mac else "/usr/bin/node"
    launcher = ["-c", "import sys, os, runpy; sys.path.insert(0, os.getcwd()); runpy.run_path(sys.argv[1], run_name='__main__')"] if interactive else []
    args = ([python, "-ISB", *launcher, script] if is_python else
            [node, "--permission", "--allow-fs-read=" + work, "--allow-fs-write=" + work,
             "--jitless", "--no-addons", "--no-warnings", "--max-old-space-size=96", script])
    if not mac:
        return args
    # Deny by default, including network, subprocesses and the user's home.
    executable = json.dumps(args[0])
    directory = json.dumps(work)
    profile = f"""(version 1)
    (deny default)
    (allow process-exec (literal {executable}))
    (allow sysctl-read)
    (allow file-read-metadata)
    (allow file-read* (literal {executable}) (subpath "/usr/lib") (subpath "/System/Library")
       (subpath "/Library/Developer/CommandLineTools") (subpath "/Applications/Xcode.app")
       (subpath "/Library/Frameworks/Python.framework") (subpath "/opt/homebrew/Cellar")
       (subpath "/usr/local/Cellar") (literal "/dev/urandom") (literal "/dev/random"))
    (allow file-read* file-write* (subpath {directory}) (literal "/dev/null"))
    """
    return ["/usr/bin/sandbox-exec", "-p", profile, *args]


def execute(work, out, err):
    # The child only gets a pair of dedicated pipes. Each request is decoded
    # and validated again by the same browser action dispatcher as model calls.
    env = {"HOME": work, "TMPDIR": work, "LANG": "C.UTF-8", "PATH": "/usr/bin"}
    fds = ()
    if interactive:
        incoming, send = os.pipe()
        receive, outgoing = os.pipe()
        fds = (receive, send)
        env.update(QA_READ=str(receive), QA_WRITE=str(send))
    job = subprocess.Popen(command(work), cwd=work, preexec_fn=limit, pass_fds=fds,
                           stdin=subprocess.DEVNULL, stdout=out, stderr=err, close_fds=True, env=env)
    try:
        if interactive:
            for fd in fds:
                os.close(fd)
            with os.fdopen(incoming, "rb") as reader, os.fdopen(outgoing, "wb") as writer:
                while True:
                    line = reader.readline(65537)
                    if not line:
                        break
                    if len(line) > 65536 or not line.endswith(b"\n"):
                        raise ValueError("Invalid browser request.")
                    print(json.dumps({"action": json.loads(line)}), flush=True)
                    reply = sys.stdin.buffer.readline(524288)
                    if not reply.endswith(b"\n"):
                        raise ValueError("Missing browser response.")
                    writer.write(reply)
                    writer.flush()
        return job.wait(timeout=9)
    finally:
        if job.poll() is None:
            job.kill()
            job.wait()


def on_timeout(_number, _frame):
    raise subprocess.TimeoutExpired("analysis", 150)


def output(work):
    size, files = 0, {}
    with os.scandir(work) as contents:
        for i, entry in enumerate(contents):
            if i >= 96:
                raise ValueError("Too many files.")
            if not KEY.fullmatch(entry.name) or not entry.is_file(follow_symlinks=False):
                continue
            stat = entry.stat(follow_symlinks=False)
            if stat.st_nlink != 1 or stat.st_size > MAX_FILE:
                continue
            size += stat.st_size
            if size > MAX_TOTAL:
                raise ValueError("Too much output.")
            fd = os.open(entry.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as source:
                try:
                    value = source.read(MAX_FILE).decode("utf-8")
                except UnicodeDecodeError:
                    continue
                if "\0" not in value:
                    files[entry.name] = value
    return files


def logs(stream):
    stream.seek(0)
    return stream.read(8192).decode("utf-8", errors="replace")


if not KEY.fullmatch(script) or not script.endswith((".py", ".mjs", ".js")):
    raise ValueError("Unsupported script.")
with tempfile.TemporaryDirectory() as work, tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
    work = os.path.realpath(work)
    for name, value in request["files"].items():
        if not KEY.fullmatch(name):
            raise ValueError("Invalid working filename.")
        with open(os.path.join(work, name), "x", encoding="utf-8") as file:
            file.write(value)
    try:
        signal.signal(signal.SIGALRM, on_timeout)
        signal.alarm(150 if interactive else 9)
        code = execute(work, out, err)
        signal.alarm(0)
        result = dict(exit=code, stdout=logs(out), stderr=logs(err),
                      files=output(work) if code == 0 else {})
    except subprocess.TimeoutExpired:
        result = dict(exit=124, stdout=logs(out), stderr="Script timed out.", files={})
    print(json.dumps({"result": result}, ensure_ascii=False))
