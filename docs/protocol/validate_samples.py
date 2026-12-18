"""Validate the daily-suggestions protocol samples and counter-examples.

Usage (needs jsonschema; any virtual environment will do):
    python validate_samples.py
Exit code 0 = everything passed. All samples must pass; all counter-examples must be rejected.
"""
import copy
import json
import pathlib
import sys

from jsonschema import Draft202012Validator

HERE = pathlib.Path(__file__).resolve().parent
schema = json.loads((HERE / "daily-suggestions.schema.json").read_text(encoding="utf-8"))
validator = Draft202012Validator(schema)


def load(name):
    return json.loads((HERE / "samples" / name).read_text(encoding="utf-8"))


failures = []

for path in sorted((HERE / "samples").glob("*.json")):
    doc = json.loads(path.read_text(encoding="utf-8"))
    errors = sorted(validator.iter_errors(doc), key=lambda e: list(e.path))
    if errors:
        failures.append(f"sample failed {path.name}: {errors[0].message}")
    else:
        print(f"ok   {path.name}")

# Counter-examples: each one must be rejected, so the schema cannot drift loose
base_batch = load("daily.batch.ok.json")
base_start = load("daily.action.start.json")

negatives = {}

b = copy.deepcopy(base_batch)
b["suggestions"][0]["basis"] = []
negatives["suggestion without basis"] = b

b = copy.deepcopy(base_batch)
b["suggestions"] = b["suggestions"] * 6  # 12 items, over the limit of 10
for i, s in enumerate(b["suggestions"]):
    s["item_id"] = f"s_x_{i}"
negatives["more than 10 suggestions"] = b

b = copy.deepcopy(base_batch)
b["suggestions"][0]["stable_key"] = "Brand Studio"  # not lowercase kebab-case
negatives["bad stable_key format"] = b

b = copy.deepcopy(base_batch)
b["status"] = "ok"
b["suggestions"] = []
negatives["status=ok but no suggestions"] = b

b = copy.deepcopy(base_start)
del b["start_text"]
negatives["start without instruction text"] = b

b = copy.deepcopy(base_start)
b["schema"] = 2
negatives["unknown schema version"] = b

b = copy.deepcopy(base_start)
b["action"] = "delete_all"
negatives["unknown action"] = b

for label, doc in negatives.items():
    if not list(validator.iter_errors(doc)):
        failures.append(f"counter-example was not rejected: {label}")
    else:
        print(f"ok   counter-example rejected: {label}")

if failures:
    print("\n".join(failures))
    sys.exit(1)
print("all passed")
