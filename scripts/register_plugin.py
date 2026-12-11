#!/usr/bin/env python3
"""Register the plugin with Pi by adding it to Pi's settings.json (used by `make install`).

  python3 scripts/register_plugin.py <settings.json> <extension path as Pi sees it>

Keeps every other setting; adds the path only once.
"""
import json
import sys
from pathlib import Path

settings, extension = Path(sys.argv[1]), sys.argv[2]
data = json.loads(settings.read_text()) if settings.exists() else {}
paths = data.setdefault("extensions", [])
if extension not in paths:
    paths.append(extension)
settings.parent.mkdir(parents=True, exist_ok=True)
settings.write_text(json.dumps(data, indent=2) + "\n")
print(f"{settings}: extensions = {paths}")
