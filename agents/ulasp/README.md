# ULASP Lead Agent — isolated prototype

A safe first-stage verification agent for potential Ukrainian HoReCa leads.

## Run

```bash
python3 agents/ulasp/lead_agent.py --input candidates.jsonl --output reviewed.jsonl --existing existing.jsonl
```

Each input line is a JSON object with `name`, `city`, `address`, `website`, `phone`, `source_url`. Existing records use the same format.

## Safety gates

- Reject missing names, cities, source URLs and duplicates.
- Send uncertain or incomplete leads for human review.
- **All** syntactically valid leads remain in `review` until independent source verification; no unsupported "verified" status.
- No outbound network calls, messages, scheduled jobs, database writes, or changes to production.
- Do not store sensitive personal information. Use public business contacts only.

## Next steps

Connect a permitted public-data source, add source evidence and timestamps, integrate with the authorized ULASP registry after confirming its schema, add automated tests and only then consider a scheduled run. The existing ULASP automation remains paused.


## Runnable discovery agent (finder.py)

Exports potential venues from public OpenStreetMap Overpass data and compares them against the **actual ULASP registry CSV layout** (row 2 header; B=venue name, C=city). Outputs review-only CSV; **never writes to Google Sheets or Bitrix24**.

1. Open the [ULASP registry](https://docs.google.com/spreadsheets/d/1lixaiqbEuauMdSrouhLaV82sVjlMvsGSdTxWQes31sA/edit) and export the active tab as CSV (File > Download > Comma-separated values).
2. Run:

```bash
python3 agents/ulasp/finder.py --registry-csv registry.csv --city Київ --output kyiv-review.csv
python3 -m unittest discover -s agents/ulasp -p 'test_*.py'
```

No dependencies or API keys. The external Overpass service can be unavailable or rate-limited. Use --osm-json fixture.json to test without internet. All new candidates require human verification against current official venue sources before importing. The same-name/city dedup is conservative but not perfect. **Do not enable a scheduler or direct writes until explicit authorization and an authenticated, least-privilege Sheets integration are in place.** The paused ULASP task is not changed.
