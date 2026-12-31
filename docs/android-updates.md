# Move Android journeys to a new APK

When several journeys test the same app build, update them together. Use the web app or the CLI. Both make the same change.

## In the web app

Start Workbench with `npm run android`, or with [uploads turned on another way](android-driver.md#add-an-app-in-the-web-app). Without uploads the page shows the CLI command only.

1. Open the app under **Apps**. If it has one journey, choose **Move to a new build** beside it.
2. Under the build to replace, open **Move these journeys to a new build**.
3. Choose the new APK. Confirm that you trust it, then choose **Review move**.
4. Compare the version and SHA-256 of both builds. Check the journeys that will move and any listed under **Not included**.
5. Choose **Move journeys**. The button shows how many will move.

Nothing runs. The journeys appear under the new build as not tested, with a link to their earlier result. Review and run them when you are ready.

- A review changes nothing and keeps no file. Moving sends the APK again. If its bytes differ, or a journey on this app was edited, added or removed, nothing moves and you review again.
- If you rebuilt the APK after choosing it, choose it again. Trust applies to one file.
- **Cancel** stops a move that has not switched yet. The page then reads the registrations again and says which build they use.
- Let a running check finish first. Journeys in it that have not started are blocked after a move.
- A server killed during a move can leave private APK copies. The next start with uploads on removes the upload. The next review, move or `qa android update` removes the rest.

## With the CLI

Name any one of the journeys. On a Mac, first run `export QA_ANDROID_BACKEND=macos-hvf`.

```sh
qa android update notes --apk /path/to/notes-2.1.apk --plan
qa android update notes --apk /path/to/notes-2.1.apk --expect STAMP
qa verify --android notes --plan
```

The preview changes nothing. Compare `to.sha256` with the release you intend to test, then review these lists.

- `journeys` will change. They share the package and the exact APK digest that `notes` uses now.
- `excluded` will not change. Each entry gives a reason: `Different build`, `Already on the new build` or `Different app`.
- `unavailable` registrations cannot be read, so their build is unknown. They stay as they are.

Copy `stamp` into the second command. An update keeps each journey's name, steps and approved guest JSON source. It does not start a phone or run a journey. Supply trusted, signed builds only.

## When an update is refused

The second command checks the APK bytes and every listed journey again, before inspecting the APK and just before switching. A changed file, an edited journey, or a journey added to or removed from this app makes the stamp stale. Run `--plan` again and review the difference.

A preview without a `stamp` exits with 2 and lists `blocked` journeys. Their approved guest source has changed. Restore it, or move that journey by itself with `qa android add NAME --apk NEW.apk --replace --environment ENV --source SOURCE`. Use `--offline` instead of the last two options to remove its source. It then appears as excluded and the others can continue.

One update covers up to 50 journeys. Each keeps its own private copy of the APK, so allow disk space for all of them.

## Change one journey only

```sh
qa android add notes --apk /path/to/notes-2.1.apk --replace
```

This leaves every other journey on its current build. Add `--journey FILE.json` to change its steps too. To update a group that was split this way, run `update` with a journey that is still on the earlier build.

## Recover an update

All journeys switch at one point. If the command stops before it, they all keep the earlier build and you can run it again. If it stops afterward, they all use the new build and the next `add`, `update`, `remove` or editor save finishes the file changes. Use `qa android list` to see which build each journey uses. Repeating a finished update reports that the journey already uses the APK.

If a message says the update record cannot be read, move `android-update.json` out of the Workbench configuration folder. Each journey then uses the build in its own registration. Check `qa android list` and update any that remain on the earlier build.
