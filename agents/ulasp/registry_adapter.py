"""Read-only adapter for the existing ULASP Google Sheet export.
Input is a locally exported CSV, not credentials or direct Sheets access.
The existing registry has two header rows and data from row 3.
"""
import argparse
import csv
import json
import re
from pathlib import Path

def norm(value):
    return re.sub(r"\s+", " ", (value or "").strip()).casefold()

def load_registry(csv_path):
    with Path(csv_path).open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.reader(stream))
    if len(rows) < 2 or len(rows[1]) < 2 or norm(rows[1][1]) != norm("назва закладу"):
        raise ValueError("Unexpected ULASP registry header; no changes made")
    records = []
    for row in rows[2:]:
        if len(row) < 3 or not norm(row[1]):
            continue
        records.append({"name": row[1].strip(), "city": row[2].strip(),
                        "address": (row[5].strip() if len(row) > 5 else ""),
                        "registry_row": len(records) + 3})
    return records

def check_candidates(candidates_path, registry_csv, output_path):
    existing = load_registry(registry_csv)
    keys = {(norm(r["name"]), norm(r["city"])) for r in existing}
    seen = set()
    counts = {"duplicate": 0, "review": 0, "invalid": 0}
    with Path(candidates_path).open(encoding="utf-8") as src, Path(output_path).open("w", encoding="utf-8") as dst:
        for line in src:
            if not line.strip():
                continue
            try:
                candidate = json.loads(line)
                if not isinstance(candidate, dict):
                    raise ValueError("not an object")
                key = (norm(candidate.get("name")), norm(candidate.get("city")))
                if not all(key):
                    status = "invalid"
                elif key in keys or key in seen:
                    status = "duplicate"
                else:
                    status = "review"
                    seen.add(key)
            except (ValueError, TypeError, AttributeError):
                candidate, status = None, "invalid"
            counts[status] += 1
            dst.write(json.dumps({"status": status, "candidate": candidate}, ensure_ascii=False) + "\n")
    return counts

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--registry-csv", required=True)
    p.add_argument("--candidates", required=True)
    p.add_argument("--output", required=True)
    a = p.parse_args()
    print(json.dumps(check_candidates(a.candidates, a.registry_csv, a.output)))
