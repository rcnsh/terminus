#!/usr/bin/env python3
import json
import subprocess
import sys


def result(what):
    out = subprocess.run(
        ["xcrun", "xcresulttool", "get", "test-results", what, "--path", sys.argv[1]],
        check=True, capture_output=True, text=True).stdout
    return json.loads(out)


def add(node, suite, suites):
    if node.get("nodeType") == "Test Suite":
        suite = node["name"]
    if node.get("nodeType") == "Test Case":
        took, count = suites.get(suite, (0, 0))
        suites[suite] = (took + (node.get("durationInSeconds") or 0), count + 1)
    for child in node.get("children", []):
        add(child, suite, suites)


summary = result("summary")
suites = {}
for node in result("tests")["testNodes"]:
    add(node, "no suite", suites)
whole = summary["finishTime"] - summary["startTime"]
print(f"{summary['totalTestCount']} tests took {sum(took for took, _ in suites.values()):.0f} s of the {whole:.0f} s with the build and boot")
for name, (took, count) in sorted(suites.items(), key=lambda s: -s[1][0])[:15]:
    print(f"{took:7.1f} s  {count:4}  {name}")
