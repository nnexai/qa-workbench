# Discover and replay a route in an Android app

Give Workbench a trusted, standalone offline APK and the screen you expect. It looks for a short path on one private emulator. With `--save-as`, it saves the path as an ordinary Android journey and verifies it on **another fresh emulator**. A pass comes only from the replay.

## Try it with the parcel sample

Set `JAVA_HOME` to JDK 21 on a [configured Android runner](android-driver.md). From a Workbench checkout, run the following commands.

```sh
qa android doctor
sample=$(mktemp -d)
bash examples/android/list/build.sh "$sample/parcels.apk"
qa android explore --apk "$sample/parcels.apk" --agent \
  --visible "Opened Parcel 02" --max-steps 3 --save-as second-parcel
```

The explorer should choose **Parcel 02** from the list. The saved test taps that row and checks that the detail screen says **Opened Parcel 02**. Open the returned link in **Results** for the step evidence. Run it again with `qa verify --android second-parcel`. Replays use the stored actions, so they need no agent or model.

You can also start from an existing offline registration. Workbench uses that build from its opening screen. The original journey stays unchanged.

```sh
qa android explore second-parcel --agent --hint "Open the form" \
  --visible "Form not sent" --save-as open-form
```

## Choose how much to automate

- Use `--visible` with one exact line of text, or `--visible-id` with an Android resource name. Choose a result specific to the task. The explorer cannot replace your assertion with an easier one.
- Use `--hint` to suggest controls along the way. It changes how controls are ranked. The default local selector looks for words shared with the hint or expected result.
- `--max-steps` limits the number of taps and Back actions to 1–12, with 6 by default. The final assertion is separate. Use `--title` to name the proposed journey.
- Leave out `--save-as` to see a proposal without registering or replaying it. Use a new name to save a route. Existing names are never overwritten.
- The optional `--model PROVIDER/NAME` sends the goal, short candidate control labels or IDs, and earlier choices through [Pi](agent-runs.md). The model selects one offered action by number or stops. Workbench does not send screenshots or a screen dump to the model. Omit the option for local selection without a model.

Use only synthetic apps and data. A button or list item can itself contain private information. The explorer filters potentially sensitive actions, but it cannot know what every tap does. The emulator has no staging or guest access. Discovery cannot sign in, type, grant permissions, scroll to a distant item or control another app. Use a [reviewed journey](android-driver.md) for precise gestures and a [staging journey](android-staging.md) for a backend or WebView.

## Interpret the result

| Status | Meaning |
| --- | --- |
| `proposed` | The explorer reached your goal. Nothing has been saved or independently verified. |
| `replayed` | The new journey was saved. Read its `verdict` and report. A failure during replay remains a failure. |
| `inconclusive` | The explorer couldn't confirm a route. Nothing was saved. Try a more specific hint or write the steps yourself. |
| `cancelled` | Discovery stopped before saving. |

If a replay is interrupted after saving, the new journey remains available. Check `qa android list` and the run history before starting another run.
