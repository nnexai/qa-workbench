# Run Android locally on Linux or a Mac

Use a signed APK with the same **Apps → Android apps** screen, `qa android` commands, journey files and verification reports on either host. This runs the Android Emulator on the computer running Workbench. You don't need an existing virtual device, Android Studio project, SSH connection or connected phone.

| Workbench host | Android 36.1 Play image | Acceleration | How tools run |
| --- | --- | --- | --- |
| Linux x86_64 | `x86_64` | KVM | Inside bubblewrap, in private user, PID and network namespaces |
| macOS on Apple Silicon | `arm64-v8a` | Hypervisor.framework | Directly under the Mac account running Workbench, with a temporary home and a dedicated ADB server |

We verified the Apple Silicon path on a Mac mini M6 running macOS 27.0.1 and Android Emulator 37.3.10. A fresh Android 36.1 ARM64 phone passed the bundled sample, a background journey and a WebView sign-in across two local HTTPS sites. Start with [the bundled sample](#prove-that-a-phone-actually-works) to check your own hardware.

**Use trusted test builds on a private host.** On macOS, the SDK tools that read the manifest, check the signature and run the emulator have your account's permissions. A temporary home and a fresh virtual phone do not sandbox those tools. The emulator and its ADB server open local ports that other processes on the Mac can reach. Use a single-user Mac with trusted local software. The Mac operator must explicitly enable native execution. A browser, APK or journey cannot enable it.

## Set up the host once

Install Workbench with `npm ci`. Use a native build of Node (22.18 or later), Python 3.9 or later and JDK 21. Android Studio's bundled JDK works if it is version 21. Set `JAVA_HOME` to choose a different installation.

**On Apple Silicon**, open a terminal on the Mac and use the same environment to start the CLI or web app.

```sh
node -p "process.platform + ' ' + process.arch"  # darwin arm64
export QA_ANDROID_BACKEND=macos-hvf
export ANDROID_HOME="$HOME/Library/Android/sdk"
abi=arm64-v8a
```

On a Mac with a conventional JDK installation, `export JAVA_HOME="$(/usr/libexec/java_home -v 21 -a arm64)"` selects a native JDK. Workbench skips JDKs identified as Intel builds and also looks in Android Studio, the standard JavaVirtualMachines folders and Homebrew's OpenJDK 21 location. If Node reports `darwin x64`, use a native arm64 terminal and Node installation. Intel Macs are unsupported.

If `python3` prompts you to install developer tools, you can use an existing Python 3.9 or later instead. Set `QA_ANDROID_PYTHON` to an absolute path, for example `export QA_ANDROID_PYTHON="$HOME/tools/python/bin/python3"`. Workbench checks that interpreter and uses it for background jobs too. Unset the variable to return to automatic detection. You do not need Xcode for the emulator.

**On Linux x86_64**, install bubblewrap, allow unprivileged user namespaces and give the Workbench account read and write access to `/dev/kvm`. The default backend is `linux-kvm`.

```sh
export ANDROID_HOME="$HOME/Android/Sdk"
abi=x86_64
```

Use the actual SDK directory if it differs. Install the latest Android SDK Command-line Tools under `cmdline-tools/latest`. Use Android Studio's SDK Manager or run the following in the same terminal. This is a one-time download. Workbench itself doesn't install SDK packages or accept licenses.

```sh
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" \
  "platform-tools" "emulator" "platforms;android-36" "build-tools;35.0.0" \
  "system-images;android-36.1;google_apis_playstore;$abi"
"$ANDROID_HOME/emulator/emulator" -accel-check
node src/cli.ts android doctor
```

Google documents [the supported CPU and hypervisor pairs](https://developer.android.com/studio/run/emulator-acceleration), [SDK paths](https://developer.android.com/tools/variables) and [system image packages](https://dl.google.com/android/repository/sys-img/google_apis_playstore/sys-img2-4.xml). On a Mac the acceleration check must report `0` and `Hypervisor.Framework`. Use current emulator and platform tools with the socket network and single-device ADB options. Workbench won't fall back to another machine, an attached device or an existing AVD.

## Prove that a phone actually works

Open **Apps → Android apps → Check setup**. This checks the tools on the server running Workbench. After the check passes, choose **Run sample** to test a real emulator. The panel shows the current phase, then the result of all six steps. If you cancel or leave the page during the check, Workbench stops the sample and removes its files.

The same options are available from the terminal. `qa android doctor` checks prerequisites without booting a phone. To build the small bundled sample, install it, exercise it and check the result, run this from the checkout.

```sh
node src/cli.ts android doctor --smoke
```

The smoke check builds and signs a bundled list app with a disposable key. It checks that a tap changes the screen, reboots the phone, confirms the initial screen comes back and verifies the screenshots. It removes the temporary app and evidence without changing your saved tests.

A pass requires `"ok": true` and six passing steps. Check the reported `emulator.id` and `emulator.abi` on a new host. Keep this output and the SDK emulator version when reporting a problem. Exit code 1 means a failed check, 2 means setup or evidence was incomplete and 130 means cancellation.

## Test your APK

For the web app, run `QA_WORKBENCH_APK_IMPORT=1 node src/cli.ts ui` from the configured terminal. Open **Apps → Android apps**. The emulator label always describes the server, even when your browser runs on another computer.

For the CLI, replace the example APK and label. Use the returned `stamp` for `STAMP`.

```sh
node src/cli.ts android add notes --apk notes.apk --visible "New note"
node src/cli.ts verify --android notes --plan
node src/cli.ts verify --android notes --expect STAMP
```

For several steps, replace `--visible "New note"` with `--journey journey.json`. You can [find a route](android-exploration.md) and replay it, too. A journey stays portable. Review it on the new host before running. The workbench keeps results from the two platforms separate when checking regressions and comparing screenshots.

If the APK contains native libraries, include the image's ABI or use a universal APK. Workbench checks the signed build against the installed image's list of supported ABIs during review and before boot. An x86_64-only APK won't run on the Apple Silicon image. When the SDK omits that list, the Android installer makes the final compatibility check.

## What the app can reach

- **Offline** is the default. The emulator has no route to a deployment.
- **Guest JSON** uses `http://127.0.0.1:18765/qa-data` inside the phone. [Bind one approved source](android-driver.md#read-a-deployed-json-endpoint). Make the loopback request even when Android reports it is offline, as it does on the Mac. Linux keeps virtual Wi-Fi on inside its private network namespace for older APKs using `10.0.2.2:18765`.
- **Staging** uses the [same policy and device ports](android-staging.md) on either platform. The first origin is `http://127.0.0.1:18766`. ADB reverse connections carry app requests to private Unix sockets. Workbench checks each request before contacting the deployment. Use a test build that can talk to these loopback URLs while Android reports it is offline. External redirects or hardcoded production URLs do not become allowed.

Each run creates a fresh AVD, a new inspector key, a dedicated ADB server on loopback and an [even emulator console port](https://developer.android.com/studio/run/emulator-commandline) outside ADB's default scan range. It checks the AVD name, Android guest properties and ABI before installation. It never uses the developer's ADB server to install or uninstall anything.

The Mac launcher attaches the emulator's network adapter to a disconnected socket, disables the virtual radios and checks Android's routing state. Host tools retain their own network access. The Linux backend adds a private network namespace.

Cancellation stops this run's processes and removes its files. Normal verification keeps its report and approved screenshots in your workspace. Allow space for a 6 GiB virtual data partition per concurrent phone on the Mac. For an alternative with Linux host isolation, [run Workbench on a Linux host over SSH](android-remote.md).
