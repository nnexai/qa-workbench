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

## Test Workbench on a real emulator

For maintainers. This builds all four samples and runs the tests that need a phone, one at a time. `npm test` never starts them.

```sh
node src/cli.ts android doctor
npm run test:android
```

[Set up the host](../../docs/android-native.md#set-up-the-host-once) first. You also need `openssl` and Chrome or Chromium. On a Mac, export `QA_ANDROID_BACKEND=macos-hvf` to allow the SDK tools to run as your account. `QA_ANDROID_PYTHON` and `CHROME` work as usual.

The command accepts only the bundled samples and ignores any `QA_TEST_*` settings. It starts 12 phones in total, and a test prints its result only when it finishes. It succeeds only if every expected phone test ran and passed. A missing tool, a failed build or a skipped or missing test makes it fail. Your workspace, keystores and virtual devices are not used. Temporary files are removed at the end, also after a failure or Ctrl+C. Wait for the command to exit after you cancel it.

## The guest address

The guest sample reads `http://127.0.0.1:18765/qa-data` inside the phone. Workbench connects that port to the approved source with `adb reverse` on Linux and macOS.

Older APKs that use `http://10.0.2.2:18765/qa-data` still work on Linux, where the phone runs in a private network namespace. That address is not available on macOS, so rebuild those apps with the new one.
