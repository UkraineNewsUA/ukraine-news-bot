"""ULASP lead verification agent. Python 3.9+, standard library only.
Input: JSONL records with name, city, address, website, phone, source_url.
Output: accepted/review/rejected JSONL. Never contacts businesses or publishes data.
"""
import argparse
import json
import re
from pathlib import Path
from urllib.parse import urlparse

FIELDS = ("name", "city", "address", "website", "phone", "source_url")
def normalized(value):
    return re.sub(r"\s+", " ", str(value or "").strip()).casefold()

def valid_url(value):
    try:
        u = urlparse(value)
        return u.scheme in ("http", "https") and bool(u.hostname) and not u.username and not u.password
    except ValueError:
        return False

def identity(record):
    website = normalized(record.get("website"))
    if valid_url(website):
        host = urlparse(website).hostname or ""
        return ("site", (host[4:] if host.startswith("www.") else host))
    return ("place", normalized(record.get("name")), normalized(record.get("city")), normalized(record.get("address")))

def evaluate(record, seen):
    if not isinstance(record, dict):
        return "rejected", ["not_an_object"]
    missing = [k for k in ("name", "city", "source_url") if not normalized(record.get(k))]
    if missing:
        return "rejected", ["missing_" + k for k in missing]
    if not valid_url(str(record["source_url"])):
        return "rejected", ["invalid_source_url"]
    if record.get("website") and not valid_url(str(record["website"])):
        return "review", ["invalid_website"]
    key = identity(record)
    if key in seen:
        return "rejected", ["duplicate"]
    seen.add(key)
    if not normalized(record.get("address")):
        return "review", ["address_unverified"]
    if not normalized(record.get("phone")) and not valid_url(str(record.get("website", ""))):
        return "review", ["no_contact_channel"]
    # Source URLs are supplied by the operator; they have NOT been independently checked.
    return "review", ["source_requires_independent_verification"]

def process(input_path, output_path, existing_path=None):
    seen = set()
    if existing_path:
        for line in Path(existing_path).read_text(encoding="utf-8").splitlines():
            if line.strip():
                obj = json.loads(line)
                if isinstance(obj, dict):
                    seen.add(identity(obj))
    stats = {"accepted": 0, "review": 0, "rejected": 0}
    with Path(input_path).open(encoding="utf-8") as source, Path(output_path).open("w", encoding="utf-8") as target:
        for line_no, line in enumerate(source, 1):
            if not line.strip():
                continue
            try:
                record = json.loads(line)
                status, reasons = evaluate(record, seen)
            except (ValueError, TypeError) as exc:
                record, status, reasons = None, "rejected", ["invalid_json_or_record"]
            stats[status] += 1
            target.write(json.dumps({"line": line_no, "status": status, "reasons": reasons, "record": record}, ensure_ascii=False) + "\n")
    return stats

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--existing")
    args = p.parse_args()
    print(json.dumps(process(args.input, args.output, args.existing)))
