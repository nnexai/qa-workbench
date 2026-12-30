"""What `adb forward` does for WebView steps, in front of a test server on loopback.

Like ADB, it listens on the named Unix socket, answers with no text, closes both
sides once either one closes and leaves the socket's file behind.
"""
import os
import re
import socket
import socketserver
import stat
import subprocess
import threading

live = {}


def pump(source, sink):
    try:
        while data := source.recv(65536):
            sink.sendall(data)
    except OSError:
        pass
    for end in (source, sink):
        try:
            end.shutdown(socket.SHUT_RDWR)  # Bytes already sent still arrive.
        except OSError:
            pass


def forward(port, *args):
    """Handle the arguments after `adb forward`. Nothing but these two forms is accepted."""
    if args[0] == "--remove":
        assert len(args) == 2
        if args[1] not in live:
            raise subprocess.CalledProcessError(1, "forward")
        server = live.pop(args[1])
        server.shutdown()
        server.server_close()
        return ""
    option, local, remote = args
    path = local.removeprefix("localfilesystem:")
    assert option == "--no-rebind" and path != local and os.path.isabs(path), args
    assert re.fullmatch(r"localabstract:webview_devtools_remote_[0-9]+", remote), args
    folder = os.stat(os.path.dirname(path))
    assert stat.S_IMODE(folder.st_mode) == 0o700 and folder.st_uid == os.getuid(), "The folder is private"
    assert os.listdir(os.path.dirname(path)) == [], "The folder is fresh"

    class Relay(socketserver.BaseRequestHandler):
        def handle(self):
            with socket.create_connection(("127.0.0.1", port)) as up:
                back = threading.Thread(target=pump, args=(up, self.request), daemon=True)
                back.start()
                pump(self.request, up)
                back.join()

    class Server(socketserver.ThreadingUnixStreamServer):
        daemon_threads = True

    live[local] = Server(path, Relay)
    threading.Thread(target=live[local].serve_forever, args=(0.02,), daemon=True).start()
    return ""
