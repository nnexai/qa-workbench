# Compare repeated Android runs

Compare a run with the one it repeats to see the first changed step, what recovered or regressed, and both screens for each step. The comparison reads saved evidence. It never starts a phone or edits a report.

```sh
qa android add timer --apk /path/to/new.apk --replace
qa verify --repeat EARLIER_ID
qa android compare LATER_ID
```

In the web app open the later report and choose **Compare with previous run**. From the earlier report choose **Compare with latest repeat**. The page address is `#runs/phone-diff/LATER_ID/android-NAME` and it keeps the selected step after a reload.

## Review a pair

The page opens at the first changed step. If no outcome changed, it opens at the step that still fails or at step 1. **Next change** moves between steps with a changed outcome or a different app screen. In the step list use the arrow keys, Home and End. Switch between **Before** and **After** to see movement in place. **Difference** marks changed pixels on the later screen and outlines the area they cover.

| Label | Before | After |
| --- | --- | --- |
| Recovered | Failed | Passed |
| Regressed | Passed | Failed |
| Still fails | Failed | Failed |
| Still passes | Passed | Passed |
| New failure | No result | Failed |
| Newly measured | No result | Passed |
| No result now | Passed or failed | This step was inconclusive or cancelled |
| Not reached | Passed or failed | An earlier step stopped the run |

A journey stops at its first problem. Later steps then have no result, which is never counted as a regression.

## Release suites

An Android journey in a repeated [release suite](release-suites.md) is compared in the same way. The labels, steps and screens cover only the journey. The page also states the result of the whole suite and names each target that did not pass, so a recovered journey cannot be read as a passed release. The sites are not compared here. Open their [deployment history](release-history.md) instead.

Evidence for the other targets of the later suite is checked again. If it is lost, the suite is no longer shown as passed. The earlier suite's result is shown as recorded. Missing site evidence does not affect the comparison of an intact journey.

If a suite has several journeys, each one has its own comparison. Open it from the journey in the report, or name it with `qa android compare LATER_ID timer`. The page links to the other journeys. Without a name the command lists the choices and compares nothing.

## Which runs can be compared

A comparison needs the exact report recorded by `qa verify --repeat` or **Run again**. The registration name, package, journey, ordered steps, earlier APK hash and earlier verdict must all agree. For a suite this includes the order and earlier verdict of every target. A journey checked alone is never paired with one in a suite. Workbench rechecks both receipts and every screenshot hash each time. It never substitutes a similar run.

- **No comparison available** means the link is missing, the earlier report was removed or unreadable, the journey differs, the runs used different emulators (x86_64 on Linux and ARM on a Mac), or Android did not start in one of the runs. The other targets of a suite can still have results. The page gives the reason.
- **These outcomes cannot be compared** means a receipt or screenshot is missing or changed. Recorded outcomes stay visible as history without a claim about what changed. Screens from the intact report remain available.

Two runs of the same APK check repeatability. A changed outcome there cannot come from a new build. If two different APKs report the same version, confirm that you imported the intended build.

## Limits

- Pixel differences never change an outcome. Clocks, timers, dates, cursors, animations and new designs can all change a screen. Review whether each difference is intended.
- The top 36 pixels, where this phone shows its status bar, are counted separately. An app that draws there needs a visual check. A change confined to that strip is still visible in the images but **Next change** skips it.
- Small antialiasing and color differences are ignored. Compare the full-size images for fine detail.
- One pair cannot rule out an intermittent failure. The reports do not record a change to Workbench or the emulator image between runs.
- Fresh runs started without Repeat have no link and cannot be paired later.

## Use the result in a script

`qa android compare ID` prints JSON with `state`, `build`, `first`, ordered `steps` and pixel counts in `screens`. The exit code follows the whole later report, so a repeated failure still returns 1. A suite with a failed site also returns 1 when its Android journey passed. Read `after.verdict` for the journey, `after.suite.verdict` for the suite and `scope` for a summary. It returns 2 when the pair is unavailable or its evidence is unverified.

The local app uses `GET /api/verify/ID/phone-diff` for outcomes, `/phone-diff/screens` for pixel counts and `/phone-diff/02.png` for one difference overlay. These use the same local access checks as the reports. If a report has several journeys, use `/api/verify/ID/journeys/NAME/phone-diff` and `/api/verify/ID/journeys/NAME/images/02.png`. The forms without a name are refused there, because step numbers repeat between journeys. Nothing is uploaded or added to an exported report.
