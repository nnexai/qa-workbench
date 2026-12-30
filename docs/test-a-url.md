# Test a URL

Use this to check a page or JSON endpoint that is not in Workbench yet. You get a permanent report and a saved test for later releases. No account, model or project setup is needed.

1. Open **Runs → Test a deployment → Test a URL**. An empty library links there too.
2. Enter an address you are allowed to test. Choose **Web page** or **JSON endpoint**.
3. Choose **Review test**. Check the exact address, screen sizes, conditions and names. This step reads local settings only and does not contact the site.
4. Choose **Save and run**. The report opens while the check runs in the background. **Save only** keeps the test for later.

To check the next release, open the site under **Test a deployment** and choose **Run checks**, or use `qa verify --environment SITE --tests TEST`. See [deployments](deployments.md) for release jobs and [verification](verification.md) for exports.

## What runs

| Choice | Requests | Checks |
| --- | --- | --- |
| Web page | One fresh guest browser visit at each selected size, 390 px and 1280 px by default | Readiness, layout, pointer targets, accessibility, a keyboard sample, browser errors and loading |
| JSON endpoint | One guest GET without a browser, cookies or redirects | HTTP status, `application/json`, valid JSON or its type, and one optional field |

While a page is open, its own scripts can read from the same site. Submissions and other write requests are blocked, and so are pages on other hosts. A page with these checks passing can still have a broken sign-in, checkout or other journey. Use **Add test → New web test** on the site for those.

Files from other hosts, such as fonts or scripts on a CDN, are blocked unless you list them under **Screenshots and asset hosts**. A page that requests a blocked file gets an inconclusive result, never a pass. Asset hosts allow GET and HEAD only.

For a JSON endpoint with another media type, or for more conditions, open the saved site and choose [New API test](independent-checks.md).

## Addresses

Enter the final address. A redirect to another host, or from HTTP to HTTPS, stops the check. Bare names use HTTPS, except for localhost.

Query strings, fragments, user names, passwords and path segments that look like tokens or email addresses are refused. The error never repeats what you typed, and nothing is saved. The token check is cautious and can refuse a harmless long identifier. For such a page, add the site under **Environments**.

## Names and existing sites

Suggested names are unique and can be edited. A name in use is refused with an alternative. Existing sites and tests are never overwritten.

If a saved site has exactly this address, you can choose it instead of a new site. The test is added as a guest check with models off. The site's settings, permissions and sign-ins stay as they are. A page check cannot reuse a site that allows read-only POST requests. A new site starts without permissions from any other site.

## If something goes wrong

- **The setup changed.** Nothing is saved. Review the test again.
- **The test could not be saved.** The new site is withdrawn, so no empty site is left behind. If Workbench itself stops at that moment, a site without a test can remain. Enter the address again and choose that site.
- **The check did not start.** The saved test stays. Choose **Run saved test**, or open the site later. This happens when another run is in progress.
- **The reply was lost.** Workbench looks for the saved test and its report before offering another attempt. It does not repeat the save or the run. After a page reload, enter the same address. The review links to matching saved tests.
