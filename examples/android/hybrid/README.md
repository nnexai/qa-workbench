# Quiet Hours, a hybrid Android sample

A small app that crosses between native screens and a web view. It shows networked staging with synthetic data only.

1. The native start screen opens `/catalog` in a debuggable web view.
2. The page asks the app to sign in. The app opens `/authorize` with a new state, nonce and PKCE S256 challenge.
3. After consent, the app checks the state in `/callback` and exchanges the code. It verifies the signed ID token (RS256, issuer, audience, nonce and times).
4. The page asks for the access token, reserves the desk and reports the reservation to the app.
5. The app reads the reservation from the server itself. Only then does it show **Reservation confirmed**.

The sign-in follows the authorization code flow for one invented person. The fixture has no password and provides only the endpoints the sample needs. Production apps should use an external browser for sign-in as described in [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html). See the [staging guide](../../../docs/android-staging.md) to adapt your own test build.

## Run it

Set `JAVA_HOME` to JDK 21. On an [Apple Silicon Mac](../../../docs/android-native.md), export `QA_ANDROID_BACKEND=macos-hvf` and append `--native` to the sample build command in the second terminal. Start the server in one terminal from the Workbench checkout. It listens on 127.0.0.1 only, keeps its state in memory and prints its address.

```sh
node examples/android/hybrid/server.ts --port 4817
```

In another terminal, build the app and register both.

```sh
sample=$(mktemp -d)
bash examples/android/hybrid/build.sh "$sample/hybrid.apk"
qa env add quiet-hours http://127.0.0.1:4817 --screenshots \
  --commit-paths /authorize,/token,/reserve,/release
qa android add quiet-hours --apk "$sample/hybrid.apk" --environment quiet-hours \
  --journey examples/android/hybrid/journey.json --staging examples/android/hybrid/policy.json
qa verify --android quiet-hours --plan
qa verify --android quiet-hours --expect STAMP --allow-commit
```

Replace `STAMP` with the `stamp` from the preview. The journey needs a Workbench version with the `webVisible` and `webTap` actions.

## Try a goal instead of supplying the steps

After building the APK and creating the environment, open **Apps → Add an Android app** on a private host with APK imports enabled. Choose your APK, **First test → Find a route**, [policy.json](policy.json) and the **quiet-hours** environment. Set the goal to **Reservation confirmed**. Allow **Reserve this desk**, **Browse spaces**, **Allow and continue** and **Sign in to reserve**, one per line. Workbench chooses the order from the controls it finds. See the [complete browser and CLI walk-through](../../../docs/android-exploration.md#find-a-route-on-staging).

Use a new name. After the search, review the route and start it on a fresh phone. This short test checks the final confirmation, the requests, the backend and cleanup. The supplied 11-step journey also checks intermediate screens such as the exact desk and time.

## Separate sign-in service

Use the [two-site build](two-sites.md) to test a separate HTTPS issuer. The consent page, authorization request, token exchange and signing keys move to a second site. The app returns to the original site for its callback, desk and reservation.

## What the policy allows

The app always calls `http://127.0.0.1:18766` inside the phone. The gateway forwards the routes in [policy.json](policy.json) to the server and adds `X-QA-Run-Id`. Each route is allowed once, except `/catalog`, which loads before and after sign-in. A second attempt in the same run is therefore refused.

`GET /state` and `POST /release` are for Workbench only. The state is `{"reservations":1,"clean":false}` after a reservation and `{"reservations":0,"clean":true}` after release. Release can be repeated, affects one run and makes the server refuse later work for that run.

## The bridge

[Bridge.java](Bridge.java) uses Android's `WebMessagePort`. The page's end is delivered only to a main document of the exact sandbox origin. No Java object is exposed to JavaScript. The page can send `sign-in`, `reserve` and `reserved`. Tokens stay in memory and are never logged or put in the page.

## Test a rejected reservation

Start the server with `--desk-taken` to return HTTP 409 for a valid reservation request. The app should show **Someone else reserved this desk.** in the catalog. For a separate copy of the test, make these changes.

1. In the policy, set `"expectStatus": 409` on `POST /reserve`, remove the `GET /reservation` route and set `verify.equals` to 0. Keep the cleanup check.
2. In the journey, replace the two steps after **Reserve this desk** with the following step.

```json
{ "action": "webVisible", "path": "/catalog", "id": "status", "label": "Someone else reserved this desk." }
```

Register the two new files under a different journey name. Review the plan before starting it. A pass requires the right status, the visible explanation, zero reservations and confirmed cleanup.

## Check it without a phone

```sh
node --test test/android-hybrid-example.test.ts
```

This runs the server through the real staging gateway and the pages in a local Chromium. It does not run the Java code.

## Run the regression tests on an emulator

After building the sample, run the following command. It starts its own temporary server and isolated workspace. No saved environment or running service is needed.

```sh
QA_TEST_HYBRID_APK="$sample/hybrid.apk" node --test test/android-hybrid-kvm.test.ts
```

The first journey signs in, reserves the desk and confirms the result on the backend. The second deliberately expects the wrong confirmation after reserving the desk. The third checks a rejected reservation. The fourth uploads the APK without a journey file, discovers a route from a goal and verifies it on a separate emulator. All four inspect the evidence ZIP and independently check that no reservation remains.
