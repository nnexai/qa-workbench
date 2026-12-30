# Onlink V

Run from the workbench with Linux isolation, Node 22.18+ and Chrome. This example uses the **locally cached** `origin/main`. Registration and execution never fetch.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
node src/cli.ts project add ../game/onlink-v5 --ref origin/main --id eastport
node src/cli.ts work run eastport --summary
```

The defaults cover first-party city and return rules (`return`), two people exchanging numbers at three viewport sizes (`neighbours`) and an independent three-desk journey (`gift`). Use `--checks gift` to isolate the journey or `--checks world` for the larger rule suite.

## What survives a return?

Three fresh guests knock at Westbay. Only two exchange numbers. One has earned 240 CR for the Meridian lights. The other asks for help and closes their tab before the purchase. Confirming a 180 CR board must charge the giver once. After a browser and server restart, the intended recipient should see the gift and who sent it. They fit it, then return again and put both lines to work. A bystander should never receive either private name or a new contact.

`gift.mjs` uses the project's tracked world initializer with a fixed seed and clock. The simulated signal work uses the normal player HTTP endpoint. Consent, the request, payment and fitting use desktop controls. The test reopens SQLite and starts fresh Chrome processes with only the three temporary cookie jars retained in memory. Four screenshots and `gift.json` show the checkpoints in giver, recipient, bystander order. No cookies, saves or raw response dumps are exported.

On cached revision `d6ad250` the journey took about ten seconds. In separate disposable patch trials, treating a knock as consent leaked names immediately and charging 179 CR exposed a one-credit discrepancy. Each failed twice and its unchanged reference passed.

The privacy checks cover the sampled full player replies, screen text and control labels. This scenario uses one generated town at desktop size and two one-minute returns.

## Can a stranger use the new ferry stop?

Run the optional journey after registering Eastport above.

```sh
node src/cli.ts work run eastport --checks ferry --summary
node src/cli.ts work verify latest
```

In `ferry.mjs`, two guests have copies of Westbay’s bids. One writes **Via Market Steps** on the Night ferry order at City Hall. The other sees the call at the port office and matches the entry. A third guest leaves the Meridian Hotel route planner open while both operators hang up.

One millisecond before publication, Westbay’s notice should still say **South Bank direct** and the booth should be disabled. At publication, the notice changes and each operator gets one 340 CR share. The passenger’s news should mention two anonymous contributors. The passenger receives no payment or private callback and can dial Meridian through the booth without refreshing.

The check uses one fixed town and a controlled clock. Setup and hangup use the game’s player endpoint. Both entries and the passenger’s call use desktop controls. Screenshots show the incoming call, closed booth and actual outcome, plus the selected route if reached. `ferry.json` records the balances, receipts, notice and route from the sampled player replies without storing session keys, guest names or raw responses.

On cached revision `d6ad250` the journey passed in about eleven seconds. Two separate disposable patches kept the booth shut despite the new timetable or reduced the fee from 680 CR to 679 CR. Each failure reproduced twice and the unchanged reference passed each time.

## Can a player come back after a module fails?

```sh
qa verify eastport --requirement examples/projects/onlink/recovery.md
qa verify eastport --checks retry --challenge
```

The [recovery brief](recovery.md) selects two independent Chrome checks. In a 390 px window, a fresh guest reaches the desk and then loses one module request on reload. Chrome can reach the loopback server while its network indicator is offline. The checks require that branch. They do not change the browser's network indicator. Both use Tab and Enter and expect exactly one recovery navigation and a working desk.

- `retry` presses Enter immediately. The `dead-retry` control deliberately disconnects the button.
- `late-retry` waits past the page's 12-second slow-load timer before pressing Enter. The test records the message, focus, elapsed time, navigation count and screen before and after the key press, even if the desk never reappears.

At `d6ad250` the initial error changed to “Still connecting…” and keyboard focus disappeared. A private trial cleared the slow-load timer on terminal failure. The immediate and delayed checks then passed. This is a desktop browser at phone size, with a controlled interruption of one local request.

## Running changed browser suites

```sh
qa verify eastport --affected --budget 4200 --plan
qa verify eastport --affected --budget 4200 --background
```

The fast defaults stay the same. A change to a native browser test can add its complete group. These run the project's own code with two test files at a time. Some generate different towns on each run. Allow tens of minutes for a large change and more for a comparison.

| Check | Test files under `test/` | Minimum at registration |
| --- | --- | ---: |
| `coast` | `coast-help.e2e.mjs` and `eastport-*.e2e.mjs` | 48 |
| `eastport` | `eastport.e2e.mjs` | 14 |
| `lines` | `net-*.e2e.mjs` | 19 |
| `network` | `network-*.e2e.mjs` | 77 |
| `press` | `press-*.e2e.mjs` and `world-network.e2e.mjs` | 38 |

The `network` group includes three number-exchange cases also run by `neighbours`. Counts across checks can overlap. A changed browser helper keeps a review note so the caller list can be inspected.

At `d6ad250` the main `eastport` suite exposed two test setup assumptions. The automatic-reload journey expects an online browser indicator. The borrowing journey can wait for a letter that's on the next page in a generated town. Workbench keeps the native test commands unmodified. Inspect the recorded world and the failing wait before attributing these timeouts to gameplay.
