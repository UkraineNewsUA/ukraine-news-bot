import csv
import json
import tempfile
import unittest
from pathlib import Path
from finder import candidate, classify, main, read_registry

class FinderTests(unittest.TestCase):
    def test_registry_dedup_and_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            registry = p / "registry.csv"
            with registry.open("w", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                w.writerow([])
                w.writerow(["№", "назва закладу", "місто"])
                w.writerow(["1", "Tbiliso", "м.Київ"])
            fixture = p / "osm.json"
            fixture.write_text(json.dumps({"elements": [
                {"type": "node", "id": 1, "tags": {"name": "Tbiliso", "amenity": "restaurant"}},
                {"type": "node", "id": 2, "tags": {"name": "Test Cafe", "amenity": "cafe", "addr:street": "Main", "addr:housenumber": "1"}},
                {"type": "node", "id": 3, "tags": {"name": "Test Cafe", "amenity": "cafe"}}
            ]}), encoding="utf-8")
            output = p / "review.csv"
            main(["--registry-csv", str(registry), "--city", "Київ", "--osm-json", str(fixture), "--output", str(output)])
            with output.open(encoding="utf-8-sig", newline="") as f:
                rows = list(csv.DictReader(f))
            self.assertEqual([r["status"] for r in rows], ["duplicate", "review", "duplicate"])
            with self.assertRaises(FileExistsError):
                main(["--registry-csv", str(registry), "--city", "Київ", "--osm-json", str(fixture), "--output", str(output)])
    def test_bad_registry_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "bad.csv"
            p.write_text("a,b\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                read_registry(p)
if __name__ == "__main__":
    unittest.main()
