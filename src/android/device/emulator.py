"""Start exactly one disposable Android Emulator and run the shared journey.

The host adapter supplies fixed SDK paths, an empty home and the snapshot of
the approved APK. Never enumerate devices, reuse AVDs or stop an ADB server
by address. The only processes we tear down are our own children.
"""
import contextlib
import json
import os
from pathlib import Path
import re
import resource
import runpy
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

RIG = Path(__file__).parent
SETTINGS = {
    "hw.lcd.width": "540", "hw.lcd.height": "1140", "hw.lcd.density": "240",
    "hw.camera.back": "none", "hw.camera.front": "none", "hw.audioInput": "no",
    "hw.audioOutput": "no", "hw.cpu.ncore": "4", "hw.ramSize": "3072",
    "hw.keyboard": "yes", "hw.gpu.enabled": "yes", "hw.gpu.mode": "swangle",
    "disk.dataPartition.size": "6G",
}


class SetupError(Exception):
    pass


def invoke(*args, timeout=30, data=None, env=None, cwd=None, check=True):
    # No SDK process can consume a gateway reply, write a protocol event or
    # pass unbounded output through to the parent.
    with tempfile.TemporaryFile() as output:
        result = subprocess.run(args, cwd=cwd, env=env, input=data, timeout=timeout,
                                stdin=subprocess.DEVNULL if data is None else None,
                                stdout=output, stderr=subprocess.STDOUT, check=check)
        output.seek(0)
        return result.returncode, output.read(1 << 20).decode("utf-8", "replace").strip()


def inspector(manifest):
    # Build only the Workbench inspector. No application source or user
    # signing identity is involved, including on a Mac with Android Studio.
    sdk = Path(os.environ["ANDROID_HOME"])
    tools = sdk / "build-tools/35.0.0"
    api = sdk / "platforms/android-36/android.jar"
    work = Path(tempfile.mkdtemp(prefix="inspect-"))
    password = {**os.environ, "TEMP_PASS": secrets.token_hex(24)}
    invoke("javac", "--release", "11", "-cp", api, "-d", ".", RIG / "Inspect.java", cwd=work)
    invoke(tools / "d8", "--min-api", "33", "--lib", api, "--output", ".",
           "qa/workbench/inspect/Inspect.class", cwd=work)
    invoke(tools / "aapt2", "link", "-I", api, "--manifest", manifest, "-o", "base.apk", cwd=work)
    invoke("jar", "uf", "base.apk", "classes.dex", cwd=work)
    invoke("keytool", "-genkeypair", "-keystore", "debug.p12", "-storepass:env", "TEMP_PASS",
           "-alias", "androiddebugkey", "-keyalg", "RSA", "-keysize", "2048", "-validity", "2",
           "-dname", "CN=Android Debug,O=Android,C=US", "-noprompt", env=password, cwd=work)
    invoke(tools / "apksigner", "sign", "--ks", "debug.p12", "--ks-pass", "env:TEMP_PASS",
           "--v4-signing-enabled", "false", "--out", "signed.apk", "base.apk", env=password, cwd=work)
    return work / "signed.apk"


def create_avd(name, abi):
    directory = Path(os.environ["ANDROID_AVD_HOME"])
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    package = "system-images;android-36.1;google_apis_playstore;" + abi
    tools = Path(os.environ["ANDROID_HOME"]) / "cmdline-tools/latest"
    manager = [tools / "bin/avdmanager"]
    # SDK command-line tools 19 split the toolsdir property on whitespace.
    # Invoke their same CLI entry point with a single argument for each path.
    if any(c.isspace() for c in str(tools)):
        manager = [Path(os.environ["JAVA_HOME"]) / "bin/java", "-Dcom.android.sdkmanager.toolsdir=" + str(tools),
                   "-classpath", tools / "lib/avdmanager-classpath.jar", "com.android.sdklib.tool.AvdManagerCli"]
    invoke(*manager, "create", "avd", "--name", name, "--package", package, data=b"no\n", timeout=60)
    # Older avdmanager releases write android-0 for dotted API levels.
    index = directory / (name + ".ini")
    index.write_text(re.sub(r"(?m)^target=android-0$", "target=android-36.1", index.read_text()))
    config = directory / (name + ".avd/config.ini")
    keep = [line for line in config.read_text().splitlines() if line.partition("=")[0].strip() not in SETTINGS]
    config.write_text("\n".join(keep + [k + "=" + v for k, v in SETTINGS.items()]) + "\n")


def reserve(port=0):
    sock = socket.socket()
    try:
        sock.bind(("127.0.0.1", port))
        return sock
    except OSError:
        sock.close()
        raise


def console_ports():
    # Stay out of the default ADB scanner range (5555 through 5585). A
    # competing process can still win the bind, so verify the AVD as well.
    ports = list(range(5586, 5683, 2))
    secrets.SystemRandom().shuffle(ports)
    for port in ports:
        try:
            with reserve(port) as first, reserve(port + 1):
                return first.getsockname()[1]
        except OSError:
            continue
    raise SetupError("ports")


@contextlib.contextmanager
def child(args, **options):
    process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, **options)
    try:
        yield process
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def emulator_for(apk):
    # Only the Linux host adapter can mount this verified compatibility build.
    # Select before boot. A crash must never repeat an app launch or a write.
    compatible = "/bench/flutter-emulator/emulator"
    if os.environ.get("QA_PHONE_NAMESPACE") == "1" and os.path.isfile(compatible):
        import zipfile
        try:
            with zipfile.ZipFile(apk) as archive:
                names = archive.namelist()
                if any(name in names for name in (
                        "lib/x86_64/libflutter.so", "lib/arm64-v8a/libflutter.so")):
                    return compatible
        except (OSError, ValueError, RuntimeError, zipfile.BadZipFile):
            pass
    return "emulator"


class Phone:
    def __init__(self, abi, stage, guest):
        self.abi = abi
        self.stage = stage
        self.name = "qa_" + secrets.token_hex(12)
        self.trusted = True
        # Only Linux can provide the legacy 10.0.2.2 address inside a private
        # network namespace. The portable address always uses adb reverse.
        self.wifi = guest and os.environ.get("QA_PHONE_NAMESPACE") == "1"
        self.guest_socket = str(Path(tempfile.gettempdir()) / "guest.sock") if guest and not self.wifi else None

    def command(self, *args):
        if not self.trusted or self.server.poll() is not None or self.emulator.poll() is not None:
            raise OSError("Emulator stopped")
        return [*self.adb, "-s", self.serial, *args]

    def device(self, *args, timeout=12, check=True):
        return invoke(*self.command(*args), timeout=timeout, check=check)[1]

    def start(self, stack, apk):
        with reserve() as listener:
            port = str(listener.getsockname()[1])
        adb = str(Path(os.environ["ANDROID_HOME"]) / "platform-tools/adb")
        self.adb = [adb, "-H", "127.0.0.1", "-P", port]
        # An explicit host keeps clients from starting their own daemon if
        # the supervised server goes away. Suppress USB and emulator scans.
        os.environ.update(ANDROID_ADB_SERVER_PORT=port, ADB_SERVER_SOCKET="tcp:127.0.0.1:" + port,
                          ADB_LOCAL_TRANSPORT_MAX_PORT="1", ADB_MDNS_AUTO_CONNECT="0")
        self.server = stack.enter_context(child([adb, "-L", "tcp:localhost:" + port,
                                                "--one-device", self.name, "server", "nodaemon"]))
        for _ in range(60):
            time.sleep(0.1)
            if self.server.poll() is not None:
                raise SetupError("adb")
            try:
                with socket.create_connection(("127.0.0.1", int(port)), timeout=0.1):
                    break
            except OSError:
                continue
        else:
            raise SetupError("adb")
        port = str(console_ports())
        self.serial = "emulator-" + port
        os.environ["ANDROID_SERIAL"] = self.serial
        features = "-ModemSimulator,-Uwb," + ("VirtioWifi" if self.wifi else "-VirtioWifi")
        args = [emulator_for(apk), "-avd", self.name, "-port", port, "-accel", "on", "-gpu", SETTINGS["hw.gpu.mode"],
                "-no-window", "-no-snapshot", "-no-boot-anim", "-no-audio", "-no-metrics",
                "-dns-server", "127.0.0.1", "-feature", features, "-camera-front", "none", "-camera-back", "none"]
        fds = ()
        if not self.wifi:
            # Replace QEMU's default user-mode NAT with an unconnected wire.
            # Nothing reads, forwards or sends traffic at the other end.
            peer, wire = socket.socketpair()
            stack.enter_context(peer)
            stack.enter_context(wire)
            fds = (wire.fileno(),)
            args += ["-net-socket", "fd=" + str(wire.fileno())]
        self.emulator = stack.enter_context(child(args, pass_fds=fds))
        if fds:
            wire.close()

    def confirm(self):
        # Both the emulator console and the Android guest must identify the
        # same fresh AVD. Never install on a port number alone.
        avd = self.device("emu", "avd", "name").splitlines()
        identity = self.device("shell", "getprop ro.boot.qemu.avd_name; getprop ro.kernel.qemu; "
                               "getprop ro.product.cpu.abi; getprop ro.build.version.sdk").splitlines()
        if not avd or avd[0] != self.name or identity != [self.name, "1", self.abi, "36"]:
            raise SetupError("device")

    def recheck(self):
        try:
            self.confirm()
            self.offline()
            return True
        except (SetupError, OSError, subprocess.SubprocessError):
            # Do not attempt a screenshot or another action on a device
            # whose identity or network could not be confirmed after boot.
            self.trusted = False
            return False

    def ready(self):
        deadline = time.monotonic() + 180
        stable, last, identified = 0, None, False
        while time.monotonic() < deadline:
            time.sleep(0.7)
            if self.emulator.poll() is not None:
                raise SetupError("boot")
            try:
                if not identified:
                    name = self.device("shell", "getprop ro.boot.qemu.avd_name", timeout=4)
                    if not name:
                        continue
                    if name != self.name:
                        raise SetupError("device")
                    self.confirm()
                    identified = True
                state = self.device("shell", "getprop sys.boot_completed; pidof system_server surfaceflinger; "
                                    "cmd overlay list --user 0", timeout=5).splitlines()
                # Avoid unstable gesture bar sampling on the 36.1 image.
                if "[x] com.android.internal.systemui.navbar.threebutton" not in state:
                    self.device("shell", "cmd overlay enable-exclusive --category --user 0 "
                                "com.android.internal.systemui.navbar.threebutton", timeout=5)
                elif len(state) > 1 and state[0] == "1" and re.fullmatch(r"[0-9]+\s+[0-9]+", state[1]):
                    stable = stable + 1 if last == state[1] else 1
                    last = state[1]
                    if stable >= 3:
                        return
                    continue
            except subprocess.SubprocessError:
                pass
            stable = 0
        # A cold boot ran out of time. A dead emulator or a wrong device
        # takes a different path and must not trigger a retry.
        raise SetupError("bootwait")

    def offline(self):
        if self.wifi:
            return
        self.device("shell", "cmd connectivity airplane-mode enable; svc wifi disable; svc data disable")
        for _ in range(10):
            state = self.device("shell", "settings get global airplane_mode_on; "
                                "dumpsys connectivity | grep 'Active default network:'; ip route show table all")
            if disconnected(state):
                return
            time.sleep(0.5)
        raise SetupError("network")

    def install(self, apk, test=False):
        args = ["install", *(["-t"] if test else []), apk]
        code, result = invoke(*self.command(*args), check=False, timeout=60)
        if code or "Success" not in result.splitlines():
            raise SetupError("abi" if "INSTALL_FAILED_NO_MATCHING_ABIS" in result else "install")
        if not test:
            self.apk = apk


def disconnected(status):
    lines = status.splitlines()
    if len(lines) < 3 or lines[0] != "1" or lines[1].strip() != "Active default network: none":
        return False
    # Android keeps a black-hole default route on dummy0 even when offline.
    return all(re.search(r"\bdev (?:lo|dummy0)\b", line) for line in lines[2:])


def run(abi, manifest, directory, stage):
    root = Path(directory)
    plan = json.loads((root / "plan.json").read_text())
    phone = Phone(abi, stage, plan["guest"])
    with contextlib.ExitStack() as stack:
        problem = "inspect"
        try:
            apk = inspector(manifest)
            problem = "avd"
            create_avd(phone.name, phone.abi)
            problem = "adb"
            phone.start(stack, root / "app.apk")
            problem = "boot"
            phone.ready()
            phone.confirm()
            phone.device("shell", "input keyevent 82")
            for setting in ["window_animation_scale", "transition_animation_scale", "animator_duration_scale"]:
                phone.device("shell", "settings put global " + setting + " 0")
            problem = "network"
            phone.offline()
            problem = "install"
            print('{"setup":"install"}', flush=True)
            phone.install(apk, test=True)
            phone.install(root / "app.apk")
            # Package broadcasts can still change resources after adb install
            # returns. Starting early can recreate the first activity and
            # duplicate its startup requests before the first user action.
            problem = "settle"
            print('{"setup":"settle"}', flush=True)
            try:
                barrier = phone.device("shell", "cmd activity wait-for-broadcast-barrier", timeout=90)
            except subprocess.TimeoutExpired:
                raise SetupError("busy") from None
            if "Test barrier passed" not in barrier.splitlines():
                raise SetupError(problem)
        except (OSError, ValueError, subprocess.SubprocessError):
            raise SetupError(problem) from None
        os.write(2, b"\0qa:started\0")
        resource.setrlimit(resource.RLIMIT_FSIZE, (4 << 20, 4 << 20))
        runpy.run_path(str(RIG / "check.py"))["run"](plan, phone)


def watch(owner):
    # Bubblewrap dies with its parent. On macOS we lead a dedicated process
    # group. Even if Node crashes, stop all our children and discard the AVD.
    while os.getppid() == owner:
        time.sleep(0.5)
    os.kill(os.getpid(), signal.SIGTERM)


def main():
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    owner = int(os.environ.get("QA_PHONE_OWNER", "0"))
    if owner and os.getpgrp() != os.getpid():
        return 1
    try:
        if owner:
            # The parent can die between spawning us and Python starting.
            if os.getppid() != owner:
                return 1

            def stop(*_):
                raise SystemExit(1)
            signal.signal(signal.SIGTERM, stop)
            threading.Thread(target=watch, args=(owner,), daemon=True).start()
        run(*sys.argv[1:])
        return 0
    except SetupError as exc:
        os.write(2, b"\0qa:problem:" + str(exc).encode("ascii") + b"\0")
        return 1
    finally:
        if owner and os.getppid() != owner:
            directory = Path.cwd()
            if (directory.parent == Path("/tmp").resolve() and re.fullmatch(r"qa-phone-[A-Za-z0-9]{6}", directory.name)
                    and str(directory) == sys.argv[3] and Path(os.environ["HOME"]) == directory / "home"):
                shutil.rmtree(directory, ignore_errors=True)
            os.killpg(os.getpid(), signal.SIGKILL)


if __name__ == "__main__":
    sys.exit(main())
