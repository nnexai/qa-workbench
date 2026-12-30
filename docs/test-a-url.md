# Test a URL

Use this to check a page or JSON endpoint that is not in Workbench yet. You get a permanent report and a saved test for later releases. No account, model or project setup is needed.

1. Open **Apps** and paste an address you are allowed to test.
2. Choose **Web page** or **JSON API**, then **Review test**. This reads local settings only and does not contact the site.
3. Check the exact address, conditions and names. Choose **Edit** to change the screen sizes, asset hosts, expected status or a required field.
4. If other apps share the same scheme, host and port, choose **Add to** for the right app or **New app** for a separate one. Check the start path and the number of saved tests to tell them apart.
5. Choose **Save and run**. The report opens while the check runs in the background. **Save only** keeps the test for later.

For a JSON API, a required field such as `/items/0/name` means the first item must exist and have a `name` field. An empty list or a missing `items` field fails the check. A present field can be null. To require a particular type or value, use **Add test → New API test** on the app.

To check the next release, open the site under **Apps** and choose **Run checks**, or use `qa verify --environment SITE --tests TEST`. See [deployments](deployments.md) for release jobs and [verification](verification.md) for exports.

## Another path on a saved site

For a site that starts at `/`, you can add `/delivery` as a web page and `/api/status` as a JSON API. They appear together on the site and can run in one report. Each test keeps its own address. A redirect to a different page cannot prove that the original page works.

A guest check on another path uses the site's language, time zone, allowed asset hosts and masking rules. It skips any readiness marker for the starting page. Accounts, models, scripts and approved POST paths stay out of these checks. Review the screen sizes and whether screenshots will be kept before saving.

For the same workflow in a terminal, use the saved site name and an exact path. The preview opens no page and saves nothing.

```sh
qa smoke shop --path /delivery --save delivery --plan
qa smoke shop --path /delivery --save delivery
qa verify --environment shop --tests delivery --plan
```

Specifying the site's own start path has the same effect as omitting `--path`. It keeps that page's readiness marker and any approved read-only POST paths. To check a separate address without attaching it to a site, use the full URL.

## What runs

| Choice | Requests | Checks |
| --- | --- | --- |
| Web page | One fresh guest browser visit at each selected size, 390 px and 1280 px by default | Readiness, layout, pointer targets, accessibility, a keyboard sample, browser errors and loading |
| JSON API, called **JSON endpoint** in the form | One guest GET without a browser, cookies or redirects | HTTP status, `application/json`, valid JSON or its type, and one optional field |

While a page is open, its own scripts can read from the same site. Submissions and other write requests are blocked, and so are pages on other hosts. A page with these checks passing can still have a broken sign-in, checkout or other journey. On the site, use **Add test → Build a journey** or **Test a requirement** for those.

Files from other hosts, such as fonts or scripts on a CDN, are blocked unless you list them under **Screenshots and asset hosts**. A page that requests a blocked file gets an inconclusive result, never a pass. Asset hosts allow GET and HEAD only.

A page with no visible link, button or field also stays inconclusive, because the pointer and keyboard samples have nothing to measure.

For a JSON endpoint with another media type, or for more conditions, open the saved site and choose [New API test](independent-checks.md).

## Check once from a terminal

These commands create a [single run](results.md) and no deployment report. Set `TARGET_URL` to an address you are authorized to test.

```sh
qa smoke "$TARGET_URL" --widths 390,1280 --no-screenshots
qa run "$TARGET_URL" --response --json
```

`smoke` runs the page checks above without a model and never activates a control. It saves screenshots locally unless you pass `--no-screenshots`. `run --response` sends one guest GET and expects HTTP 200.

Adding `--save NAME` to `smoke` keeps the test for that bare address. `qa verify --environment SITE` does not include it, even if the site has the same address. Register the site first and save the test for its name.

```sh
qa env add staging "$TARGET_URL"
qa smoke staging --save home-page
qa verify --environment staging --plan
```

In the app, a run of a pasted address offers **Save as environment** in its options menu. This keeps the address, widths and locale under a short name. Review blocked requests there before choosing which permissions to keep.

## Addresses

Enter the final address. A redirect to another host, or from HTTP to HTTPS, stops the check. Bare names use HTTPS, except for localhost.

Query strings, fragments, user names, passwords and path segments that look like tokens or email addresses are refused. The error never repeats what you typed, and nothing is saved. The token check is cautious and can refuse a harmless long identifier. For such a page, add the site under **Environment setup**.

## Names and existing sites

Suggested names are unique and can be edited. A name in use is refused with an alternative. Existing sites and tests are never overwritten.

If a saved site has exactly this address, you can choose it instead of a new site. The test is added as a guest check with models off. The site's settings, permissions and sign-ins stay as they are. A page check cannot reuse a site that allows read-only POST requests. A new site starts without permissions from any other site.

## If something goes wrong

- **The setup changed.** Nothing is saved. Review the test again.
- **The test could not be saved.** The new site is withdrawn, so no empty site is left behind. If Workbench itself stops at that moment, a site without a test can remain. Enter the address again and choose that site.
- **The check did not start.** The saved test stays. Choose **Run saved test**, or open the site later. This happens when another run is in progress.
- **The reply was lost.** Workbench looks for the saved test and its report before offering another attempt. It does not repeat the save or the run. After a page reload, enter the same address. The review links to matching saved tests.
