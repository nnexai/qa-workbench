# Dynamite Deluxe

From the workbench checkout, with Linux isolation, Node 22.18+ and Chrome available, use an existing game checkout whose installed dependencies match its committed npm lockfile.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
node src/cli.ts project add ../dynamite-deluxe
node src/cli.ts work run dynamite-deluxe --summary
```

For a custom registration, use `project add ../dynamite-deluxe --id duel --file examples/projects/dynamite/project.json --fixtures examples/projects/dynamite` and `work run duel`. Registration freezes the scripts. Each check gets a fresh copy of the selected Git commit, private loopback and disposable storage.

- **replay** runs the live Foundry playtest at 50 ms per tick. Seed 7 pairs Aggressive Attacker with Fortress Engineer to exercise home respawns, blast damage and a knockout. A fresh process replays only the recorded inputs and must reproduce every tick's events and the final world. The relay drill checks a 4–3 win on tick 40, a 3–4 win with swapped inputs and a contested 3–3 after a counterbuild. Retrieve `duel-inputs.json` for the game's `--replay` option, or inspect `duel.json` and `relay.json` for outcomes.
- **controls** builds the production client and sends Space, E and Shift through headless Chrome. Four screenshots and `controls.json` track the screen bounds, each player's respawn label and the generator icon in the adjacent home tile. The final view is 960×540. Each key spans a rendered frame.
- **types** checks the game and scripts. **rules** runs Vitest with two workers and a floor of 530 passing tests, the suite size at `adc757d`. The JSON report is in `stdout.log`.

The browser uses Phaser's canvas renderer. Hardware performance, gamepads, very brief taps and audio are outside this check. Review the pixel regions and victory expectations after intentional art, layout or balance changes. In a separate disposable build with P2's build key remapped to Backspace, Shift left P2 offline and the controls check failed twice.
