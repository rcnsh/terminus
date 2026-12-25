#!/usr/bin/env python3
import json
import os
import subprocess
import sys


def failures(node, test=None):
    if node.get("nodeType") == "Test Case":
        test = node.get("nodeIdentifier") or node["name"]
    if node.get("nodeType") == "Failure Message":
        where = node.get("sourceLocation")
        at = f" ({os.path.basename(where['filePath'])}:{where['lineNumber']})" if where else ""
        yield f"{test}{at}: {node['name']}"
    for child in node.get("children", []):
        yield from failures(child, test)


out = subprocess.run(
    ["xcrun", "xcresulttool", "get", "test-results", "tests", "--path", sys.argv[1]],
    check=True, capture_output=True, text=True).stdout
found = [line for node in json.loads(out)["testNodes"] for line in failures(node)]
print("\n".join(found) or "no test failed: the build or the simulator did")
