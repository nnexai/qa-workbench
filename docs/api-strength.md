# Check that an API test can fail

Would a passing API test notice if the response changed? **Check reliability** reads the endpoint once, changes that response in memory and applies the test's own checks to each copy. It is the API counterpart to [faults in project tests](verification.md#check-that-the-tests-can-fail).

The site receives one guest GET and never sees a change. The saved test, its results and your settings stay as they are.

## Try it

1. In **Runs → Test a deployment**, choose a website.
2. Select **Check reliability** beside a saved API test. Opening the page does not contact the site.
3. Review the endpoint and the changes, then select **Read once and try changes**.
4. Under **Checks to add**, choose the rules your API must follow.
5. Select **Open a copy**, preview it and save it under a new name.

In a terminal, preview the scope and pass its stamp back.

```sh
qa api-strength service-status --plan
qa api-strength service-status --expect STAMP --brief
qa api-strength service-status --expect STAMP --out stronger.json
qa run --file stronger.json --save service-status-2
```

Each command with `--expect` sends one GET. The stamp covers the saved test, its endpoint and the site settings. If any of them changed, nothing is read. If they change during the read, the response is discarded.

## Read the result

Changes are judged with the same comparisons and verdict rules as a run.

| Result | What the test would do |
| --- | --- |
| Caught | Fail. A check contradicts the changed response. |
| Inconclusive | End without a pass. No check proves a failure. |
| Missed | Still pass. |

| `finding` | Meaning | Exit |
| --- | --- | --- |
| `noticed` | No change was missed. Some may be inconclusive. | 0 |
| `gaps` | At least one change was missed. | 3 |
| `failing` | The test fails on the current response. No changes were tried. | 1 |
| `unconfirmed` | The test is inconclusive on the current response. No changes were tried. | 2 |

An ineligible test, a failed read or a stale stamp also exits 2. Stopping exits 130.

## What is changed

- **The whole response.** An error message, a web page or null replaces the data with the same status. The server returns HTTP 500. The status changes to another success code. The data is declared as `text/plain`.
- **The main list.** It is missing, null or empty. If the test names no list, this is the one nearest the top of the document, then the longest.
- **Each field the test names.** It is missing, null or has another type. In a list, this applies to every item. One more change removes the field from the last item only.

A check on `/items/0/name` names the `name` field of the whole list. This is how a test that reads only the first item shows up as a gap. Up to 24 lists and fields are changed. A field that is already null in some items is not changed to null.

**Fields outside this test** lists other fields whose removal would go unnoticed. They are not counted. A test does not need to cover every field.

The same test and response always give the same changes in the same order.

## Use the suggestions

Every suggested check passes on the current response and was tested against the changes. Checks that make the test fail on the most missed changes come first. A second group is optional. Those checks turn an inconclusive result into a failure.

An empty list can be a valid response. The check for it starts cleared in the browser and is left out of `--out`. Add it only if an empty list is wrong.

`--out` writes a new request file and never replaces one. Review it with `qa plan --file` first.

## Eligible tests

The test must be saved for a configured website and ready to run. It must read one JSON endpoint as a guest and expect a 200–299 status. Tests with a browser, an account, a model, a submission, several endpoints or saved test data are refused. So are stale tests and withdrawn expectations. The endpoint's address must not contain a query string.

## What it cannot show

- One response shows what the API returned, not what it must return. Optional fields can look required.
- Different values, order, response time and size are not tried. A type check does not notice a wrong price.
- Time and size limits keep their measured values, so they never count as noticing a change.
- No missed changes means none of these examples would pass. Other regressions still can.

## Privacy

The response stays in memory and is not saved, printed or sent to the browser. Results contain the HTTP status, your own checks and field names. Names that look private, generated or like lookup keys are hidden and counted, using the same rules as [suggested checks](suggested-checks.md#privacy). A field your test already names is shown.
