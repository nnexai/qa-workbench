# Timekeeper reports and CSV downloads

The browser checks build the real Flutter web app offline. A test entry point adds three synthetic sessions to an empty Hive database in each fresh Chrome profile. The browser clock starts on January 5, 2027 in Europe/Berlin. No device or existing time records are used.

The overnight shift runs from Sunday 23:30 to Monday 01:45, with a 15-minute break at 00:15. A Sunday handover and Monday planning session distinguish the two ranges.

| Report range | Shift in report | Total in report | Work in downloaded CSV |
| --- | ---: | ---: | ---: |
| Dec 28 – Jan 3 | 30 min | 45 min | 135 min |
| Jan 4 – Jan 5 | 90 min | 120 min | 150 min |

Reports clip work at midnight. Timekeeper exports every overlapping session in full, as specified by its `test/integration/export_test.dart`. **Adding the two CSVs counts the same 120 minutes twice.** The download check records the difference in `report-export.json` and saves `last-week.png`, `this-week.png` and their matching CSVs. It checks every field, then verifies that a swapped week and a changed duration are rejected.

## Next period

The navigation check compares two fresh Chrome touch contexts at 430 × 860. It matches the rendered dates and arrow, then taps the center of **Next period** in each. The ring in `next-target.png` appears only in that screenshot. `next-canvas.png`, `next-semantics.png` and `next-period.json` show the outcomes and which element received the tap.

On revision `2d6806d` with Chrome 159 on Linux, plain canvas advances to this week. With Flutter's accessibility layer enabled, the export label extends over the arrow. The same tap downloads last week's CSV and leaves the range unchanged. The navigation check reports this failure separately. The download check uses **Return to current range**.

## Running the checks

The workbench runs these commands in a disposable source archive with writable SDK and package-cache overlays at `/sdk` and `/pub`, loopback-only networking, Chrome and workbench dependencies.

```sh
node /bench/examples/projects/timekeeper/prepare.mjs
node --test --test-reporter=tap /bench/examples/projects/timekeeper/journey.mjs
node --test --test-reporter=tap /bench/examples/projects/timekeeper/navigation.mjs
```

This covers Chrome's touch viewport and browser downloads. Android notifications, widgets and file sharing need separate device checks.
