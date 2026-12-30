# Run Android tests on a separate Linux host

For a phone running directly on an Apple Silicon Mac, see [local emulator setup](android-native.md). To keep Android tests on a separate Linux machine, use a runner you control over SSH. The phone, SDK, APK copies and reports stay on the runner. Your workstation needs a browser and `ssh`. It needs no Android SDK or Node.

Workbench keeps listening on the runner's loopback address. Nothing new is opened to the network.

## Prepare the runner

1. Meet the [host requirements](android-driver.md#host-requirements-and-limits) on a Linux x86_64 machine with KVM. A virtual machine needs nested virtualization. Install Node and run `npm ci` in a Workbench checkout there.
2. Create `~/qa-runner` in the home folder of the SSH account. SSH commands often skip your shell profile, so this file sets the paths. Adjust them to your machine.

   ```sh
   #!/bin/sh
   export JAVA_HOME=/usr/lib/jvm/java-21-openjdk
   export ANDROID_HOME="$HOME/Android/Sdk"
   exec /usr/bin/node "$HOME/qa-workbench/src/cli.ts" "$@"
   ```

   To use a separate workspace, also export `QA_WORKBENCH_HOME` here. The web app and every command then share it. For a [private HTTPS certificate authority](android-staging.md#private-https-certificates), add `export NODE_EXTRA_CA_CERTS="$HOME/staging-ca.pem"` before `exec` using your trusted public CA file on the runner. Put no passwords or tokens in this file.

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
- Keep this terminal open while Workbench finds a route. [What happens if the connection drops?](#disconnect-stop-and-clean-up)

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
- Paths in `qa` arguments refer to the runner. To send a local selection, use `qa verify --file - --plan < release.json`. To send a new app with a journey file, use `register`. To find the steps first, use `explore`.

## Register a hybrid app with its journey and staging policy

`register` sends the APK, the journey and an optional staging policy in one transfer. All three stay in your local checkout, and their paths can contain spaces and quotes.

```sh
sh examples/android/remote.sh HOST register NAME FILE.apk JOURNEY.json [ENVIRONMENT POLICY.json]
```

Leave out the last two arguments for an offline app. The policy lists the requests that the app may make. See the [sample policy](../examples/android/hybrid/policy.json), `qa android staging --schema` and [WebView steps](android-webview.md).

- The environment must already exist on the runner. `register` cannot create it, change it or give it more permissions. A policy that asks for more than the environment allows is refused.
- `register` adds new names only. For a new build of a registered app, use `apk ./app.apk android update NAME --plan`, then `--expect STAMP` instead of `--plan`. This keeps the journey and policy.
- For a different policy or changed environment permissions, register the APK and files under a new name. Review the new journey before retiring the old one. To reuse a name, preview its removal with `sh examples/android/remote.sh runner qa android remove NAME`, then add `--confirm REVISION` with that preview's revision. This removes its saved build and journey on the runner. Keep your local files for registration. Earlier reports remain available.
- Nothing runs, and no submission is approved. A journey that can change staging data needs `--allow-commit` when you start it.
- The APK can have up to 160 MiB and each JSON file up to 1 MiB. The runner checks the size and SHA-256 of every file before it registers anything, then removes the transferred copies.
- It prints the registration as JSON and exits 0. Any refusal or failed transfer exits 2. If the connection is lost, check `qa android list` before you try again.

### Try the hybrid sample

The [sample](../examples/android/hybrid/README.md) signs in through a web view and reserves a desk with synthetic data. Use a Workbench checkout on both machines, at `~/qa-workbench` on the runner. Start its server **on the runner** and leave this terminal open.

```sh
ssh -t runner '/usr/bin/node qa-workbench/examples/android/hybrid/server.ts --port 4817'
```

In a second terminal, change to your local checkout. Here we build the sample on the runner and copy the APK back. You can also [build it on a Mac](../examples/android/README.md). Adjust the JDK path as in `~/qa-runner`. Your own app can be built locally as usual.

```sh
ssh runner 'JAVA_HOME=/usr/lib/jvm/java-21-openjdk bash qa-workbench/examples/android/hybrid/build.sh hybrid.apk'
scp runner:hybrid.apk ./hybrid.apk
ssh runner 'rm hybrid.apk'
```

Configure the environment once, then register and run.

```sh
sh examples/android/remote.sh runner qa env add quiet-hours http://127.0.0.1:4817 --screenshots \
  --commit-paths /authorize,/token,/reserve,/release
sh examples/android/remote.sh runner register quiet-hours ./hybrid.apk \
  examples/android/hybrid/journey.json quiet-hours examples/android/hybrid/policy.json
sh examples/android/remote.sh runner qa verify --android quiet-hours --plan
sh examples/android/remote.sh runner qa verify --android quiet-hours --expect STAMP --allow-commit --background
sh examples/android/remote.sh runner fetch ID quiet-hours.zip
```

## Find a route without a journey file

`explore` sends a local APK and staging policy, then looks for a route to the screen you name. It needs no journey file and no registered app.

```sh
sh examples/android/remote.sh HOST explore FILE.apk ENVIRONMENT POLICY.json ARGS...
```

With the hybrid sample's server and `quiet-hours` environment from above, preview the discovery first.

```sh
sh examples/android/remote.sh runner explore ./hybrid.apk quiet-hours examples/android/hybrid/policy.json \
  --may-tap "Browse spaces,Sign in to reserve,Allow and continue,Reserve this desk" \
  --visible "Reservation confirmed" --save-as my-route --plan
```

Check the build, labels, goal, routes and site in the output. To approve this discovery, repeat the command with the returned `stamp` in place of `--plan`.

```sh
sh examples/android/remote.sh runner explore ./hybrid.apk quiet-hours examples/android/hybrid/policy.json \
  --may-tap "Browse spaces,Sign in to reserve,Allow and continue,Reserve this desk" \
  --visible "Reservation confirmed" --save-as my-route --expect STAMP --allow-commit
```

`"status": "saved"` means that the route reached the goal and is stored on the runner. It is not a test result yet. Read its steps under `journey`, then review and approve a separate run on a fresh phone. This run has its own stamp.

```sh
sh examples/android/remote.sh runner qa verify --android my-route --plan
sh examples/android/remote.sh runner qa verify --android my-route --expect STAMP --allow-commit --background
sh examples/android/remote.sh runner fetch ID my-route.zip
```

- **You choose what it may tap.** `--may-tap` takes up to 12 exact labels, separated by commas. Each can be tapped once, in any order. A label that contains a comma cannot be listed.
- Name one result with `--visible TEXT` or `--visible-id ID`. You can add `--hint`, `--title`, `--max-steps` (6 by default, up to 12), `--save-as` and `--json`. Without `--save-as`, the route is only printed.
- Other options are refused, including `--model` and paths on the runner. Write `--may-tap="-1,+1"` if a value starts with a hyphen.
- Leave out `--allow-commit` if the plan says that no changes need approval.
- Both files are sent each time and checked as with `register`. A changed file or option makes the stamp stale. The transferred copies are removed afterward. A saved route keeps the runner's own copy.
- It exits 2 if it finds no route or refuses the request. Discovery runs in the foreground. If the connection is lost, check `qa android list` and `qa android cleanup --list` before you try again.

For a staging app that is already registered on the runner, no transfer is needed. Use `qa android explore NAME --agent` with the same options.

```sh
sh examples/android/remote.sh runner qa android explore quiet-hours --agent \
  --may-tap "Browse spaces,Sign in to reserve,Allow and continue,Reserve this desk" \
  --visible "Reservation confirmed" --save-as my-second-route --plan
```

For an offline app, `apk` is enough. See [offline discovery](android-exploration.md).

```sh
sh examples/android/remote.sh runner apk ./parcels.apk android explore --agent \
  --visible "Opened Parcel 02" --max-steps 3 --save-as second-parcel
```

## Staging sites and hosted runners

### Which machine is 127.0.0.1?

| Where | What it reaches |
| --- | --- |
| Environment URL, such as `http://127.0.0.1:4817` | The runner. A server on your Mac is not reachable there |
| App on the phone, `http://127.0.0.1:18766` | The Workbench gateway, which forwards only the routes in the policy |
| Your browser with `ui`, `http://127.0.0.1:4185` | The runner's web app through the SSH tunnel |

### Use your real staging site

1. Get approval from the owner of the staging system for these requests and for the synthetic data they create. Never point this at production.
2. Check that the runner itself can reach the site over HTTPS, including any VPN. Plain HTTP works only for a server on the runner.
3. Build a debuggable, signed test variant that uses `http://127.0.0.1:18766` as its base URL and [meets the WebView requirements](android-webview.md#prepare-the-apk). Native libraries must include x86_64, because the phone is x86_64 even if your Mac uses Apple Silicon.
4. For a journey that changes data, provide a cleanup endpoint and a JSON endpoint that confirms it. Both use the `X-QA-Run-Id` header to find the data of one run.
5. Add the environment with the narrowest paths that work. Turn on screenshots only if the screens contain synthetic data.

```sh
sh examples/android/remote.sh runner qa env add staging https://staging.example.com --screenshots \
  --commit-paths /api/orders,/api/test-release
sh examples/android/remote.sh runner register shop "./My App/app-debug.apk" \
  ./qa/journey.json staging ./qa/policy.json
```

Put no passwords, tokens or keys in the journey, the policy or the environment. Then preview, run and fetch as above.

### Use a hosted runner

The runner can also be a hosted Linux x86_64 server that you control. It needs `/dev/kvm`, so choose bare metal or a virtual machine with nested virtualization. An ARM server does not work. Open only SSH to it, and give it an alias in `~/.ssh/config` on your workstation.

```
Host runner
  HostName qa.example.com
  User qa
  IdentityFile ~/.ssh/id_ed25519
```

[Prepare it](#prepare-the-runner) and check `qa android doctor`. All commands stay the same. A staging site that is reachable only from your office or VPN must also be reachable from this server.

## Disconnect, stop and clean up

| Event | Effect |
| --- | --- |
| Ctrl-C in `ui`, or the runner notices a terminal hangup | A route search stops and the server waits for staging cleanup before it exits. Background runs already accepted continue |
| Lost connection during `fetch` | The run continues. Use `fetch` with the same ID again |
| Lost connection while starting a run | Check `qa verify --list` before starting another |
| `qa verify --stop ID` | Requests a stop. Collect the partial report with `fetch` |

It can take time for the runner to notice a disconnect. Foreground searches and verification stop on a terminal hangup. A command without a terminal can keep running. Reconnect and check `qa android list`, `qa verify --list` and `qa android cleanup --list` on the runner before retrying. [Review any pending cleanup](android-staging.md#read-the-result-and-recover-cleanup) first.

Start runs with `--background` if you plan to disconnect. Some hosts end all of an account's processes at logout (`KillUserProcesses=yes` in systemd). Keep a session open there or ask the administrator.

Each phone is discarded after its run. Reports and registered APKs stay on the runner until you use `qa verify --remove ID` and `qa android remove NAME`. Downloaded ZIPs are separate copies.

## Who can access what

- Use a runner whose local accounts you all trust. Loopback is not private to one account. Anyone who can log in to that machine or forward ports through it can open a running web app and use it. The same applies to accounts on your workstation while the tunnel is open.
- Do not use `-g`, `GatewayPorts`, `0.0.0.0`, a reverse tunnel or a public proxy for this port.
- Send only builds you trust, and use synthetic data. A valid signature does not prove who made an app. Screenshots can show everything the app displayed.
- The script turns off SSH agent and X11 forwarding. It stores no credentials and leaves host key checks to your SSH settings.

## Test the script

`node --test test/android-remote.test.ts` uses a fake `ssh` with a separate home folder. It also damages transfers on purpose. On a Linux host with KVM and private namespaces it also registers an APK, registers the hybrid sample's journey and policy, saves a discovered route, runs simulated phones and fetches a passing and a failing report. It uses no network, SDK or emulator.
