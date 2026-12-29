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
