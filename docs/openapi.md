# Import API tests from OpenAPI

Turn the public GET operations in a local OpenAPI document into saved API tests for one registered website. Each test checks the documented status, media type and required response fields. The import reads your file and the local workspace. It never contacts the website and uses no model. You can import in the app or in a terminal. Both use the same rules and create the same tests.

## Import in the app

1. Open **Apps**, choose the website, then **Add test → New API test → Import from OpenAPI**.
2. Choose a JSON file of up to 2 MiB. If the API lives under a prefix, enter it as the base path. Servers in the document are ignored.
3. Select the endpoints you know are safe to read. Nothing is selected for you. **GET endpoints left out** gives the reason for each one that cannot be imported.
4. Choose **Preview tests** and review every check and its limits. Then save.
5. The website's page opens with only these tests selected. Choose **Run checks** when you are ready. This sends the first requests.

The browser passes the file to the local app, which reads it in memory and keeps no copy. You do not need to remove examples, descriptions or server addresses. Endpoint paths and field names become part of the tests and their reports, so remove any that are confidential first.

If the file, the website or an affected test changed after the preview, nothing is saved. Preview it again. If a test name is already taken by different checks, leave that endpoint out or start the new test names with another word. For files over 2 MiB, or if the app reports that a document is too complex, use the terminal.

## Import in a terminal

You need an OpenAPI 3.0 or 3.1 document as JSON and a website from `qa env list`.

1. List the operations that can be imported.

   ```sh
   qa openapi staging --file api.json
   ```

2. Preview the paths you want. The preview shows each test name, every check, what is not checked and why other operations were skipped. `--all` selects the whole list.

   ```sh
   qa openapi staging --file api.json --paths /api/products,/api/health --plan
   ```

3. Run the printed command with `--expect STAMP` to save exactly that selection. The stamp stops the import if the document, the website or an affected test changed.

   ```sh
   qa openapi staging --file api.json --paths /api/products,/api/health --expect STAMP
   ```

4. Verify only the new tests. The import prints this command with the test names filled in. The stamp here comes from the `--plan` preview.

   ```sh
   qa verify --environment staging --tests staging-api-products,staging-api-health --title 'OpenAPI contract' --plan
   qa verify --environment staging --tests staging-api-products,staging-api-health --title 'OpenAPI contract' --expect STAMP --background
   qa verify --result ID --wait --brief
   ```

This verification sends the first requests, one guest GET per test. Open the **OpenAPI contract** report under **Results** to inspect each response check. You can also select the tests in **Apps**. After a fix, use `qa verify --repeat ID --plan`.

Requests always go to the registered website. Servers in the document are ignored. If the API lives under a prefix, add `--base-path /api/v1` to every import command. Use the listed paths, which include that prefix, with `--paths`. Add `--json` for structured output.

## What becomes a check

| In the contract | Check |
| --- | --- |
| One exact 2xx response | The server returns that status. |
| One JSON media type | The server declares that type. |
| Required field with one type | The field has that type. |
| Required field that may be null or have several types | The field is present. |
| Required field of a list item | Every item has the field, with its type if there is only one. |

References within the document, `allOf`, `nullable`, type lists and `anyOf` or `oneOf` are supported. If alternatives share a type, that type is checked. Their individual fields are not. Fields marked `writeOnly` are left out because they belong to requests.

A pass covers the listed checks. It does not prove full schema conformance. The notes in the preview list what stays open.

- Optional fields are not checked because their absence is valid.
- Values, formats, patterns, limits and additional fields are not compared. Examples in the document are ignored.
- Lists inside list items are checked as lists. Fields are checked up to five levels deep, with up to 38 response checks per test.
- An empty list says nothing about its items. Their checks stay unverified and the test does not pass. Use test data with at least one item.
- Field names that look private are counted, never shown or saved.

## What is skipped

Only a GET with a fixed path and one clear, public JSON response can be imported. The list gives a reason for every other GET.

- The path needs a parameter, contains a query, or may contain an ID, a credential or a restricted area.
- A parameter is required or looks like a credential. Optional query and header parameters are left out of the request and noted.
- The operation needs sign-in, makes it optional or documents a 401 or 403 response. It is also skipped if the document defines sign-in schemes but never applies them. Add `"security": []` to an operation that is public.
- The path, operation ID or summary suggests a side effect, or the operation declares callbacks, a request body or its own server.
- There is no exact 2xx response, more than one, or several media types.
- The schema uses a reference to another file, a circular definition or has nothing to check.

This screening relies on names and declarations. It can skip a harmless operation and cannot prove that a GET is safe. Review each path before you verify it. For a skipped operation that you know is safe, [build the test yourself](independent-checks.md#build-an-api-test-without-a-model).

## Import again

Saved tests and registered endpoints are never replaced. An endpoint with the same path is reused. A selection saves completely or not at all. If the process is killed during the save, repeat the preview. Tests that are already saved are recognized and only the missing ones are added.

If a contract changed, the preview reports a conflict with the older test. Use `--prefix NAME` to save the new version beside it, or remove the old one with `qa case remove NAME` first.

A website can register 40 endpoints in total. The list shows how many are left. Documents can be up to 8 MiB in a terminal and 2 MiB in the app. Convert YAML and Swagger 2 documents first.
