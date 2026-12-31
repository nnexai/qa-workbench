# Run Android locally on Linux or a Mac

Workbench runs a fresh Android Emulator on the computer where you start it. You need a signed APK. You don't need Android Studio, an existing virtual device, SSH or a connected phone. The web app, `qa android` commands, journey files and reports work the same way on both hosts.

| Workbench host | Android 36.1 Play image | Acceleration | How tools run |
| --- | --- | --- | --- |
| Linux x86_64 | `x86_64` | KVM | Inside bubblewrap, in private user, PID and network namespaces |
| macOS on Apple Silicon | `arm64-v8a` | Hypervisor.framework | Directly under the Mac account running Workbench, with a temporary home and a dedicated ADB server |

**Use trusted test builds on a private host.** On macOS, the SDK tools that read the manifest, check the signature and run the emulator have your account's permissions. A temporary home and a fresh virtual phone do not sandbox those tools. The emulator and its ADB server open local ports that other processes on the Mac can reach. Use a single-user Mac with trusted local software. Only a command in the operator's terminal can allow native execution. A browser, APK or journey cannot.

## Set up the host once

Install Node and run `npm ci` as described in the [README](../README.md#install-and-open). Then check these requirements.

- **Mac.** `node -p "process.platform + ' ' + process.arch"` must print `darwin arm64`. If it prints `darwin x64`, use a native arm64 terminal and Node. Intel Macs are unsupported. You do not need Xcode.
- **Linux x86_64.** Install bubblewrap, `unzip` and Python 3.9 or later as `/usr/bin/python3`. Allow unprivileged user namespaces and give your account read and write access to `/dev/kvm`.

### Let Workbench install the tools

Preview the setup from the checkout.

```sh
node src/cli.ts android setup
```

The preview installs nothing and starts no phone. It prints JSON with the tools under `downloads`, the Android SDK `packages`, the private `folder` and any `problems`. Fix the problems first, because the installer refuses to start while any remain. The preview exits 0 even if it lists some.

```sh
npm run android -- --install
```

1. If an SDK download is needed, Workbench shows the [Android SDK terms](https://developer.android.com/studio/terms). Confirm in the terminal only if you have accepted them. Pressing Enter without a reply stops setup before any download.
2. Workbench fetches any missing tools. These can include JDK 21, Google's command-line tools and, on a Mac, Python. Workbench checks each of these against a SHA-256 pinned in the code. Google's SDK manager installs the emulator and the image for your computer. The whole download can be several GB.
3. A bundled sample must pass all six steps on a fresh phone.
4. Workbench starts and prints the address of the Android page. APK uploads stay on until you stop it.

Tools go into `~/.qa-workbench-tools`, which only your account can read. An existing SDK is left unchanged. If the one in the default folder or `ANDROID_HOME` is complete and current, Workbench uses it. To install and test without starting the web app, run `node src/cli.ts android setup --install`.

**Flutter on Linux.** If the launcher works for the sample but your Flutter app loses its connection as soon as it opens, run setup again with `--install`. The preview lists `flutterEmulator` when an extra download may be needed. On our Linux test host, Android Emulator 36.6.11, 37.2.13 and 37.3.10 all stopped during launch. The same signed APK and Android 36.1 image passed with 36.5.11.

On those three versions only, setup installs a separate [Google Android Emulator 36.5.11](https://developer.android.com/studio/emulator_archive) for Flutter (about 332 MB). It checks the archive against Google's published SHA-256. Workbench selects it before boot when the APK includes a Flutter engine. Other APKs, other emulator versions and Macs keep using the SDK emulator. This never repeats a test or changes Android Studio's installation.

**On a Mac, running any of these commands is your consent to run the SDK tools without a sandbox.** It lasts until that command ends. There is no separate prompt, and nothing is saved for later commands.

For unattended setup on a machine where you have already accepted those terms, set `QA_ANDROID_SDK_TERMS=accepted` for the install command. Otherwise a command without a terminal stops before downloading the SDK. There is no prompt when no SDK download is needed. Workbench never writes an acceptance file or answers questions from the SDK manager.

### Start Workbench again

```sh
npm run android
```

This installs nothing. It turns on Android and APK uploads until you stop the server. Add `-- --port 0` if the default port is taken.

By default, plain `npm start` leaves uploads off and, on a Mac, Android too. `npm run android` refuses to start if `QA_ANDROID_BACKEND` names another backend or `QA_WORKBENCH_APK_IMPORT` is set to anything except `1`.

### If setup stops

- **A download failed or you declined a license.** Run the same command again. Finished tools and packages are kept. Nothing is retried automatically.
- **You pressed Ctrl+C.** Setup exits with 130 and can be started again.
- **It says another setup may be active.** Wait for it to finish. If that process was killed, remove the empty folder named in the message.
- **The selected SDK is incomplete.** `ANDROID_HOME` or `ANDROID_SDK_ROOT` points to your own SDK. Finish that SDK or unset both variables to use the private one.
- **The sample did not pass.** The web app does not start. Run `npm run android` and choose **Check setup** to see what is wrong.

### Use your own tools or CI

Use this path if you manage the SDK yourself or run without someone at the terminal. Set the variables in the terminal or job that starts Workbench.

**Apple Silicon**

```sh
export QA_ANDROID_BACKEND=macos-hvf
export ANDROID_HOME="$HOME/Library/Android/sdk"
export JAVA_HOME="$(/usr/libexec/java_home -v 21 -a arm64)"
abi=arm64-v8a
```

**Linux x86_64**

```sh
export ANDROID_HOME="$HOME/Android/Sdk"
abi=x86_64
```

Adjust the paths to your machine. Linux uses the `linux-kvm` backend by default. Without `JAVA_HOME`, Workbench looks for JDK 21 in Android Studio and the usual system folders. On a Mac, set `QA_ANDROID_PYTHON` to the absolute path of a `python3` executable to choose a specific Python 3.9 or later.

Review the [Android SDK terms](https://developer.android.com/studio/terms) before installing the SDK command-line tools under `cmdline-tools/latest`, then add the packages once. Some versions of `sdkmanager` only print a link to the terms.

```sh
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" \
  "platform-tools" "emulator" "platforms;android-36" "build-tools;35.0.0" \
  "system-images;android-36.1;google_apis_playstore;$abi"
"$ANDROID_HOME/emulator/emulator" -accel-check
node src/cli.ts android doctor --smoke
```

On a Mac the acceleration check must report `0` and `Hypervisor.Framework`. Google documents [supported hypervisors](https://developer.android.com/studio/run/emulator-acceleration) and [SDK paths](https://developer.android.com/tools/variables). Use current emulator and platform tools. Workbench won't fall back to another machine, an attached device or an existing AVD.

CLI commands also find the tools that Workbench installed. Leave `ANDROID_HOME` unset for that. On a Mac, export `QA_ANDROID_BACKEND=macos-hvf` first. The scripts that build the [sample apps](../examples/android/README.md) do not search for tools, so they need `JAVA_HOME` and `ANDROID_HOME`. The private SDK is in `sdk` and the JDK in `jdk` under the `folder` shown by the preview. On a Mac, add `/Contents/Home` to the JDK path.

## Prove that a phone actually works

`npm run android -- --install` already runs this check. Repeat it in the web app with **Check setup → Run sample** on the Android page, or in the terminal.

```sh
node src/cli.ts android doctor --smoke
```

The check builds and signs a small list app with a disposable key. It checks that a tap changes the screen, reboots the phone, confirms the initial screen comes back and verifies the screenshots. Then it removes the app and its evidence. Your saved tests stay unchanged. Without `--smoke`, `doctor` checks the tools and starts no phone.

A pass requires `"ok": true` and six passing steps. Exit code 1 means a failed check, 2 means setup or evidence was incomplete and 130 means cancellation. Cancelling or leaving the page stops the sample.

The sample, browser uploads and a fresh replay have been verified on Apple Silicon and on Linux. Route finding with a model has been verified on Apple Silicon.

## Test your APK

1. Run `npm run android` and open the printed address.
2. Choose the APK and keep **Check the opening screen**. Enter one full line exactly as the app shows it.
3. Confirm that you trust the build and choose **Review app**.
4. Compare the package and SHA-256, then choose **Save and run**.

The check runs once on a fresh offline phone and its report opens. [Add an app in the web app](android-driver.md#add-an-app-in-the-web-app) explains each choice and what to do if the run does not start. For a later screen, [find a route](android-exploration.md). The [terminal commands](android-driver.md) do the same without uploads.

If the APK contains native libraries, include the image's ABI or use a universal APK. Workbench checks the signed build against the installed image's list of supported ABIs during review and before boot. An x86_64-only APK won't run on the Apple Silicon image. When the SDK omits that list, the Android installer makes the final compatibility check.

A journey file works on both hosts. Review it on the new host before running. Workbench keeps results from the two platforms separate when checking regressions and comparing screenshots.

## What the app can reach

- **Offline** is the default. The emulator has no route to a deployment.
- **Guest JSON** uses `http://127.0.0.1:18765/qa-data` inside the phone. [Bind one approved source](android-driver.md#read-a-deployed-json-endpoint). Make the loopback request even when Android reports it is offline, as it does on the Mac. Linux keeps virtual Wi-Fi on inside its private network namespace for older APKs using `10.0.2.2:18765`.
- **Staging** uses the [same policy and device ports](android-staging.md) on either platform. The first origin is `http://127.0.0.1:18766`. ADB reverse connections carry app requests to private Unix sockets. Workbench checks each request before contacting the deployment. Use a test build that can talk to these loopback URLs while Android reports it is offline. External redirects or hardcoded production URLs do not become allowed.

Each run creates a fresh AVD, a new inspector key, a dedicated ADB server on loopback and an [even emulator console port](https://developer.android.com/studio/run/emulator-commandline) outside ADB's default scan range. It checks the AVD name, Android guest properties and ABI before installation. It never uses the developer's ADB server to install or uninstall anything.

The Mac launcher attaches the emulator's network adapter to a disconnected socket, disables the virtual radios and checks Android's routing state. Host tools retain their own network access. The Linux backend adds a private network namespace.

Cancellation stops this run's processes and removes its files. Normal verification keeps its report and approved screenshots in your workspace. Allow space for a 6 GiB virtual data partition per concurrent phone on the Mac. To keep phones on a separate Linux machine, [use a runner over SSH](android-remote.md).
