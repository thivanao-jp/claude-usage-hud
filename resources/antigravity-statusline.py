"""Antigravity CLI statusLine command. Publish only supported quota measurements."""

import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

BUCKETS = ("gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly")


def measurements(payload):
    if not isinstance(payload, dict) or payload.get("product") != "antigravity":
        return {}
    if payload.get("agent_state") not in ("idle", "working", "tool_use", "reviewing"):
        return {}
    quotas = payload.get("quota")
    result = {}
    for key in BUCKETS:
        item = quotas.get(key) if isinstance(quotas, dict) else None
        if not isinstance(item, dict) or item.get("disabled"):
            continue
        fraction = item.get("remaining_fraction")
        reset = item.get("reset_time")
        if type(fraction) not in (float, int) or not 0 <= fraction <= 1:
            continue
        if not isinstance(reset, str) or not re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})", reset
        ):
            continue
        result[key] = {"fraction": fraction, "reset": reset}
    return result


def main():
    destination = Path(sys.argv[1]).expanduser()
    raw = sys.stdin.buffer.read(1024 * 1024 + 1)
    try:
        payload = json.loads(raw) if len(raw) <= 1024 * 1024 else None
    except (UnicodeError, ValueError, RecursionError):
        payload = None
    buckets = measurements(payload)
    record = {"version": 1, "receivedAt": time.time_ns() // 1_000_000, "buckets": buckets}
    tmp = tempfile.NamedTemporaryFile(mode="w", dir=destination.parent, delete=False)
    try:
        with tmp:
            json.dump(record, tmp, allow_nan=False)
        os.replace(tmp.name, destination)
    finally:
        if os.path.exists(tmp.name):
            os.unlink(tmp.name)
    print("Antigravity HUD")


if __name__ == "__main__":
    main()
