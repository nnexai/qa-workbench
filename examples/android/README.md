# Android samples

| Folder | Use |
| --- | --- |
| [list](list/) | Offline scrolling, tapping and Back. Start here on an Apple Silicon Mac. |
| [guest](guest/) | One read-only JSON request |
| [hybrid](hybrid/README.md) | Sign-in, WebView and staging |

## Build a sample

The samples are plain Java with no dependencies or native libraries, so one APK runs on both x86_64 and arm64 phones. Linux and macOS use the same source and build steps.

You need JDK 21, Android build-tools 35.0.0 and platform 36. Paths may contain spaces. Nothing is downloaded. Run these commands from the Workbench checkout.

### Linux

These commands use a bubblewrap sandbox.

```sh
export JAVA_HOME=/path/to/jdk-21
bash examples/android/list/build.sh /tmp/list.apk
bash examples/android/guest/build.sh /tmp/guest.apk
bash examples/android/hybrid/build.sh /tmp/hybrid.apk
bash examples/android/hybrid/build.sh /tmp/two-sites.apk --two-sites
```

### Apple Silicon

These commands run directly on the Mac.

```sh
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"
bash examples/android/list/build.sh /tmp/list.apk --native
bash examples/android/guest/build.sh /tmp/guest.apk --native
bash examples/android/hybrid/build.sh /tmp/hybrid.apk --native
bash examples/android/hybrid/build.sh /tmp/two-sites.apk --two-sites --native
```

Set `ANDROID_HOME` if the SDK is not in `~/Android/Sdk` on Linux or `~/Library/Android/sdk` on macOS.

`--native` runs the installed compiler as your user, without a sandbox. It is required on macOS, refused on Linux and limited to the bundled samples, including the [two-site build](hybrid/two-sites.md). To test your own APK, [register the signed build](../../docs/android-driver.md) directly on either platform.

Each build signs with a new key from a private temporary folder, then deletes it. Your keystores, including `~/.android/debug.keystore`, are not used. Two builds have different signatures and hashes, so uninstall one before installing another on the same phone.

The output must be a new file. The script exits with 0 and prints `Built FILE` on success, 2 for a wrong option or platform, and another nonzero code if the build fails.

## The guest address

The guest sample reads `http://127.0.0.1:18765/qa-data` inside the phone. Workbench connects that port to the approved source with `adb reverse` on Linux and macOS.

Older APKs that use `http://10.0.2.2:18765/qa-data` still work on Linux, where the phone runs in a private network namespace. That address is not available on macOS, so rebuild those apps with the new one.
