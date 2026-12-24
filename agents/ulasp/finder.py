"""ULASP lead finder: OpenStreetMap discovery -> registry dedup -> review CSV.
Python 3.9+, no third-party dependencies. No writes to the source registry.
"""
import argparse
import csv
import datetime as dt
import json
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ENDPOINT = "https://overpass.kumi.systems/api/interpreter"
CATEGORIES = {"restaurant", "cafe", "bar", "pub", "fast_food", "hotel", "hostel", "guest_house"}
FIELDS = ["name", "city", "address", "category", "website", "phone", "source_url", "osm_id", "status", "reason", "checked_at"]
def norm(v):
    return re.sub(r"\s+", " ", str(v or "").strip()).casefold()
def city_norm(v):
    return re.sub(r"^(м\.|місто\s+|г\.|город\s+)", "", norm(v)).strip()
def read_registry(path):
    with open(path, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    if len(rows) < 2 or len(rows[1]) < 3 or norm(rows[1][1]) != "назва закладу":
        raise ValueError("Registry must contain the original ULASP header on row 2")
    return {(norm(r[1]), city_norm(r[2])) for r in rows[2:] if len(r) > 2 and norm(r[1])}
def query_for(city):
    if not re.fullmatch(r"[\w\s\-’'ІіЇїЄєҐґ]{2,80}", city, re.UNICODE):
        raise ValueError("Invalid city name")
    escaped = re.escape(city)
    return ('[out:json][timeout:35];'
            '(area["name"="' + city + '"]["boundary"="administrative"]->.a;'
            'nwr(area.a)["amenity"~"^(restaurant|cafe|bar|pub|fast_food)$"]["name"];'
            'nwr(area.a)["tourism"~"^(hotel|hostel|guest_house)$"]["name"];);'
            'out center 250;')
def discover(city, endpoint=ENDPOINT):
    body = urlencode({"data": query_for(city)}).encode()
    req = Request(endpoint, data=body, headers={"User-Agent": "ULASPLeadAgent/1.0 (public-data research)", "Content-Type": "application/x-www-form-urlencoded"})
    with urlopen(req, timeout=55) as response:
        data = json.load(response)
    if not isinstance(data.get("elements"), list):
        raise ValueError("Unexpected Overpass response")
    return data["elements"]
def candidate(el, city):
    tags = el.get("tags", {})
    name = tags.get("name:uk") or tags.get("name")
    if not name:
        return None
    category = tags.get("amenity") or tags.get("tourism") or ""
    if category not in CATEGORIES:
        return None
    addr = ", ".join(filter(None, [tags.get("addr:street"), tags.get("addr:housenumber")]))
    return {"name": name, "city": city, "address": addr, "category": category,
            "website": tags.get("website") or tags.get("contact:website") or "",
            "phone": tags.get("phone") or tags.get("contact:phone") or "",
            "source_url": "https://www.openstreetmap.org/{}/{}".format(el.get("type"), el.get("id")),
            "osm_id": "{}:{}".format(el.get("type"), el.get("id"))}
def classify(rows, registry):
    seen = set()
    stamp = dt.datetime.now(dt.timezone.utc).isoformat()
    for row in rows:
        key = (norm(row["name"]), city_norm(row["city"]))
        if key in registry or key in seen:
            status, reason = "duplicate", "same_name_and_city"
        elif not row["address"]:
            status, reason = "review", "missing_address;osm_not_independently_verified"
        else:
            status, reason = "review", "osm_not_independently_verified"
        seen.add(key)
        yield dict(row, status=status, reason=reason, checked_at=stamp)
def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--registry-csv", required=True)
    p.add_argument("--city", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--osm-json", help="Offline fixture for tests; skips network")
    args = p.parse_args(argv)
    registry = read_registry(args.registry_csv)
    if args.osm_json:
        elements = json.loads(Path(args.osm_json).read_text(encoding="utf-8"))["elements"]
    else:
        elements = discover(args.city)
    candidates = [c for e in elements if (c := candidate(e, args.city))]
    records = list(classify(candidates, registry))
    # Never silently overwrite an existing review file.
    with open(args.output, "x", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(records)
    print(json.dumps({"total": len(records), "review": sum(r["status"] == "review" for r in records),
                      "duplicate": sum(r["status"] == "duplicate" for r in records), "output": args.output}))
if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("ERROR: {}".format(exc), file=sys.stderr)
        sys.exit(1)
