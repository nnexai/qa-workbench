# Test a hybrid APK against staging

Start with a **signed test build whose endpoints you can configure**. Workbench installs it on a fresh Android emulator, runs native and WebView steps, checks the backend independently and releases the test data. Use the same [local emulator workflow on Linux or Apple Silicon](android-native.md). A repository checkout of the app is unnecessary.

To try the whole flow with a disposable backend, follow [Quiet Hours](../examples/android/hybrid/README.md). It includes a real native Android app, a WebView, a sandbox authorization service and a single desk to reserve. The [journey](../examples/android/hybrid/journey.json) and [policy](../examples/android/hybrid/policy.json) are ready to use.

## Decide what the app needs

| Need | Setup |
| --- | --- |
| Local state and native screens | [Offline journey](android-driver.md) or [exploration and replay](android-exploration.md). No network setup. |
| A public JSON response | [Guest bridge](android-driver.md#read-a-deployed-json-endpoint). The app can read one endpoint. |
| HTML, more than one API route, sandbox sign-in, a reversible change | Register a staging policy and an environment. Review a new plan for each run. |

Staging runs on a phone with its virtual radios disabled and its network adapter disconnected. The Linux backend adds a private network namespace. A dedicated ADB server reverses the device’s loopback ports to private Unix sockets on both hosts. The runner sends approved requests to the configured origins. This gateway needs no general-purpose proxy or host TCP listener. The runner does not use a developer’s ADB server. Workbench never installs a CA or intercepts production TLS. Android's [emulator proxy documentation](https://developer.android.com/studio/run/emulator-networking-proxy) explains why a transparent HTTPS tunnel would not provide the method and path checks this mode needs.

### Private HTTPS certificates

If staging uses a private certificate authority, start the Workbench server or CLI with [Node's `NODE_EXTRA_CA_CERTS`](https://nodejs.org/api/cli.html#node_extra_ca_certsfile) pointing to your trusted public CA certificates in PEM format. Node reads the file at startup. Keep it available for background jobs. The file stays on the runner. For example, start the private web app with `NODE_EXTRA_CA_CERTS=/path/to/staging-ca.pem qa ui`.

The [two-site sample](../examples/android/hybrid/two-sites.md) tests a separate HTTPS sign-in service, a consent redirect back to the app and the final reservation. It includes a test for a runner that lacks the required certificate.

## Configure the app and service

1. Give the app a test-only API base of `http://127.0.0.1:18766`. Keep paths relative to that base. See the sample's [loopback network configuration](../examples/android/hybrid/res/xml/network.xml) and Android's [network security configuration](https://developer.android.com/privacy-and-security/security-config). Leave the shipping build unchanged.
2. To inspect the DOM, use a debuggable APK with [WebView debugging enabled](https://developer.android.com/develop/ui/views/layout/webapps/debug-chrome-devtools) in its main process. Use stable IDs and exact paths for [WebView steps](android-webview.md). Ordinary native steps still work without debugging.
3. On the primary site, scope test data by the `X-QA-Run-Id` header added by Workbench. Each journey gets a new random UUID. The header correlates test data. It grants no privileges. Isolate the service and use a synthetic tenant with no real orders, payments, accounts or messages.
4. For a stateful check, implement a JSON state read and an **idempotent cleanup POST** on the primary site. The POST has an empty body. Release only this run's test data, including partial work. Reject late commits for a released run. Keep a server-side expiry as a fallback if the workstation loses power or connectivity.

### Example for your own service

Say your app loads `/catalog`, submits a reservation with the JSON body `{"item":"desk"}`, then displays a native confirmation. On the runner, register the environment once. For an existing environment, review its current grants before editing them.

```sh
qa env add desk https://staging.example.com --commit-paths /reserve,/test/release
```

Save the following as `routes.json`. This example assumes a self-contained HTML page. List each additional resource the WebView needs, including a favicon if it requests one.

```json
{
  "format": "qa.android.staging/v1",
  "routes": [
    { "method": "GET", "path": "/catalog" },
    { "method": "POST", "path": "/reserve", "body": "json", "fields": ["item"] }
  ],
  "verify": { "path": "/test/state", "pointer": "/reservations", "equals": 1 },
  "cleanup": {
    "path": "/test/release",
    "verify": { "path": "/test/state", "pointer": "/reservations", "equals": 0 }
  }
}
```

You can now [find a route](android-exploration.md#find-a-route-on-staging) with just the APK, the policy, a native goal and a list of allowed taps. For this example the labels might be **Browse spaces** and **Reserve this desk**, with **Reservation confirmed** as the goal. After discovery, review the steps and run the saved journey independently.

To supply your own steps, pair the policy with a journey for your package and controls. Save it as `journey.json`.

```json
{
  "title": "Reserve a desk and check the confirmation",
  "package": "org.example.desks",
  "steps": [
    { "action": "tap", "id": "browse" },
    { "action": "webVisible", "path": "/catalog", "id": "item", "label": "Window desk" },
    { "action": "webTap", "path": "/catalog", "id": "reserve", "label": "Reserve this desk" },
    { "action": "visible", "label": "Reservation confirmed" }
  ]
}
```

```sh
qa android add reserve --apk desk.apk --journey journey.json --environment desk --staging routes.json
qa verify --android reserve --plan
```

Check the APK digest, steps, destinations, methods, request limits, screenshots and cleanup. Use **Apps → Android apps** to review and start the check, or run these commands with the returned stamp and job ID.

```sh
qa verify --android reserve --expect STAMP --allow-commit --background
qa verify --result ID --wait --out desk-proof.zip --include evidence --junit desk.xml
qa verify --audit desk-proof.zip
```

On a private server with [APK imports enabled](android-driver.md#add-an-app-in-the-web-app), you can also use **Apps → Add an Android app**. Under **First test** choose **Use a journey file**, attach the APK and both JSON files, and select the existing environment. Compare the digest, steps and staging access before choosing **Save app**. The browser cannot change the site permissions.

Saving and previewing grant no permission to make changes. A run that needs submission approval must carry both the current stamp and `--allow-commit`. For a [release suite](release-suites.md), review all changes in that suite. Repeats and saved requests never inherit this approval. Replacing an APK retains its policy unless you explicitly change it. To switch to offline, supply `--offline` with an offline-compatible journey.

## What the policy permits

The environment is the outer limit. The policy narrows it to a fixed set of methods and paths. Use `qa android staging --schema` and `qa android --schema` to inspect the two file formats. Keep every field public. Never put tokens, sample credentials or per-user identifiers in names, routes, steps or titles.

| Destination or action | Environment grant |
| --- | --- |
| Primary GET | The origin of `url` and an explicit GET in the policy |
| Primary read-only POST | `readPaths` via `--read-paths`. Use only for genuinely read-only calls. |
| Primary POST that changes state | `agentWritePaths` or `agentCommitPaths` via `--write-paths` or `--commit-paths`. Either takes precedence over a read permission. Requires approval and cleanup. |
| Secondary GET without a bearer header | The site is in `resources` via `--resources`, or approved separately in `commitOrigins`. |
| Secondary POST or authenticated GET | An exact HTTPS `commitOrigins` entry via `--commit-origins` and per-run approval. A POST also requires cleanup on the primary site. |
| Verification and cleanup | Workbench makes the specified GETs on the primary site. The cleanup POST needs an interaction or submission grant. Only Workbench may call that POST. |

- Use HTTPS. HTTP is accepted only for localhost or an explicit loopback service on the runner. The device sees one local port per origin. The first is 18766 for the primary site. Up to four more are assigned in order of first appearance of additional `origin` values. Read the mapping in the preview. Only the primary service receives the run ID.
- An environment grant ending in `/` covers its subtree, except the literal root. A policy path is always exact. No wildcards, path parameters, encoded path segments or query values appear in it.
- `query` names allowed query keys. A key may appear at most once. A POST with `body` set to `form` or `json` must supply exactly the keys in `fields`. JSON values must be strings, finite numbers or booleans. Workbench rebuilds requests and accepts no cookie jar. A route with `bearer: true` may carry the app's own synthetic Bearer header.
- Each route is required once and limited to one request by default. Change `limit` up to 64 and use `required: false` for optional assets. Up to 40 routes, 128 requests, eight in flight, 64 KiB per request body, 2 MiB per response and 16 MiB of responses per journey. Use small uncompressed responses. Unsupported traffic or an undelivered response prevents a pass.
- To test a rejected action, put an exact `expectStatus` on its route. Use an integer in 200–299 or 400–499. For example, `"expectStatus": 409` on `POST /reserve` means every call must return 409. The app receives the status and bounded response body. Check the visible refusal and use `verify` to confirm that the resource was never created. An unexpected 200 will also prevent a pass. Approval and cleanup still apply.
- A redirect must lead to another permitted route. Workbench rewrites its destination to the corresponding device port. Redirected POSTs and requests with credentials cannot carry them to a different origin. Absolute URLs in HTML, JavaScript and JSON are left alone.
- `verify` and `cleanup.verify` require a JSON response with HTTP 200. `pointer` selects an existing value by a slash-separated path of simple field names or array positions. `equals` is an integer or boolean. The expected value and comparison result are retained. The response body is discarded.

### Sign-in limits

For a separate issuer, register the exact test callback, such as `http://127.0.0.1:18766/callback`. List its GET route and query keys on the primary site. Workbench accepts a redirect to this assigned phone address or to the reviewed staging origin. It checks the destination again when the phone follows it. See the [two-site policy and journey](../examples/android/hybrid/two-sites.ts).

The sample uses a synthetic authorization-code exchange with PKCE, state, a nonce and a signed ID token verified in the APK. Its embedded consent page is a sandbox fixture. Use a staging issuer that understands the reviewed test endpoints and callbacks. An unmodified app with hard-coded production URLs, third-party cookie-based SSO, interaction in another app's Custom Tab, device attestation, a physical security key or real MFA is outside this setup. Production native OAuth uses an external user-agent as specified in [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html).

## Read the result and recover cleanup

If **Find a route** stops with unconfirmed cleanup, choose **Review cleanup** in the search result. Check the run ID and destination, then approve **Send cleanup**. Workbench checks the backend again without repeating the search. Even after a successful cleanup the original search stays unverified. If you have closed the result, look under **Android apps** for that run ID.

When a request fails, **First staging problem** explains the first obstacle Workbench observed, including the reviewed route and HTTP status when available. Start with that problem, then check the service logs for this run ID. Unlisted URLs, submitted values, credentials and response bodies stay out of the report. With parallel requests, the first failure may come from a later request.

Without an exact status, the gateway delivers 2xx responses and the reviewed redirects above. Unexpected HTTP responses prevent a pass. Browser cross-origin API calls that require CORS are unsupported. Use a same-origin API for page scripts. Separate reviewed origins can serve page navigations and native requests.

In **Results**, open the Android report. Check the step that stopped, the delivery counts, backend assertion and cleanup separately. Workbench runs the backend assertion only after the phone and required requests succeed. A wrong backend result fails even if the screen looked correct. A missing check or refused delivery cannot produce a pass. The receipt contains the policy, counts and outcomes. It omits request values, response bodies and credentials.

Screenshots are off by default. To retain them, use synthetic-only screens, enable screenshots in the environment and set `"screenshots": true` in the policy. Environment masks that work in the browser cannot redact an Android screen. Workbench therefore rejects this option when masks are present. Review any images before sharing them.

After traffic starts, cleanup also runs on a failed step, cancellation or driver error. A successful response alone is insufficient. Workbench must confirm the cleanup assertion. If the check cannot be confirmed, open **Review cleanup** in the report or **Apps**. The terminal equivalent uses the *staging run ID*, which can differ from the report ID.

```sh
qa android cleanup --list
qa android cleanup RUN_ID --plan
qa android cleanup RUN_ID --expect STAMP --allow-commit
```

Recovery resends only the recorded cleanup POST and verification GET. It does not replay the journey or promote the old result to a pass. If the site or cleanup grant has changed, verify the original destination and permission before retrying. If the record is unavailable, check the backend directly before repeating a stateful run.
