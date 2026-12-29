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
