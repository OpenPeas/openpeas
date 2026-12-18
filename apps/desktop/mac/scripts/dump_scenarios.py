#!/usr/bin/env python3
"""Prints every screenshot scenario (scenarios*.py) as JSON for the layout sweep
(CouchShipTests/LayoutSweepTests.swift): {"mini": {name: {"state", "args"}},
"main": {name: {"state", "args", "sizes"}}}. Same tables shots.py reads."""
import importlib.util, json, pathlib, sys

HERE = pathlib.Path(__file__).resolve().parent
MINI, MAIN = {}, {}
for f in sorted(HERE.glob("scenarios*.py")):
    spec = importlib.util.spec_from_file_location(f.stem, f)
    m = importlib.util.module_from_spec(spec)
    sys.modules[f.stem] = m
    spec.loader.exec_module(m)
    MINI.update(getattr(m, "MINI", {}))
    MAIN.update(getattr(m, "MAIN", {}))


def one(v):
    state, args, sizes = v
    return {"state": state(), "args": list(args), "sizes": [list(s) for s in sizes]}


json.dump({"mini": {k: one(v) for k, v in MINI.items()}, "main": {k: one(v) for k, v in MAIN.items()}}, sys.stdout)
