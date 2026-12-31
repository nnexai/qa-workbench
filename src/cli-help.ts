import { readFileSync } from "node:fs"
import { join } from "node:path"
import { root } from "./local.ts"
import { InputError } from "./model.ts"
import { openapiUsage } from "./openapi-cli.ts"
import { reuseUsage } from "./reuse-cli.ts"
import { sourceUsage } from "./source-cli.ts"
import { usage as labUsage } from "./lab-cli.ts"

const topics = {
  Apps: ["verify", "stability", "api-strength", "android", "openapi", "reuse"],
  Inspect: ["state", "status", "history", "list", "show", "events", "wait", "doctor"],
  "Set up": ["env", "account", "data", "skill", "source", "journey", "models", "login"],
  Test: ["run", "plan", "smoke", "replay", "test", "demo"],
  "Live work": ["ui", "launch", "planning", "preview", "save", "start", "allow-origin", "cancel"],
  Organize: ["case", "collection", "promote", "draft", "mark", "remove"],
  Evidence: ["export", "evidence", "report", "compare", "scratch", "summarize"],
  Projects: ["project", "work"],
  Learn: ["lab", "metrics", "diagnose", "usage"],
}
const intro = `QA Workbench

  qa ui                                         Start Workbench and print its local address
  qa ui --android                               Start it with Android and APK uploads on
  qa smoke URL --summary                        Check a deployed page without a model
  qa env add ENV URL                            Register a site or API
  qa smoke ENV --path /page --save NAME         Save a page check for the next release
  qa verify --environment ENV                   Run saved browser journeys and API checks
  qa stability --environment ENV --plan         Preview repeated checks of a deployment
  qa openapi ENV --file API.json                Create API tests from an OpenAPI document
  qa api-strength NAME --plan                   Would a passing API test notice a changed response?
  qa reuse ENV --to OTHER                       Save guest tests for a second website
  qa android setup                              Preview the emulator tools to install here
  qa android doctor                             Check this machine's emulator setup
  qa verify --android NAME                      Run an APK journey on a fresh emulator
  qa verify --file SELECTION.json --out QA.zip  Check a release suite and save the report
  qa verify --result ID --brief                 Read a report and its next steps
  qa verify --repeat ID --plan                  Review the same selection after a fix
  qa state                                      Inspect this workspace and current work
  qa env show ENV                               Check permissions, accounts and available data
  qa run ENV --requirement - --agent --summary  Test a ticket supplied on stdin
  qa export ID --json                           Get criteria, observations and evidence references
  qa replay ID --summary                        Recheck after a fix
  qa project inspect PATH                       Find checks for a local Git project
  qa verify                                     Verify the registered project here
  qa work run PROJECT --summary                 Verify a commit in a disposable copy

Use qa COMMAND --help for syntax, qa --help --json for discovery, or qa --skill
for an agent guide. Run from a checkout with node src/cli.ts in place of qa.`
const exits = { pass: 0, fail: 1, incompleteOrInvalid: 2, review: 3, cancelled: 130 }
const output = `--json returns one JSON value. Test exits are 0 pass, 1 fail, 2 incomplete or
invalid, 3 review and 130 cancelled. Read stdout even on a nonzero exit.`
const live = `Requires qa ui in the same workspace. Use --port N to select a local instance.
Use qa state to recover IDs. A job ID means accepted. Check its result separately.`
const confirm = `To remove, first omit --confirm. Review the impact and repeat with the returned revision.`
const source = `  qa COMMAND ENV|URL "Describe the expected behavior"
  qa COMMAND ENV|URL --requirement FILE|- [--agent]
  qa COMMAND --file REQUEST.json|-
  qa COMMAND ENV|URL --from-test NAME | --from-run ID

--requirement accepts text or Markdown. --file accepts a formal request (qa plan --schema).
A new target receives only the earlier requirement when using --from-test or --from-run.
Pipe one input through - at a time. Quoted labels can express a local visibility assertion.`
const knobs = `--widths 390,1280     One to five CSS viewport widths
--account NAME        Saved account, guest if omitted
--fixture A,B         Choose saved data, including any restricted entries
--no-environment-data Omit optional environment data
--data FILE|-         One-run JSON object of string fields
--screenshots | --no-screenshots
--no-scripts          Disable analysis and browser scripts
--steps N             Step limit per width, 1 to 200
--read-paths /a,/b    Allow these read-only POSTs for a pasted URL
--response            Test an exact URL with a single guest GET
--allow-simulation    Permit an explicitly approved non-submitting simulation`
const planned = `--checks ID,...       Pick local checks or journeys from qa env show
--agent, --pi         Use configured models for planning and execution
--no-agent            Use local checks only
--allow-commit        Plan one explicitly authorized sandbox submission`
const runOutput = `--summary returns a compact JSON receipt with id, verdict, coverage and usage.
--json returns the full local result. --jsonl streams events ending in result or error.
--collection ID,... assigns the result. Use qa export ID --json for downstream work.`
const run =
  `  qa run --case NAME
` +
  source.replaceAll("COMMAND", "run") +
  "\n\n" +
  knobs +
  "\n" +
  planned +
  `
--no-survey           Skip entry-page inspection during planning
--save NAME           Save a new plan for later runs
For run, --allow-commit also authorizes execution. Review the plan before submitting.

  qa run ENV --agent --widths N --requirement FILE|- --verify-as NAME

Run a requirement with agents, save the recording as NAME and replay it once
without a model. The command waits for the replay report and prints one JSON receipt.
Read outcome for the combined result, then run and replay for each verdict and its
coverage. The exit code follows outcome and is 0 only if both passed.
It needs --agent, a saved website, one width and a new test name. It also accepts
--account, --fixture, --no-environment-data, --steps, --collection, --no-scripts,
--no-survey and the screenshot flags. The replay uses the same account and data and
repeats any writes the site allows for agents. Ctrl-C stops the current step.

` +
  runOutput
const historyFilters = `Query matches all words in any order across the target, requirement, ID, test,
title, notes, mode and status. Status is all, attention, running, pass, fail,
review, cancelled or inconclusive. Attention includes failed, review and
inconclusive results. --unassigned finds work outside collections.
--by-requirement applies filters to the latest completed result per target
and keeps links to earlier results. --last limits the number of groups.`

const manual: Record<string, string> = {
  android: `  qa android setup [--install]
  qa android doctor [--smoke]
  qa android list | show NAME
  qa android --schema
  qa android staging --schema
  qa android add NAME --apk FILE.apk --visible TEXT | --visible-id ID [--title TEXT]
  qa android add NAME --apk FILE.apk --journey FILE.json|- [--environment ENV --source NAME]
  qa android add NAME --apk FILE.apk --journey FILE.json --environment ENV --staging POLICY.json
  qa android add NAME --apk FILE.apk --replace [--journey FILE.json|-]
    [--offline | --environment ENV --source NAME | --environment ENV --staging POLICY.json]
  qa android explore [NAME | --apk FILE.apk] --agent --visible TEXT [--save-as NEW_NAME]
  qa android explore [NAME | --apk FILE.apk --environment ENV --staging POLICY.json]
    --agent --visible TEXT --may-tap LABELS [--save-as NEW_NAME]
    --plan | --expect STAMP [--allow-commit]
  qa android cleanup --list
  qa android cleanup RUN_ID --plan
  qa android cleanup RUN_ID --expect STAMP --allow-commit
  qa android update NAME --apk FILE.apk --plan | --expect STAMP
  qa android remove NAME [--confirm REVISION]
  qa verify --android NAME [--plan | --expect STAMP [--allow-commit]] [--background]
  qa android compare REPORT_ID|latest [NAME]

On a new computer, setup previews the missing tools and any problems. It installs
nothing and exits 0 even if it lists problems. setup --install downloads the tools
to ~/.qa-workbench-tools and tests the bundled sample. It asks for confirmation
before an SDK download. For unattended installs, set QA_ANDROID_SDK_TERMS=accepted
only if you have accepted the terms at https://developer.android.com/studio/terms.
To also start the web app, use npm run android -- --install.

Runs on Linux x86_64 with KVM or on an Apple Silicon Mac. On a Mac the SDK tools
run as your account without a sandbox. Running setup allows this for that command.
For the other commands, set QA_ANDROID_BACKEND=macos-hvf. Set QA_ANDROID_PYTHON to
use an absolute path to Python 3.9+ on a Mac.
doctor checks the setup and starts no phone. doctor --smoke then builds
the bundled list sample and starts a private offline phone. It taps, takes
screenshots, reboots and checks the app again. It needs no registered app and
keeps no files. Allow several minutes. See docs/android-native.md for both hosts.

Start with a trusted APK and something its opening screen should show.
  qa android add timer --apk timer.apk --visible "Start timer"
The package is read from the APK. Give one full line of text exactly as shown,
or a resource name such as start_button with --visible-id. This registers one
check and starts no phone. Run it with qa verify. Opening the app is not a pass.
With --replace it can correct another one-step check, but never a longer journey.

Use --journey for your own steps. Import a private copy of a standalone APK
and use synthetic data. The package in the file must match the application ID.
Finish with a visible or webVisible check.
Test on a fresh Android emulator, offline by default. To let a debug app read
one approved JSON endpoint, specify --environment and --source together. Use
--offline to remove this binding. In the app, call one of these addresses.
  http://127.0.0.1:18765/qa-data   Portable, on Linux and macOS
  http://10.0.2.2:18765/qa-data    Direct, on Linux only
Use --environment and --staging for reviewed routes and WebView steps. On both
hosts the app calls http://127.0.0.1:18766, plus 1 for each further origin.
The test build must support configurable endpoints. Changing staging data
requires cleanup and --expect STAMP --allow-commit on each start.
See docs/android-staging.md for the policy and docs/android-remote.md for SSH.

To find a route, give --agent a native goal with --visible TEXT or --visible-id ID.
Add --hint TEXT or --max-steps N (1 to 12, default 6). Without --save-as,
the command returns a proposal. You can also use Find a route in Apps.

Offline, --save-as saves a new test and replays it on a fresh phone.
Optional --model PROVIDER/NAME sends control labels or IDs, the goal, the hint and
earlier choices to that provider through Pi. Omit it to keep discovery local.

On staging, use --may-tap "Browse,Reserve" for the exact labels it may tap
once each, in any order. Workbench selects locally and can follow WebView
buttons. Review --plan, then start with --expect STAMP and --allow-commit
when required. A saved route needs a separate qa verify --android NAME
review and run. See docs/android-exploration.md for both examples.

Use update to move NAME and every other journey on its exact current build to
a new APK. Review --plan, then repeat with its stamp. All of them change or none.
Use add --replace to change the build of one journey. Leave out --journey to
keep its steps. Removing a journey retains earlier reports.
Compare a report made with qa verify --repeat to the report it repeated.
It reads the saved evidence without starting a phone. The exit code follows
the whole later report, or is 2 if the two cannot be compared. In a release
suite, a failed target keeps the exit code at 1 even if the journey passed.
Add NAME if the report has several journeys.
${confirm}`,
  verify: `  qa verify [PROJECT ... | --all] [--collection ID,...] [--title TEXT]
  qa verify --environment ENV [--tests NAME,...] [--title TEXT]
  qa verify --environment ENV --release ID [--release-source NAME] [--release-path POINTER] [--wait-seconds N]
  qa verify --android NAME[,NAME...] [--title TEXT]   One journey, or a suite of up to 4
  qa verify --file SUITE.json                 Several deployments and Android journeys
  qa verify [PROJECT] [--checks ID,...] [--ref REF] [--against REF] [--budget SECONDS]
  qa verify [PROJECT] [--requirement FILE|-] [--tracked | --patch FILE]
  qa verify [PROJECT ... | --all] [--affected | --since REF]
  qa verify [PROJECT ... | --all] --challenge
  qa verify [PROJECT ... | --all] --investigate
  qa verify --file SELECTION.json|-
  qa verify [PROJECT ...] --background
  qa verify [PROJECT ...] --brief             Compact Markdown with evidence and next actions
  qa verify --list [--last N]
  qa verify --history [--environment ENV | --android NAME]
  qa verify --result ID|latest [--wait] [--out NEW.zip] [--junit NEW.xml] [--brief]
  qa verify --repeat ID|latest [--add-controls] [--plan | --expect STAMP] [--background]
  qa verify --stop ID
  qa verify --remove ID
  qa verify --schema
  qa verify --audit FILE.zip [--expect SHA256]

Android staging changes require --plan first. Start that exact review with
--expect STAMP --allow-commit. Suites and repeats need their own approval.

Run fresh checks in order and get one result with proof links. The default project
is the one containing this directory. --all selects the registered projects only.
Use --environment for a deployed site including unassigned tests. --tests
restricts the verdict to the named tests. Blocked tests cannot produce a pass.
Use a registered website with real responses and approved saved plans.
Use --release to check a public JSON release ID before and after the suite.
The source defaults to entry and the pointer to /version. With --wait-seconds
(1–600) only the initial rollout check may retry. Change the expected ID on a
pinned repeat with --repeat ID --release NEW_VERSION.
For a release suite, list up to 10 environments and 4 Android journeys under
deployments in the file. Journeys run first, each on a fresh emulator. Those for
one app must use the same APK. Every target must pass. See docs/release-suites.md.
Add "releaseWindow": true to start only when every release check in the suite
matches, and to read them all again after the last target.
Use --plan before execution to see the scope and --expect STAMP to pin it.
Use --out NEW.zip [--include summary|evidence] for a verified offline report.
Use --junit NEW.xml for a CI test report, alone or with --out. Every result
other than a pass is a failure or an error. See docs/ci.md.
Use --background to leave it running and --result ID --wait to collect it.
Use --brief for a Markdown handoff instead of JSON. Exit status is unchanged.
Use --history to compare deployment reports without running a check. Every
target of a release suite has its own history.
Use --repeat ID to rerun the original checks at their current refs.
After installing a control for a previously empty challenge, preview the
linked retry with --repeat ID --add-controls --plan.
Use --affected to add checks for changed files. --since REF looks across
several commits. --since :empty inspects the whole tree. Uncovered test
changes require review. Plain patch trials include change selection when available.
Use --challenge to verify that passing tests catch installed faults twice on
private copies of the commit. The report names any checks without a control.
Use --investigate to narrow one reproduced regression per project. Compares
with --against REF, --since REF, an earlier default pass or the parent. Runs
at most six intermediate commits twice each, outside the main check budget.
Removing a report keeps its separate project work and browser runs.
Saved browser tests run only if ready without a model or a submission.

Exit codes are 0 for pass, 1 for failure, 2 for gaps or a blocked export, 3 for
review and 130 for cancellation. An audit exits 0 for an intact archive, even
when the recorded checks failed. See docs/verification.md.`,
  stability: `  qa stability --environment ENV [--tests NAME,...] [--runs 2-5] [--title TEXT] --plan
  qa stability --environment ENV [same options] --expect STAMP [--brief] [--out NEW.html|.md|.json]
  qa stability --environment ENV --release ID [--release-source NAME] [--release-path POINTER] --plan
  qa stability --results ID,ID,... [--runs N] [--brief] [--out NEW.html|.md|.json]

Run the same saved guest tests a fixed number of times (default 3) and compare
every result. Each measurement is an ordinary report in Results. A pass or a
failure never ends the series early and no result is averaged or replaced.
--plan lists the frozen scope and blockers without contacting the site. The
stamp covers the tests, site, release and number of runs. Every selected test
must be ready. Models, submissions, simulated setups and accounts are refused.
The series ends early if it is stopped, the saved scope changes or --release
is not confirmed before and after a measurement. Unmeasured runs stay listed.
--results compares finished reports of one scope again without new requests.
Use it after an interruption or to recheck the saved evidence. Give --runs to
keep unmeasured runs visible. A report left out from the same period is flagged.
finding is stable, failing, review, unstable or unconfirmed. Measurement IDs
are printed to stderr as they start.

Exit codes are 0 only if every test passed every time, 1 for any failure, 2 for
gaps, 3 for review and 130 for cancellation. See docs/stability.md.`,
  "api-strength": `  qa api-strength NAME --plan
  qa api-strength NAME --expect STAMP [--brief] [--out REQUEST.json]

Measure whether a saved API test would notice a changed response. --plan shows
the exact endpoint and the changes without contacting the site. --expect sends
one guest GET, then changes that response in memory only. The site never
receives a change. The saved test, its results and the site stay as they are.
If the current response does not pass the test, no changes are tried.

Each change is caught (the test fails), inconclusive (it cannot confirm a pass)
or missed (it still passes). Suggested checks pass on the current response and
stop at least one missed change. They are listed with the most useful first.
--out writes a new request with the suggested checks added, except those that
need a decision. Review it with qa plan --file and save it under a new name.
The test must be a guest test of one JSON endpoint without models or saved data.
Response values are never printed. Names that look private are hidden.

Exit codes are 0 if no change was missed, 3 for gaps to review, 1 if the test
fails on the current response and 2 if it is inconclusive or cannot be measured.
See docs/api-strength.md.`,
  project: `  qa project inspect PATH [--file PROFILE.json] [--ref REF] [--id ID] [--controls FILE]
  qa project add PATH [--file PROFILE.json] [--fixtures DIR] [--ref REF] [--id ID] [--controls FILE] [--replace]
  qa project add PATH --android                 Enable the isolated Timekeeper virtual phone
  qa project add PATH --numpy VENV              Bind NumPy for the Pointtake audio tests
  qa project list
  qa project doctor [ID]
  qa project show ID
  qa project remove ID
  qa project --schema

Inspect the commands before registering trusted local code. Add and inspect can
append a JSON array of faults to the proposed profile with --controls FILE.
They also accept --node EXECUTABLE, --bun EXECUTABLE, --flutter SDK and --pub CACHE. Registration and removal
leave the checkout and existing work receipts alone. Doctor checks Git snapshots,
isolation and selected bindings without running project commands or installing dependencies.`,
  work: `  qa work draft PROJECT --requirement FILE|- [--ref REF]
  qa work plan PROJECT [--checks ID,...] [--ref REF] [--against REF]
  qa work run PROJECT [--title TEXT] [--checks ID,...] [--ref REF] [--against REF] [--summary]
  qa work submit PROJECT [--key DELIVERY] [--budget SECONDS] [--no-confirm]
  qa work plan|run|submit --file ORDER.json|-
  qa work plan|run|submit PROJECT --requirement FILE|-
  qa work run PROJECT [--patch FILE.patch | --tracked] [--checks ID,...]
  qa work trial ID --patch FILE.patch | --tracked | --from-trial TRIAL_ID
                   [--budget SECONDS] [--plan | --background | --summary] [--expect HASH]
  qa work plan|run|submit PROJECT [--affected | --since REF]
  qa work patch ID --out FILE.patch
  qa work list [--project ID] [--last N] [--open]
  qa work revise ID (--assign N=check,... | --file FILE|-) [--plan | --background | --summary] [--expect HASH]
  qa work board
  qa work sweep [--project ID,...] [--mode all|missing|attention|requests|updates]
                [--plan | --background] [--expect HASH] [--brief]
  qa work calibrate [PROJECT] [--controls ID,...] [--again]
                    [--plan | --background] [--expect HASH]
  qa work isolate ID [--check ID] [--limit N] [--plan | --expect HASH]
  qa work show ID|latest [--summary]
  qa work wait ID|latest [--summary] [--timeout SECONDS]
  qa work stop ID
  qa work retry ID [--ref REF] [--against REF] [--summary]
  qa work verify ID
  qa work export ID --out FILE.zip [--include summary|evidence|all]
  qa work verify --file FILE.zip
  qa work evidence ID [--check ID --name FILE --out PATH [--attempt KIND]]
  qa work compare ID [--check ID [--name FILE]] [--attempt reference|confirmation]
  qa work resume
  qa work remove ID
  qa work --schema

Plan, run and submit accept the same project options. Plan opens no browser and
runs no tests. Submit returns immediately. Run waits for the receipt. Each job
pins a local Git commit. Local edits are excluded by default. Linux and bubblewrap are
required. Failed checks repeat once unless --no-confirm is set. Use --against
to measure the same checks on a second commit. --affected adds relevant checks
since that reference or the first parent. --since REF only selects files.
Trial tests a private fix on the original commit with every check and assignment
from that work. Only a committed follow-up can close the original request.
A title names work. Use --file
for an order or --requirement for a text request. Prefix a criterion with
[check/case] to assign a specific test. Draft suggests matches and returns an
editable order without running checks. Supply the plan stamp with --expect HASH
on run or submit to reject changed inputs. List --open finds unresolved requests.
Revise --assign 1=check,2=check/case adds to numbered criteria on the original
revision. Use --file to replace mappings. Unmapped criteria block
a pass. Retry uses the original commit unless --ref is supplied. Resume picks
up queued work only. Verify checks stored artifact hashes, independent of verdict.
Board summarizes current defaults per commit. Sweep checks the default scope
of each project. Missing selects unmeasured checks and attention adds unresolved
results. Requests follows open tickets. Updates also checks changed files since
the last covered revision and keeps unresolved optional checks in scope.
The foreground exit code covers the requested work and outstanding holds.
Use sweep --brief for a Markdown digest with held evidence and private fixes.
Calibrate inserts registered faults in private copies. A control counts as caught
only when its expected test fails twice and passes unchanged. Use --again to
repeat verified controls. The modified copy keeps its separate failing verdict.
Isolate narrows a confirmed regression to a passing parent and a failing child
on the first-parent path. The default limit is six additional revisions.

Use --patch or --tracked to compare a text change against its original commit.
Tracked includes staged and unstaged edits and excludes untracked files. The
patch stays in private local history for retries. Trials never sign off a commit.

Export writes a new ZIP with a standalone report, Markdown, JSON and a manifest.
Evidence adds test files. All also includes raw logs. Review before sharing.
Verify --file checks the bundle's internal hashes offline.`,
  run,
  test: "Alias for qa run.\n" + run,
  plan:
    `  qa plan --schema
  qa plan --case NAME [--save NAME]
` +
    source.replaceAll("COMMAND", "plan") +
    "\n\n" +
    knobs +
    "\n" +
    planned +
    `
--save NAME [--collection ID,...] stores the plan. To refresh after a change,
review qa plan --case NAME, then repeat with --save NAME. A plan may call models.
Use qa preview to review and start the exact same plan with the local server.`,
  preview:
    `  qa preview --case NAME
  qa preview --previous ID
  qa preview show TOKEN
  qa preview discard TOKEN
` +
    source.replaceAll("COMMAND", "preview") +
    "\n\n" +
    knobs +
    "\n" +
    planned +
    `
--no-survey skips entry-page inspection. A token lasts 15 minutes. Inspect the plan,
then use qa save TOKEN NAME or qa start TOKEN. Starting consumes the token.
` +
    live,
  launch:
    source.replaceAll("COMMAND", "launch") +
    "\n\n" +
    knobs +
    `
Start a new agent requirement in the background. Use --collection ID,... to group it.
Use qa planning wait ID next. For saved cases, explicit checks or a submission,
use qa preview and qa start.
` +
    live,
  planning:
    `  qa planning show ID
  qa planning wait ID [--timeout SECONDS]
  qa planning cancel ID

Wait returns stage started with run, review with preview.token (exit 3), setup or
failed (exit 2), or cancelled (exit 130). A timeout leaves the job running.
` + live,
  start:
    `  qa start TOKEN [--collection ID,... | --none] [--fresh] [--allow-commit | --allow-simulation]

Starts the exact reviewed preview once. Use --fresh to skip earlier actions on a retest.
Submissions require explicit approval at start. Follow with qa wait ID.
` + live,
  save:
    `  qa save TOKEN NAME [--collection ID,... | --none] [--replace]

Save an open preview as a reusable test. --replace refreshes only the changed
saved test just reviewed. The same token can still be started.
` + live,
  ui: `  qa ui [--port N] [--json]
  qa ui --android [--install] [--port N] [--json]

Run the local server in the foreground on loopback. Default port 4185 or QA_PORT.
Port 0 chooses an available port. Use the same QA_WORKBENCH_HOME across processes.

--android turns on Android and uploads of trusted APKs until you stop the server.
On a Mac this lets the SDK tools run as your account without a sandbox. Add
--install to download missing tools and pass the bundled sample first. From a
checkout, npm run android does the same. See docs/android-native.md.`,
  state: `  qa state [--last N | --full] [--port N]
  qa state ID [--full]

Read current jobs, approvals, open sign-in, available previews, recent runs and
model settings. --full includes the UI catalog or a detailed run snapshot.
With the server offline, saved state still works and server.online is false.`,
  status: `  qa status [ID|latest] [--full]

Read one run, defaulting to the active one. Includes latest progress, pending
redirect, coverage, usage, blockers and evaluation. Use qa wait to follow it.`,
  wait: `  qa wait [ID|latest] [--timeout SECONDS]

Wait for completion, a pending approval or timeout. Returns the same receipt as
qa status with a test exit code. Exit 2 for approval or timeout leaves work running.`,
  events: `  qa events ID|latest [--follow]

Read the recorded timeline as JSON Lines, or one array with --json.
Follow through completion with --follow.`,
  history: `  qa history [--target ENV] [--collection ID | --unassigned] [--query TEXT] [--status VERDICT] [--pinned] [--last N]
  qa history --by-requirement [--status attention] [--collection ID]

Read JSON in the Run history order with pinned runs first. Use qa list for
chronological order. Use qa state for current work.

${historyFilters}`,
  list: `  qa list [--target ENV] [--collection ID | --unassigned] [--query TEXT] [--status VERDICT] [--pinned] [--last N] [--json]
  qa list --by-requirement [--status attention] [--collection ID]
  qa list environments
  qa list cases [--collection ID | --unassigned]
  qa list collections

History is newest first. Use qa history for the UI order and qa case list for saved tests.

${historyFilters}`,
  show: `  qa show ID|latest [--section SECTION | --finding REF]

Read raw local JSON or one section. Choose plan, checks, quality, summary,
timeline, activity, trace, recordings, comparison or evaluation. Use qa export
for a redacted handoff. Use qa state ID --full for the current browser view.`,
  doctor: `  qa doctor

Check the browser, model runner, isolated script runtimes, local directories
and unavailable saved tests. This does not contact a model.`,
  env: `  qa env list
  qa env show NAME
  qa env add NAME URL [--description TEXT] [--enable-models]
  qa env add NAME --from-run ID
  qa env add NAME --file FILE|-
  qa env update NAME [--file FILE|-] [--enable-models | --disable-models]
  qa env add --schema
  qa env update --schema

Add and update accept --widths 390,1280, --locale LOCALE, --timezone ZONE,
--ready SELECTOR, --screenshots or --no-screenshots, --scripts or --no-scripts.
Use comma-separated values with --read-paths, --write-paths, --commit-paths,
--resources and --commit-origins. Clear a list using [] in a JSON file.
--from-run copies a pasted URL, locale, time zone and widths without permissions.
Only supplied fields change on update. An existing site keeps its URL.
Use approved test sites. Models may receive page content and guidance.`,
  account:
    `  qa account list ENV
  qa account credentials ENV NAME --file - [--label TITLE] [--replace]
  qa account open ENV --label TITLE [--refresh NAME] [--port N]
  qa account save ID [--text "Signed-in indicator"] [--port N]
  qa account cancel ID [--port N]
  qa account forget ENV NAME [--confirm REVISION]

Pipe just {"username":"…","password":"…"} from a private source on stdin.
Credential storage requires a supported OS keyring and local login helper.
Open, save and cancel use the same isolated browser window as qa ui. A person
completes interactive sign-in. Use qa state to find its ID. Never log secrets.
` + confirm,
  login: `  qa login ENV NAME --ready SELECTOR [--replace]

Open a local browser for sign-in and verify a signed-in selector. See qa account
for saved credentials and the server's interactive sign-in workflow.`,
  data:
    `  qa data list ENV
  qa data add ENV NAME [--file FILE|-] [--label TITLE] [--note TEXT] [--restricted] [--replace]
  qa data update ENV NAME [--file FILE|-] [--label TITLE] [--note TEXT | --clear-note]
                        [--drop FIELD,...] [--restricted | --available]
  qa data remove ENV NAME [--confirm REVISION]

Supply a JSON string or object of named string fields. A note alone also works.
Update preserves unmentioned fields and access. Add --replace replaces all fields.
Restricted data needs explicit --fixture selection. Use accounts for credentials.
` + confirm,
  skill:
    `  qa skill list ENV
  qa skill show ENV NAME
  qa skill add ENV NAME --file FILE|-
  qa skill update ENV NAME --file FILE|- --revision REVISION
  qa skill remove ENV NAME [--confirm REVISION]
  qa skill enable ENV NAME
  qa skill disable ENV NAME
  qa skill note ENV NAME --file FILE|- [--revision REVISION]
  qa skill --schema

Guidance JSON needs description and instructions. Use show for its revision.
Enable and disable connect a reviewed local package. Use a text file for its
environment note. An empty file clears the note. For the CLI guide use qa --skill.
` + confirm,
  journey: `  qa journey list ENV
  qa journey show ENV NAME
  qa journey add ENV NAME --file FILE|-
  qa journey --schema

Define a reusable browser check with a title and declarative steps. Use
qa plan ENV --checks NAME to inspect it. Keep data separate from steps.`,
  models: `  qa models show
  qa models set --default PROVIDER/MODEL
  qa models set ROLE PROVIDER/MODEL [--thinking LEVEL]
  qa models clear ROLE|default
  qa models set --file FILE|-
  qa models --schema

Roles are planner, executor, reviewer and reporter. Thinking is off, minimal,
low, medium, high or xhigh. A file replaces all role settings and runnerModel.
Use null for runnerModel to inherit Pi's default. Role choices take precedence
over the runner default. Model access is per environment.`,
  source: sourceUsage,
  openapi: openapiUsage,
  reuse: reuseUsage,
  lab: labUsage,
  case:
    `  qa case list [--target ENV] [--collection ID | --unassigned] [--query TEXT]
  qa case show NAME
  qa case remove NAME [--confirm REVISION]

Create with qa plan ENV --requirement FILE --save NAME or qa save TOKEN NAME.
Execute with qa run --case NAME. Removal keeps runs.
` + confirm,
  collection:
    `  qa collection list
  qa collection create TITLE [--id ID] [--description TEXT]
  qa collection show ID
  qa collection edit ID [--title TITLE] [--description TEXT] [--revision REVISION]
  qa collection add|remove ID --case NAME | --run ID
  qa collection assign --case NAME | --run ID [--collection ID,...] [--create TITLE] [--none]
  qa collection members ID --file FILE|- [--revision REVISION]
  qa collection status ID
  qa collection preview ID [--remaining [--agent]] [--revision REVISION]
  qa collection run ID [--tests NAME,...] [--recheck | --remaining] [--agent] [--revision REVISION] [--background [--port N]]
  qa collection stop BATCH_ID [--port N]
  qa collection export ID [--saved] [--json | --out PATH [--include-images]]
  qa collection delete ID [--confirm REVISION]

Add/remove changes one membership. Assign sets the item's complete membership.
Members replaces the group's contents using {"tests":["name"],"runs":["id"]}.
Preview checks readiness without executing. --recheck repeats unresolved results.
--remaining also includes untested plans and skips current passes. Preview it
to see selected items and blockers. Both modes return the collection summary.
A passing subset still exits 2 for missing, stale or withdrawn evidence.
--agent authorizes model calls. --background needs qa ui. Submissions run separately.
Export groups runs by requirement and target. --saved includes every saved test
name and all gaps. It writes the report and exits 0 for all passed, 1 on failure,
2 for missing or inconclusive evidence, 3 for review.
Deleting a collection keeps tests and runs. ` + confirm,
  smoke:
    `  qa smoke ENV [--path /page] [--save NAME] [--plan]
  qa smoke URL [--read-paths /a,/b] [--save NAME] [--plan]

Run standard page checks as a guest without models. Both forms also accept
--widths 390,1280 and --no-screenshots. Screenshots are enabled by default.

To repeat a page check after each deployment, save it for a site
  qa smoke shop --path /delivery --save delivery
  qa verify --environment shop

--path opens another page at the site's exact origin. It keeps the site's widths,
locale, masks and asset hosts. Its ready marker, accounts and approved POST paths
are not used. Without --path, or with the start page, the site's own settings apply.
--save with a URL keeps a test of that address only. It belongs to no site, so
qa verify --environment leaves it out. The note after the run shows how to add it.
--plan previews without opening the page or saving. Add --json for the full plan.
` + runOutput,
  replay:
    `  qa replay ID|latest [--fresh] [--allow-commit]

Repeat a plan. --fresh skips earlier recorded actions. A submission requires
new approval. For changed setup review qa preview --previous ID.
` + runOutput,
  promote: `  qa promote ID NAME [--widths N] [--accept-wording CHECK_ID] [--verify]
  qa promote ID NAME --agent

Save recorded actions at one width or the agent plan at all widths. Repeat
--accept-wording only for individual quotes explicitly accepted as requirements.

--verify also replays the new test once in the background, without a model. It
needs a recording or HTTP comparison on a configured website. An unsupported
request saves nothing. Exit code 0 means the replay is queued, not passed.
Exit code 2 means nothing was saved, or the saved test has no confirmed replay.
Read verification.status, then follow verification.next.`,
  draft: `  qa draft ID --finding REF

Convert an eligible new quality finding or failed smoke check to editable
request JSON. Use a reference from qa export ID --json.`,
  mark: `  qa mark ID [--title TEXT] [--note TEXT] [--pin | --unpin] [--revision REVISION]
  qa mark ID --wrong-expectation [--corrected-by LATER_ID]
  qa mark ID --clear-correction

Omit options to read current details. Use an empty title or note to clear it.
A correction preserves the original verdict and evidence.`,
  remove: `  qa remove ID [--confirm ID]

Preview deletion, then confirm the exact ID to delete the result and local evidence.`,
  export: `  qa export ID|latest [--json | --out PATH [--include-images]]
  qa export --schema

Default output is a Markdown brief. JSON includes run.verdict, coverage,
cautions, findings and passed. Read criteria[].results for plans that have
acceptance criteria. A new directory or zip bundles both with a schema.
Images are private and opt-in. Review content before external sharing.`,
  evidence: `  qa evidence ID [--shot FILE | --finding REF] [--out FILE.png] [--annotate]

Read screenshot names, hashes, observation refs and normalized regions. To
draw boxes on a copy, use --finding REF --annotate --out FILE.png. The original stays unchanged.`,
  report: `  qa report ID --out FILE.html [--include-images]

Write a standalone local HTML report. Images with toggleable highlights are opt-in.`,
  compare: `  qa compare BEFORE AFTER [--visual]
  qa compare BEFORE AFTER --visual --check KEY --out FILE.png

Inspect checkpoint changes. Use a key from visual.pairs[].checks[] for an overlay.`,
  scratch: `  qa scratch ID [FILENAME] [--json]

List files shared by roles, or print one text file. Local scratch can contain private material.`,
  summarize: `  qa summarize ID [--json]

Ask the configured reporter to refresh the display summary. This may incur model cost.`,
  "allow-origin": `  qa allow-origin ID ORIGIN

Approve the exact pending HTTPS origin for one run only. Verify it first with qa status ID.`,
  cancel:
    "  qa cancel ID\n\nRequest cancellation of the exact active test. Use qa planning cancel ID for a plan.",
  metrics:
    "  qa metrics [ID|latest]\n  qa metrics [--target ENV] [--collection ID] [--last N]\n\nRead timings, coverage, cost and common issues.",
  diagnose: "  qa diagnose ID|latest\n\nRead blockers, diagnostic observations and next steps.",
  usage:
    "  qa usage [--days N]\n\nRead local token and cost receipts, including previews. Default is 30 days.",
  demo: "  qa demo\n\nRun the bundled broken and corrected editor checks in this workspace.",
}

export function cliHelp(args: string[]) {
  const json = args.includes("--json")
  const name = args[0] === "--skill" ? "agent" : args.find((s) => !s.startsWith("-") && s !== "help")
  const skill = name === "agent"
  if (name && !skill && !Object.hasOwn(manual, name))
    throw new InputError("Unknown help topic. Use qa --help to list commands.")
  const content = skill
    ? readFileSync(join(root, "skills/qa-workbench/SKILL.md"), "utf8").trim()
    : name
      ? manual[name]!
      : intro
  const commands = Object.values(topics).flat()
  if (json) {
    console.log(
      JSON.stringify(
        {
          format: "qa.cli-help/v1",
          topic: name ?? "qa",
          commands: name ? undefined : commands,
          groups: name ? undefined : topics,
          usage: content
            .split("\n")
            .filter((line) => line.trim().startsWith("qa "))
            .map((s) => s.trim()),
          text: content,
          exits,
        },
        null,
        2,
      ),
    )
    return
  }
  console.log(content)
  if (!name) {
    console.log()
    for (const [section, list] of Object.entries(topics))
      console.log("  " + section.padEnd(13) + list.join("  "))
  }
  if (!skill) console.log("\n" + output)
}
