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
