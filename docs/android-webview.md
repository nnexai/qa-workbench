# Android WebView steps

An Android staging journey can check and tap elements in the tested app's own WebView. `webVisible` and `webTap` mix freely with native steps, and a `webVisible` check can finish the journey.

```json
[
  { "action": "tap", "label": "Open catalog" },
  { "action": "webVisible", "id": "title", "path": "/catalog", "label": "Our catalog" },
  { "action": "webTap", "id": "buy", "path": "/catalog" },
  { "action": "webVisible", "id": "result", "path": "/orders", "timeoutMs": 20000 }
]
```

| Field | Value |
| --- | --- |
| `id` | Required. HTML `id`: a letter, then letters, digits, `_` or `-`, up to 128 characters. |
| `path` | Required. Exact page path, such as `/catalog`. Leave out the query and fragment. The driver ignores both. |
| `origin` | Position in the reviewed staging origins, 0 to 4. The default, 0, is the environment's own site. The phone sees it at `http://127.0.0.1:18766` plus this number. |
| `label` | The element's whole rendered text. Runs of whitespace count as one space. For an input button, its value. |
| `title` | The step's name in the report. |
| `timeoutMs` | 500 to 30000. The default is 12000. |

Each origin and path must match a `GET` or `POST` route in the staging policy. Otherwise registration stops. Offline journeys, guest JSON journeys and the offline editor do not accept these steps.

## Prepare the APK

- Use a debuggable build and call `WebView.setWebContentsDebuggingEnabled(true)`.
- Load the page in the app's main process.
- Permit cleartext traffic to `127.0.0.1`.
- Add every path the page requests to the policy. A WebView may also ask for `/favicon.ico`. Add an optional route or use `<link rel="icon" href="data:,">`.

## What a step does

The active window must belong to the tested app and show a WebView. The driver connects to that app's main process and looks for exactly one visible WebView on the approved origin and path. ADB carries this debugging connection over a Unix socket in a temporary private folder, so the WebView gets no TCP port on the host. The forward and folder are removed after each attempt. The driver waits for the page to finish loading, then looks for exactly one element with the ID. If the element is off screen or covered, the driver scrolls it into view.

`webTap` reads everything twice and sends one ordinary Android touch if both readings agree. It never repeats a touch.

The tap passes only if the page's debugging connection reports that a trusted touch started on that element, while its ID was still unique and the page still on the expected path. The report is sent as the touch starts, so a tap that then leaves the page or closes the WebView still counts. A lost connection, a navigation or a closed WebView without that report is inconclusive. Page scripts cannot see or imitate the report.

| Result | Reasons |
| --- | --- |
| Failed | On a readable page, the path differs or the element is missing, hidden, covered, disabled or has another label. Another app is in front. |
| Inconclusive | No debuggable WebView, an unapproved origin, a duplicate ID or page, a page still loading, a moving element, an open permission prompt, or an unconfirmed touch. |

A tap is refused on text fields, file inputs, selects and editable content. It is also refused on links and forms that lead outside the staging origins, including `intent:` and other app links. Buttons, checkboxes and radio buttons are allowed. To return to a native screen, use a button that calls the app.

## Limits

- Elements inside iframes and shadow roots cannot be selected.
- A script can still start its own navigation. The phone has no route beyond the staging gateway, and the next web step checks the page again.
- A confirmed tap means the touch reached the control, not that the app acted on it. Follow it with a check of the result.
- A page that handles `pointerdown` on `window` first and stops it, or changes the control or path there, makes the tap inconclusive.
- A native view drawn over the WebView in the same window is not detected by `webVisible`. A `webTap` through it is inconclusive because the touch does not arrive.

`test/android-webview.test.ts` runs the device scripts against real Chromium pages with a simulated phone. It does not cover Android's WebView, ADB or the inspector.
