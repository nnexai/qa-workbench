# Quiet Hours with a separate sign-in site

This variant of the [sample](README.md) runs sign-in on its own HTTPS origin. Use it to check that a staged journey can leave the primary site, sign in at an issuer and come back. All data is synthetic and both servers listen on 127.0.0.1 only.

| | Primary site | Issuer |
| --- | --- | --- |
| In the app | `http://127.0.0.1:18766` | `http://127.0.0.1:18767` |
| On the runner | HTTP, free port | HTTPS, free port |
| Routes | `/catalog`, `/callback`, `/reserve`, `/reservation` | `/authorize` (GET and POST), `/token`, `/jwks` |
| Workbench only | `/state`, `/release` | None |
| Receives the run ID | Yes | No |
| Receives the access token | Yes | No, it only issues it |

## Run it

The test starts both servers, creates the certificate and registers the app in a temporary workspace. It needs `openssl` and Chrome or Chromium.

```sh
node --test test/android-hybrid-origins.test.ts
```

This sends the pages through the real gateway in a local browser. It does not run the Java code. For the real app on a [local emulator](../../../docs/android-native.md), set `JAVA_HOME` to JDK 21, build the two-site APK and run the same file. On a Mac, export `QA_ANDROID_BACKEND=macos-hvf` and add `--native` after `--two-sites`.

```sh
sample=$(mktemp -d)
bash examples/android/hybrid/build.sh "$sample/two-sites.apk" --two-sites
QA_TEST_TWO_SITES_APK="$sample/two-sites.apk" node --test test/android-hybrid-origins.test.ts
```

`--two-sites` changes one constant in a temporary copy of `Sandbox.java`. Without it, the build is the one-site sample. The two builds share a package name, and a one-site APK fails this test because the primary site has no sign-in routes.

## What a pass shows

- The issuer received exactly its four requests over verified TLS, and the primary site received none of them.
- The issuer refuses a run ID, a cookie or an `Authorization` header, so none reached it.
- The 303 from the issuer led to `/callback` on the primary site. The app checked state, nonce, PKCE, the RS256 signature and the exact issuer.
- The primary site confirmed one reservation, and its release was verified.
- On a real emulator, the evidence bundle also passes its audit.

## How it fits together

[two-sites.ts](two-sites.ts) adds the issuer's `origin` to the sign-in routes of [policy.json](policy.json) and `"origin": 1` to the sign-in steps of [journey.json](journey.json). The environment lists the issuer in `commitOrigins`. Its `agentCommitPaths` cover `/reserve` and `/release` only.

The app checks the issuer's exact identifier. The issuer sends its 303 back to the same `http://127.0.0.1:18766/callback` address that the app passed as `redirect_uri`. The gateway checks this destination against the primary site's reviewed routes and query keys. The consent page also allows the primary origin in its `form-action` policy.

The certificate is valid for one day and cannot sign others. Only the test's child processes read it through [`NODE_EXTRA_CA_CERTS`](https://nodejs.org/api/cli.html#node_extra_ca_certsfile). Nothing is installed, and the test deletes the certificate and its key.

## Limits

- One pair of servers serves one run. The issuer has no run ID, so it shares that run's memory with the primary site. A real issuer needs its own expiry for unused codes and tokens.
- TLS is between Workbench and the issuer. The app uses plain HTTP to the gateway inside the phone.
- The consent page is a fixture. Passwords, MFA, cookies and external browser sign-in are not covered.
