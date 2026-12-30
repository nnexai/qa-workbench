# Quiet Hours, a hybrid Android sample

A small app that crosses between native screens and a web view. It shows networked staging with synthetic data only.

1. The native start screen opens `/catalog` in a debuggable web view.
2. The page asks the app to sign in. The app opens `/authorize` with a new state, nonce and PKCE S256 challenge.
3. After consent, the app checks the state in `/callback` and exchanges the code. It verifies the signed ID token (RS256, issuer, audience, nonce and times).
4. The page asks for the access token, reserves the desk and reports the reservation to the app.
5. The app reads the reservation from the server itself. Only then does it show **Reservation confirmed**.

The sign-in follows the authorization code flow for one invented person. It is not a certified OpenID provider and has no password. A production app should sign in through the system browser, not a web view.

## Run it

Set `JAVA_HOME` to JDK 21. Start the server in one terminal from the Workbench checkout. It listens on 127.0.0.1 only, keeps its state in memory and prints its address.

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

## What the policy allows

The app always calls `http://127.0.0.1:18766` inside the phone. The gateway forwards the routes in [policy.json](policy.json) to the server and adds `X-QA-Run-Id`. Each route is allowed once, except `/catalog`, which loads before and after sign-in. A second attempt in the same run is therefore refused.

`GET /state` and `POST /release` are for Workbench only. The state is `{"reservations":1,"clean":false}` after a reservation and `{"reservations":0,"clean":true}` after release. Release can be repeated, affects one run and makes the server refuse later work for that run.

## The bridge

[Bridge.java](Bridge.java) uses Android's `WebMessagePort`. The page's end is delivered only to a main document of the exact sandbox origin. No Java object is exposed to JavaScript. The page can send `sign-in`, `reserve` and `reserved`. Tokens stay in memory and are never logged or put in the page.

## Check it without a phone

```sh
node --test test/android-hybrid-example.test.ts
```

This runs the server through the real staging gateway and the pages in a local Chromium. It does not run the Java code.
