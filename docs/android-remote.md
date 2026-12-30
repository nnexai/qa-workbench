# Run Android tests from macOS

Android phones run on Linux only. From a Mac or any other workstation, use a Linux runner that you control over SSH. The phone, SDK, APK copies and reports stay on the runner. Your workstation needs a browser and `ssh`. It needs no Android SDK or Node.

Workbench keeps listening on the runner's loopback address. Nothing new is opened to the network. This is not a local macOS emulator backend.

## Prepare the runner

1. Meet the [host requirements](android-driver.md#host-requirements-and-limits) on a Linux x86_64 machine with KVM. A virtual machine needs nested virtualization. Install Node and run `npm ci` in a Workbench checkout there.
2. Create `~/qa-runner` in the home folder of the SSH account. SSH commands often skip your shell profile, so this file sets the paths. Adjust them to your machine.

   ```sh
   #!/bin/sh
   export JAVA_HOME=/usr/lib/jvm/java-21-openjdk
   export ANDROID_HOME="$HOME/Android/Sdk"
   exec /usr/bin/node "$HOME/qa-workbench/src/cli.ts" "$@"
   ```

   To use a separate workspace, also export `QA_WORKBENCH_HOME` here. The web app and every command then share it. Put no passwords or tokens in this file.

3. Run `chmod 700 ~/qa-runner`.
4. Connect once with `ssh runner` from your workstation and verify the host key. `runner` stands for your own host or an alias in `~/.ssh/config`.

## Check it from your workstation

Copy [`remote.sh`](../examples/android/remote.sh) to your workstation or use it from a checkout. It calls `ssh` and `~/qa-runner` and has no other setup.

```sh
sh examples/android/remote.sh runner qa android doctor
sh examples/android/remote.sh runner qa android list
```

`doctor` must print `"ok": true`. Otherwise it exits 2 and lists what is missing. It checks the tools and KVM access without starting a phone. `list` shows the registered apps.

## Use the web app

```sh
sh examples/android/remote.sh runner ui
```

Open `http://127.0.0.1:4185` once the terminal says that Workbench is ready. [Add an app](android-driver.md#add-an-app-in-the-web-app) with an APK from your workstation, review it and choose **Run journey**. Reports open and download in the same browser.

This starts the server with APK imports on. Without the script, run the same thing yourself.

```sh
ssh -tt -S none -o ExitOnForwardFailure=yes -L 127.0.0.1:4185:127.0.0.1:4185 runner \
  'env QA_WORKBENCH_APK_IMPORT=1 ./qa-runner ui --port 4185'
```

- **Use the same port at both ends and open `127.0.0.1`.** Workbench compares the address in each request with its own. `localhost` or a different local port returns “Local requests only.”
- If the port is taken on either side, choose another with `ui 4190`.
- If a server is already running on the runner, forward its port with `ssh -N -L 127.0.0.1:PORT:127.0.0.1:PORT runner`. `qa state` on the runner shows the port under `server`.

## Use the command line

Send the APK, review the plan and start it in the background.

```sh
sh examples/android/remote.sh runner apk ./app.apk android add timer --visible "Start timer"
sh examples/android/remote.sh runner qa verify --android timer --plan
sh examples/android/remote.sh runner qa verify --android timer --expect STAMP --background
sh examples/android/remote.sh runner fetch ID timer.zip
```

Replace `STAMP` with the `stamp` from the preview and `ID` with the returned `id`.

- `apk` checks the SHA-256 after the transfer, adds `--apk` to the command and removes the transferred copy afterward. Workbench keeps its own registered copy. It also works with `android add timer --replace …` and [`android update`](android-updates.md#with-the-cli).
- `fetch` waits for the report, prints its summary and saves a ZIP with screenshots. It checks the SHA-256 and never overwrites a file. Extract the ZIP and open `index.html`.
- `fetch` exits with the [result code](../README.md#exit-codes). A failed test exits 1 and still saves its ZIP. A lost connection or failed transfer exits 2.
- Paths in `qa` arguments refer to the runner. To send a local selection, use `qa verify --file - --plan < release.json`. For a journey file, copy it to the runner with `scp` first and name its absolute path there.

## Disconnect, stop and clean up

| Event | Effect |
| --- | --- |
| Ctrl-C in `ui`, or a lost connection | The web app and tunnel close. Android reports already started continue. A lost connection can take a while to be noticed on the runner |
| Lost connection during `fetch` | The run continues. Use `fetch` with the same ID again |
| Lost connection while starting a run | Check `qa verify --list` before starting another |
| `qa verify --stop ID` | Requests a stop. Collect the partial report with `fetch` |

Start runs with `--background`, because a foreground run depends on the connection. Some hosts end all of an account's processes at logout (`KillUserProcesses=yes` in systemd). Keep a session open there or ask the administrator.

Each phone is discarded after its run. Reports and registered APKs stay on the runner until you use `qa verify --remove ID` and `qa android remove NAME`. Downloaded ZIPs are separate copies.

## Who can access what

- Use a runner whose local accounts you all trust. Loopback is not private to one account. Anyone who can log in to that machine or forward ports through it can open a running web app and use it. The same applies to accounts on your workstation while the tunnel is open.
- Do not use `-g`, `GatewayPorts`, `0.0.0.0`, a reverse tunnel or a public proxy for this port.
- Send only builds you trust, and use synthetic data. A valid signature does not prove who made an app. Screenshots can show everything the app displayed.
- The script turns off SSH agent and X11 forwarding. It stores no credentials and leaves host key checks to your SSH settings.

## Test the script

`node --test test/android-remote.test.ts` uses a fake `ssh` with a separate home folder. On a Linux host with KVM and private namespaces it also registers an APK, runs simulated phones and fetches a passing and a failing report. It uses no network, SDK or emulator.
