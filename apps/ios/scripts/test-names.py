#!/usr/bin/env python3
import json
import subprocess
import sys


def ran(node):
    if node.get("nodeType") == "Test Case":
        yield node.get("nodeIdentifier") or node["name"]
    for child in node.get("children", []):
        yield from ran(child)


def names(name, test):
    return test in (name, name + "()") or test.startswith(name + "/")


out = subprocess.run(
    ["xcrun", "xcresulttool", "get", "test-results", "tests", "--path", sys.argv[1]],
    check=True, capture_output=True, text=True).stdout
tests = [test for node in json.loads(out)["testNodes"] for test in ran(node)]
unknown = [name for name in sys.argv[2:] if not any(names(name, test) for test in tests)]
for name in unknown:
    print(f"no test ran for {name}")
if unknown:
    print("name a suite (NoteTests), a test in one (OpeningTests/testALinkToThePlanAsksOnce), or a Swift Testing "
          "test with its brackets ('TodayAgeTests/aListOfNoKnownTimeIsOld()', 'aSlowAnswerAloneIsNoWrongClock()')")
    sys.exit(1)
