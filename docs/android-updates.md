# Move Android journeys to a new APK

When several journeys test the same app build, update them together. Name any one of them.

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
