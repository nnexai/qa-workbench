# Suggest checks from an API response

**Suggest checks** reads one JSON response and proposes rules for its structure. Use it to start a repeatable API test without typing every field. It uses no model and no account.

## Add suggested checks

1. Open **Runs → Test a deployment**, choose a website and select **Add test → New API test**.
2. Choose an endpoint. Use **Add endpoint** first if it is not registered.
3. Select **Suggest checks**. Workbench sends one guest GET to that endpoint. Opening the form or changing the endpoint sends nothing.
4. Review each rule and its evidence. Clear the ones you do not want to enforce, or choose **Discard suggestions**.
5. Select **Add checks**. The rules appear below your existing checks. Edit or remove them like any other check.
6. Choose **Preview test**, then save or run it as usual.

Your expected status and existing checks stay as they are. Nothing is saved until you select **Save test**. Later runs read the endpoint again and apply the saved rules.

## What it suggests

| Observed | Suggested rule |
| --- | --- |
| `application/json` | The response keeps this media type. |
| A field with a value | The field has the same JSON type. |
| A field that is null | The field is present. Its type is unknown. This starts cleared. |
| A list whose items share a type | Every item has that type. |
| A field in every list item | Every item has the field, with the same type if all items agree. |
| A list field that is sometimes null | Every item has the field. The type is left open. |

Numbers are suggested as `number`, even if every value was whole. Choose `integer` in the added check if fractions must fail. Rules based on a one-item list start cleared.

Suggestions never use observed values, list lengths, response times or sizes as expectations. Add those checks yourself if they are requirements.

## What one response cannot show

A response shows what the API returned once. It does not prove that a field is required or that a type is correct. Check suggestions against the API's intended behavior.

- A field missing from some items may be optional, so it is not suggested.
- An empty list says nothing about its items. If a list is empty in a later run, its item checks stay unverified and the test does not pass.
- Lists inside list items are checked as lists. Their own items are not checked.
- Workbench inspects four levels of fields, or three inside list items, and shows up to 20 field suggestions plus the media type. **Not covered** lists what was left out.
- A test can hold 39 response checks. Clear suggestions if they do not fit.

## Privacy

The response stays in the local server's memory while it is inspected. It is not saved, logged or sent to the web interface. The interface receives the HTTP status, field names, types and item counts.

Names that look private, such as `accessToken` or `email`, are hidden and counted. So are generated names and keys that may be IDs or people's names. This screening relies on naming and structure. It can hide a harmless field, and it can miss a private one. Review the names before you add checks, because saved tests and reports include them.

## If no suggestions appear

The endpoint must return JSON with a status from 200 to 299 within eight seconds. The response can be up to 1 MiB. Redirects are not followed.

If the endpoint's address or settings change before the read, no request is sent. If they change during the read, the response is discarded. If they change while you review, no checks are added. Select **Suggest checks** again.
