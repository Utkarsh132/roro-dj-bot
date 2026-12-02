#!/usr/bin/env python3
"""Check review records and export the chat format accepted by MLX-LM 0.32.0."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
FORMAT = "rorodj-supervised-chat-v1"
TRACKS = {
    "technical": {"theory", "terminology", "equipment", "troubleshooting", "measurement", "clarification", "evidence"},
    "creative": {"lyrics", "revision", "rhyme", "imagery", "perspective", "structure", "arrangement", "directions", "critique"},
}
SPLITS = ("train", "valid", "test")
KINDS = {"original": "original", "primary-doc": "original-summary", "authorized": "explicit-permission"}
SLUG = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*\Z")
SHA256 = re.compile(r"[0-9a-f]{64}\Z")
SENSITIVE = re.compile(
    r"\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b|"
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|"
    r"\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|"
    r"sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|hf_[A-Za-z0-9]{20,})\b|"
    r"://[^/@\s]+:[^/@\s]+@|"
    r"\b(?:api[_ -]?key|password|access[_ -]?token)\s*[:=]\s*[\w+/-]{8,}|"
    r"\b\d{3}-\d{2}-\d{4}\b|\+\d{1,3}(?:[ .-]?\d){8,14}\b",
    re.IGNORECASE,
)
MAX_FILE_BYTES = 16 * 1024 * 1024
MAX_LINE_BYTES = 64 * 1024
NOTATION = str.maketrans({"♯": "#", "♭": "b", "−": "-"})


class Invalid(ValueError):
    """Validation failure that can be reported without printing example content."""


def need(condition, location, message):
    if not condition:
        raise Invalid(f"{location}: {message}")


def norm(value):
    text = unicodedata.normalize("NFKC", value).casefold().translate(NOTATION)
    pieces = []
    for index, char in enumerate(text):
        decimal_dot = char == "." and 0 < index < len(text) - 1 and text[index - 1].isdigit() and text[index + 1].isdigit()
        # The normalization must distinguish C from C#, 4/4 from 4 4, and positive from negative gain.
        pieces.append(char if char.isalnum() or char in "#+♮-/" or decimal_dot else " ")
    return " ".join("".join(pieces).split())


def text_field(value, location, maximum=8_000):
    need(isinstance(value, str) and 0 < len(value) <= maximum and value.strip(), location, f"expected nonempty text of at most {maximum} characters")
    need(bool(norm(value)), location, "text must contain letters or numbers")
    need(not SENSITIVE.search(unicodedata.normalize("NFKC", value)), location, "possible private information or credential; remove it from this record")
    return value


def exact(value, keys, location):
    need(isinstance(value, dict) and set(value) == set(keys), location, "expected exactly " + ", ".join(sorted(keys)))


def slug(value, location):
    need(isinstance(value, str) and len(value) <= 96 and SLUG.fullmatch(value), location, "expected a lowercase hyphen-separated ID")
    return value


def reject_duplicate_keys(pairs):
    value = {}
    for key, entry in pairs:
        if key in value:
            raise ValueError
        value[key] = entry
    return value


def parse_json(raw, location):
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=reject_duplicate_keys)
    except (UnicodeError, ValueError, RecursionError):
        raise Invalid(f"{location}: invalid UTF-8 JSON or duplicate keys") from None


def read_file(path):
    need(path.is_file() and not path.is_symlink(), path.name, "expected a regular file")
    with path.open("rb") as stream:
        raw = stream.read(MAX_FILE_BYTES + 1)
    need(len(raw) <= MAX_FILE_BYTES, path.name, "file exceeds the size limit")
    return raw


def jsonl(raw, label):
    for line_no, raw_line in enumerate(raw.splitlines(), start=1):
        location = f"{label}:{line_no}"
        need(0 < len(raw_line) <= MAX_LINE_BYTES, location, "empty or oversized line")
        yield parse_json(raw_line, location), location


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def validate_messages(messages, location, *, final_role="assistant"):
    need(isinstance(messages, list) and 1 <= len(messages) <= 20, location, "expected 1–20 conversation turns")
    for index, message in enumerate(messages):
        turn = f"{location} turn {index + 1}"
        exact(message, {"role", "content"}, turn)
        need(message["role"] == ("user" if index % 2 == 0 else "assistant"), turn, "roles must alternate user and assistant")
        text_field(message["content"], turn)
    need(messages[-1]["role"] == final_role, location, f"last turn must be {final_role}")


def validate_metadata(row, track, location):
    exact(row, {"id", "category", "group_id", "split", "source", "review"}, location)
    slug(row["group_id"], location)
    need(isinstance(row["category"], str) and row["category"] in TRACKS[track], location, "category must belong to this track")
    need(row["split"] in SPLITS, location, "split must be train, valid or test")
    source = row["source"]
    exact(source, {"kind", "reference", "rights"}, location)
    need(isinstance(source["kind"], str) and source["kind"] in KINDS and source["rights"] == KINDS[source["kind"]], location, "source kind and rights do not agree")
    reference = text_field(source["reference"], location, 500)
    if source["kind"] == "primary-doc":
        try:
            url = urlsplit(reference)
        except ValueError:
            raise Invalid(f"{location}: malformed primary documentation URL") from None
        need(url.scheme == "https" and url.hostname and "." in url.hostname and not (url.username or url.password or url.query or url.fragment),
             location, "primary documentation requires a public HTTPS URL with no credentials, query or fragment")
    review = row["review"]
    exact(review, {"status", "reviewer"}, location)
    need(review in (
        {"status": "draft", "reviewer": None}, {"status": "quarantined", "reviewer": None},
        {"status": "approved", "reviewer": "utkarsh"},
    ), location, "invalid review status or reviewer")


class Leakage:
    def __init__(self):
        self.groups = {}
        self.turns = {}
        self.prompts = set()
        self.preferences = set()
        self.targets = set()
        self.rejections = set()

    def add(self, messages, split, location, *, group=None, preference=None):
        if group is not None:
            previous_split = self.groups.setdefault(group, split)
            need(previous_split == split, location, "related group crosses splits")
        prompt_messages = messages if preference else messages[:-1]
        prompt = tuple((turn["role"], norm(turn["content"])) for turn in prompt_messages)
        if preference is None:
            need(prompt not in self.prompts, location, "duplicate conversation prompt")
            self.prompts.add(prompt)
        texts = [(turn["role"], turn["content"]) for turn in messages]
        if preference:
            texts.extend((("assistant", preference["chosen"]), ("assistant", preference["rejected"])))
            rejected = norm(preference["rejected"])
            choice = (prompt, frozenset((norm(preference["chosen"]), rejected)))
            need(choice not in self.preferences, location, "duplicate preference comparison")
            self.preferences.add(choice)
            need(rejected not in self.targets, location, "rejected preference answer is a supervised target")
            self.rejections.add(rejected)
        elif split != "holdout":
            for role, value in texts:
                if role == "assistant":
                    target = norm(value)
                    need(target not in self.rejections, location, "rejected preference answer is a supervised target")
                    self.targets.add(target)
        for _, value in texts:
            standardized = norm(value)
            previous_split = self.turns.setdefault(standardized, split)
            need(previous_split == split, location, "normalized prompt or answer crosses splits")


def load_contributions(contributions, leakage):
    approved = {split: [] for split in SPLITS}
    hashes = {}
    counts = Counter()
    for track in TRACKS:
        path = contributions / track
        names = ("examples.jsonl", "metadata.jsonl", "preferences.jsonl")
        need(path.is_dir() and not path.is_symlink() and {child.name for child in path.iterdir()} == set(names),
             track, "directory must contain only examples, metadata and preferences JSONL files")
        arrays = {}
        for name in names:
            label = f"{track}/{name}"
            raw = read_file(path / name)
            hashes[label] = digest(raw)
            arrays[name] = list(jsonl(raw, label))
        metadata = {}
        for row, loc in arrays["metadata.jsonl"]:
            validate_metadata(row, track, loc)
            identifier = slug(row["id"], loc)
            need(identifier.startswith(track + "-") and identifier not in metadata, loc, "metadata ID must be unique and prefixed by track")
            metadata[identifier] = row
        seen = set()
        for name in ("examples.jsonl", "preferences.jsonl"):
            for row, loc in arrays[name]:
                preference = name == "preferences.jsonl"
                keys = {"id", "messages", "chosen", "rejected", "reason"} if preference else {"id", "messages"}
                exact(row, keys, loc)
                identifier = slug(row["id"], loc)
                need(identifier in metadata and identifier not in seen, loc, "each example or preference needs one matching metadata row")
                seen.add(identifier)
                meta = metadata[identifier]
                messages = row["messages"]
                validate_messages(messages, loc, final_role="user" if preference else "assistant")
                if preference:
                    for key in ("chosen", "rejected", "reason"):
                        text_field(row[key], loc)
                    need(norm(row["chosen"]) != norm(row["rejected"]), loc, "chosen and rejected answers must differ")
                leakage.add(messages, meta["split"], loc, group=meta["group_id"], preference=row if preference else None)
                status = meta["review"]["status"]
                counts[(track, name, status)] += 1
                if not preference and status == "approved":
                    approved[meta["split"]].append((identifier, {"messages": messages}))
        need(seen == set(metadata), track, "metadata contains an ID with no example or preference")
    need(sum(counts.values()) > 0, "contributions", "at least one record is required")
    return approved, hashes, counts


def validate_holdout(path, leakage):
    need(not path.is_symlink(), "holdout", "expected a regular external file")
    path = path.resolve()
    need(not path.is_relative_to(REPO), "holdout", "final holdout must be outside the repository")
    raw = read_file(path)
    seen = set()
    for row, loc in jsonl(raw, "holdout"):
        exact(row, {"id", "group_id", "messages"}, loc)
        identifier = slug(row["id"], loc)
        need(identifier.startswith("holdout-") and identifier not in seen, loc, "holdout ID must be unique and start with holdout-")
        seen.add(identifier)
        validate_messages(row["messages"], loc)
        leakage.add(row["messages"], "holdout", loc, group=slug(row["group_id"], loc))
    need(bool(seen), "holdout", "expected at least one private holdout example")
    return digest(raw)


def write_jsonl(path, rows):
    raw = "".join(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n" for row in rows).encode("utf-8")
    with path.open("xb") as stream:
        stream.write(raw)
    return {"count": len(rows), "sha256": digest(raw)}


def assemble(contributions, holdout, output):
    leakage = Leakage()
    holdout_hash = validate_holdout(holdout, leakage)
    approved, hashes, _ = load_contributions(contributions, leakage)
    need(bool(approved["train"]) and bool(approved["valid"]), "assembly", "requires owner-approved train and valid examples")
    need(not output.resolve().is_relative_to(REPO), "assembly", "output must be outside the repository")
    need(not output.exists() and not output.is_symlink(), "assembly", "output already exists; choose a different directory")
    output.mkdir(mode=0o700, exist_ok=False)
    files = {}
    for split, rows in approved.items():
        if rows:
            name = f"{split}.jsonl"
            sorted_rows = [row for _identifier, row in sorted(rows)]
            files[name] = write_jsonl(output / name, sorted_rows)
    manifest = {"format": FORMAT, "files": files, "source_sha256": hashes, "holdout_sha256": holdout_hash}
    with (output / "manifest.json").open("x", encoding="utf-8") as stream:
        stream.write(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    verify_bundle(output)
    print("Approved supervised export " + ", ".join(f"{name}={entry['count']}" for name, entry in sorted(files.items())))


def sha_field(value, location):
    need(isinstance(value, str) and SHA256.fullmatch(value), location, "expected lowercase SHA-256")


def verify_bundle(path):
    manifest = parse_json(read_file(path / "manifest.json"), "manifest.json")
    exact(manifest, {"format", "files", "source_sha256", "holdout_sha256"}, "manifest.json")
    need(manifest["format"] == FORMAT, "manifest", "unknown format")
    sha_field(manifest["holdout_sha256"], "manifest holdout")
    source = manifest["source_sha256"]
    exact(source, {f"{track}/{name}.jsonl" for track in TRACKS for name in ("examples", "metadata", "preferences")}, "manifest source")
    for value in source.values():
        sha_field(value, "manifest source")
    names = {"train.jsonl", "valid.jsonl", "test.jsonl"}
    files = manifest["files"]
    need(isinstance(files, dict) and {"train.jsonl", "valid.jsonl"} <= set(files) <= names,
         "manifest files", "expected train and valid files plus optional test")
    need({child.name for child in path.iterdir()} == set(files) | {"manifest.json"}, "bundle", "unexpected or missing files")
    leakage = Leakage()
    for name in sorted(files):
        entry = files[name]
        exact(entry, {"sha256", "count"}, name)
        sha_field(entry["sha256"], name)
        need(type(entry["count"]) is int and entry["count"] > 0, name, "manifest count must be a positive integer")
        raw = read_file(path / name)
        need(digest(raw) == entry["sha256"], name, "file digest does not match manifest")
        count = 0
        for row, location in jsonl(raw, name):
            exact(row, {"messages"}, location)
            validate_messages(row["messages"], location)
            leakage.add(row["messages"], name.removesuffix(".jsonl"), location)
            count += 1
        need(count == entry["count"], name, "row count does not match manifest")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    validation = commands.add_parser("validate")
    validation.add_argument("--contributions", type=Path, default=HERE)
    validation.add_argument("--holdout", type=Path)
    assembly = commands.add_parser("assemble")
    assembly.add_argument("--contributions", type=Path, default=HERE)
    assembly.add_argument("--holdout", type=Path, required=True)
    assembly.add_argument("--output", type=Path, required=True)
    verify = commands.add_parser("verify-bundle")
    verify.add_argument("directory", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "validate":
            leakage = Leakage()
            if args.holdout:
                validate_holdout(args.holdout, leakage)
            _, _, counts = load_contributions(args.contributions, leakage)
            for (track, name, status), count in sorted(counts.items()):
                print(f"{track}/{name}: {count} {status}")
            print("Validation passed. Rights, factual accuracy, and paraphrase grouping still require human review.")
        elif args.command == "assemble":
            assemble(args.contributions, args.holdout, args.output)
        else:
            verify_bundle(args.directory)
            print("Bundle format, counts, checksums and normalized split separation verified.")
    except (Invalid, OSError) as exc:
        print(f"Validation stopped: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
