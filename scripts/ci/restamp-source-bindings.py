#!/usr/bin/env python3
"""Restamp every source pin a reviewed change moved, in one command.

    python3 scripts/ci/restamp-source-bindings.py --key aShortName --reason "Reviewed exact diff: ..."

One line of ci.yml is recorded in a projection, nine binding files, one manifest and,
because one binding pins three others, those three again. On 2026-12-26 restamping
them by hand cost two failed runs of twenty minutes. This regenerates the
projection, asks verify-source-bindings.py what is stale, writes the new bytes, and
repeats until it answers nothing. Each file gets one audit block under --key with
the reason and every old and new hash.

It writes pins; it cannot judge them. Read the diff of the pinned source first: the
reason is what a later reader has. It never touches an earlier audit block, a file
that is not stale, or a qualification result.

Exit 0 when every pin holds, 1 when something other than a stale pin is wrong, 2 on
bad usage.
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import importlib.util
import io
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
# One binding pins another, so a restamp can make a second one stale.
MAX_ROUNDS = 8


def load_verifier(root: Path):
    spec = importlib.util.spec_from_file_location("bindings", HERE / "verify-source-bindings.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.REPO_ROOT = root
    return module


def restamp(text: str, item: dict, current: str, size: int) -> str:
    """Change one pin in place, so the rest of the file keeps its exact bytes."""
    section = re.search(r'(?m)^ +"' + re.escape(item["section"]) + r'": *\{', text)
    entry = text.index(json.dumps(item["path"]) + ":", section.end())
    at = text.index(item["previous"], entry)
    if item["previousBytes"] is not None:
        # The size stands on either side of the hash, inside the same entry.
        close = text.index("}", at)
        body = text[entry:close]
        sized = re.sub(r'("bytes": *)' + str(item["previousBytes"]) + r"\b", r"\g<1>" + str(size), body, count=1)
        text = text[:entry] + sized + text[close:]
        at = text.index(item["previous"], entry)
    return text[:at] + current + text[at + len(item["previous"]) :]


def with_audit(text: str, key: str, reason: str, changes: list) -> str:
    """Append the audit block, or extend the one this run already wrote."""
    document = json.loads(text)
    block = document.get(key) or {
        "reason": reason,
        "changes": [],
        "financialRecertification": False,
        "executionPerformed": False,
    }
    before = len(block["changes"])
    block = {**block, "changes": block["changes"] + changes}
    rendered = json.dumps(block, indent=2, ensure_ascii=text.isascii()).replace("\n", "\n  ")
    if before:
        start = text.index(f'\n  "{key}": ')
        text = text[: text.rindex(",", 0, start + 1)] + "\n}" + ("\n" if text.endswith("\n") else "")
    end = text.rstrip()
    assert end.endswith("}"), "a binding is one JSON object"
    return end[:-1].rstrip() + f',\n  "{key}": {rendered}\n}}' + ("\n" if text.endswith("\n") else "")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--key", required=True, help="name of the audit block, e.g. aCheckoutAsksTwice_20261226")
    parser.add_argument("--reason", required=True, help="what differs in the pinned source, and what does not")
    parser.add_argument("--root", default=str(HERE.parents[1]), help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{5,80}", args.key):
        parser.error("--key is one word of letters, digits and underscores")
    if len(re.sub(r"[^A-Za-z0-9]", "", args.reason)) < 60:
        parser.error("--reason must say what differs and what does not")

    root = Path(args.root).resolve()
    verifier = load_verifier(root)
    projector = root / "scripts/ci/qualification-input-projections.py"
    if projector.exists():
        subprocess.run([sys.executable, str(projector), "--write"], cwd=root, check=True, stdout=subprocess.DEVNULL)

    total = 0
    for round_number in range(MAX_ROUNDS):
        stale: list = []
        said = io.StringIO()
        with contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
            code = verifier.main(stale)
        if code == 0:
            print(f"Every pin holds. {total} restamped under {args.key}.")
            # Its job digests are a reviewer's record, not a pin this tool may write.
            print("If .github/workflows/ci.yml changed, also run: npx vitest run "
                  "tests/unit/requiredCiRunnerRecovery.test.ts (it prints the digest to record).")
            return 0
        if not stale:
            print(said.getvalue(), file=sys.stderr)
            return 1
        by_file: dict = {}
        for item in stale:
            by_file.setdefault(item["binding"], []).append(item)
        for path, items in by_file.items():
            text = path.read_text(encoding="utf-8")
            if round_number == 0 and args.key in json.loads(text):
                print(f"{path.relative_to(root)} already has an audit block named {args.key}; choose another.", file=sys.stderr)
                return 2
            changes = []
            for item in items:
                raw = item["file"].read_bytes()
                current = hashlib.sha256(raw).hexdigest()
                text = restamp(text, item, current, len(raw))
                change = {"path": item["path"], "kind": "sha256", "previous": item["previous"], "current": current}
                if item["previousBytes"] is not None:
                    change |= {"previousBytes": item["previousBytes"], "currentBytes": len(raw)}
                changes.append(change)
                print(f"{path.relative_to(root)}: {item['path']}")
            total += len(changes)
            path.write_text(with_audit(text, args.key, args.reason, changes), encoding="utf-8")
    print("The pins did not settle; one binding pins another in a circle.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
