"""One private, bodyless GET. Only fixed control words leave the emulator worker."""
import base64
import os
import select
import socket
import socketserver
import sys
import threading
import time
from contextlib import contextmanager

MAX_BYTES = 256 * 1024
ENCODED_LINE = ((MAX_BYTES + 2) // 3) * 4 + 1


def receive(fd, marker, limit, timeout):
    deadline = time.monotonic() + timeout
    data = bytearray()
    while marker not in data:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
            raise TimeoutError()
        chunk = os.read(fd, min(65536, limit - len(data)))
        if not chunk:
            raise ValueError()
        data.extend(chunk)
    if not data.endswith(marker):
        raise ValueError()
    return bytes(data[:-len(marker)])


def permitted(raw, *, legacy):
    line, *headers = raw.split(b"\r\n")
    if line != b"GET /qa-data HTTP/1.1":
        return False
    allowed = (b"127.0.0.1:18765", b"10.0.2.2:18765") if legacy else (b"127.0.0.1:18765",)
    host = False
    for header in headers:
        key, colon, value = header.partition(b":")
        key = key.lower()
        if not colon or not key or key.strip() != key or key in (b"transfer-encoding", b"expect", b"upgrade"):
            return False
        if key == b"host":
            if host or value.strip() not in allowed:
                return False
            host = True
        if key == b"content-length" and value.strip() != b"0":
            return False
    return host


@contextmanager
def serve(report, path=None):
    # The native backend gets only a private Unix socket. The legacy TCP
    # bridge stays inside a Linux network namespace with no external device.
    if not path and {name for _, name in socket.if_nameindex()} != {"lo"}:
        raise RuntimeError("The Android network is not private.")

    class Handler(socketserver.BaseRequestHandler):
        def handle(self):
            try:
                request = receive(self.request.fileno(), b"\r\n\r\n", 8192, 3)
                if not permitted(request, legacy=not path):
                    raise ValueError()
                report(guest="get")
                encoded = receive(sys.stdin.fileno(), b"\n", ENCODED_LINE, 13)
                body = base64.b64decode(encoded, validate=True)
                if not 0 < len(body) <= MAX_BYTES:
                    raise ValueError()
                self.request.settimeout(3)
                self.request.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                                     b"Cache-Control: no-store\r\nConnection: close\r\n"
                                     b"Content-Length: %d\r\n\r\n" % len(body) + body)
                self.request.shutdown(socket.SHUT_WR)
                if self.request.recv(1):
                    raise ValueError()
                report(guest="sent")
            except (OSError, ValueError):
                report(guest="failed")

    # Serialize reads. The parent never handles an app-supplied URL,
    # header, body, request ID or error string.
    listener = socketserver.UnixStreamServer(path, Handler) if path else socketserver.TCPServer(("127.0.0.1", 18765), Handler)
    with listener as server:
        thread = threading.Thread(target=server.serve_forever, args=(0.1,), daemon=True)
        thread.start()
        try:
            yield
        finally:
            server.shutdown()
            thread.join()
