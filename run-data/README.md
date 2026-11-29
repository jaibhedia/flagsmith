# Raw data behind the README's results

Pushed to this branch after submissions closed, so that the data survives. `main` was not changed.

| File | What it is |
| --- | --- |
| `decisions-full200.jsonl` | The full run: 200 AI personas, one line each, with the version served, the action and the reason |
| `full200.log` | The run's live log |
| `report-full200.md`, `report-full200.json` | The local report on that run |
| `decisions-20261129-182605.jsonl` | The 5-persona smoke test on the live experiment (counted in Flagsmith's totals) |
| `decisions-dry-20261129-182419.jsonl` | The 20-persona pilot. No Flagsmith calls, variants picked locally |

The personas are generated. No real people are in this data. `npm run report` reads decision files from `out/`.
