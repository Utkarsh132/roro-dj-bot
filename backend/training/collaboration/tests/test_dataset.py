"""Small standard-library-only tests with synthetic non-music fixtures."""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import dataset


def turns(prompt, answer=None):
    rows = [{"role": "user", "content": prompt}]
    if answer is not None:
        rows.append({"role": "assistant", "content": answer})
    return rows


def write_rows(path, rows):
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")


def meta(identifier, split, category, *, status="approved", group=None):
    return {
        "id": identifier,
        "category": category,
        "group_id": group or identifier,
        "split": split,
        "source": {"kind": "original", "reference": "Dataset test fixture", "rights": "original"},
        "review": {"status": status, "reviewer": "utkarsh" if status == "approved" else None},
    }


def make_fixture(root):
    """Provide an isolated assembly fixture. These rows are never release data."""
    contributions = root / "contributions"
    technical = contributions / "technical"
    creative = contributions / "creative"
    technical.mkdir(parents=True)
    creative.mkdir()
    write_rows(technical / "examples.jsonl", [
        {"id": "technical-approved", "messages": turns("Training fixture question", "An approved training answer")},
        {"id": "technical-draft", "messages": turns("Draft fixture question", "This answer stays out")},
    ])
    write_rows(technical / "metadata.jsonl", [
        meta("technical-approved", "train", "theory"),
        meta("technical-draft", "train", "theory", status="draft"),
    ])
    write_rows(technical / "preferences.jsonl", [])
    write_rows(creative / "examples.jsonl", [
        {"id": "creative-approved", "messages": turns("Validation fixture question", "An approved validation answer")},
        {"id": "creative-test", "messages": turns("Shared test fixture question", "An approved shared test answer")},
    ])
    write_rows(creative / "metadata.jsonl", [
        meta("creative-approved", "valid", "revision"),
        meta("creative-test", "test", "revision"),
        meta("creative-preference", "train", "critique"),
    ])
    write_rows(creative / "preferences.jsonl", [{
        "id": "creative-preference", "messages": turns("Choose between options"),
        "chosen": "The coaching option", "rejected": "The misleading option",
        "reason": "The chosen answer preserves the request.",
    }])
    holdout = root / "private-holdout.jsonl"
    write_rows(holdout, [{
        "id": "holdout-first", "group_id": "unseen-holdout",
        "messages": turns("Private evaluation fixture question", "A private evaluation fixture answer"),
    }])
    return contributions, holdout


class DatasetTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.contributions, self.holdout = make_fixture(self.root)
        self.output = self.root / "export"
        self.path = self.contributions / "technical" / "examples.jsonl"
        self.metadata = self.contributions / "technical" / "metadata.jsonl"

    def read_rows(self, path):
        return [json.loads(row) for row in path.read_text("utf-8").splitlines()]

    def validate(self):
        return dataset.load_contributions(self.contributions, dataset.Leakage())

    def assemble(self):
        with contextlib.redirect_stdout(io.StringIO()):
            dataset.assemble(self.contributions, self.holdout, self.output)

    def test_checked_in_contributions_validate_without_gpu(self):
        _, _, counts = dataset.load_contributions(dataset.HERE, dataset.Leakage())
        self.assertGreater(sum(counts.values()), 0)

    def test_assembly_filters_metadata_drafts_preferences_and_private_holdout(self):
        self.assemble()
        manifest = dataset.verify_bundle(self.output)
        self.assertEqual(set(manifest["files"]), {"train.jsonl", "valid.jsonl", "test.jsonl"})
        self.assertEqual(self.read_rows(self.output / "train.jsonl"), [
            {"messages": turns("Training fixture question", "An approved training answer")},
        ])
        self.assertEqual(manifest["holdout_sha256"], dataset.digest(self.holdout.read_bytes()))
        self.assertFalse((self.output / self.holdout.name).exists())

    def test_assembly_refuses_existing_destination_and_keeps_bytes(self):
        self.assemble()
        before = (self.output / "manifest.json").read_bytes()
        with self.assertRaisesRegex(dataset.Invalid, "output already exists"):
            self.assemble()
        self.assertEqual(before, (self.output / "manifest.json").read_bytes())

    def test_assembly_requires_separate_reviewed_validation(self):
        rows = self.read_rows(self.metadata)
        for row in rows:
            row["review"] = {"status": "draft", "reviewer": None}
        write_rows(self.metadata, rows)
        with self.assertRaisesRegex(dataset.Invalid, "owner-approved"):
            self.assemble()
        self.assertFalse(self.output.exists())

    def test_corrupted_bundle_cannot_verify(self):
        self.assemble()
        (self.output / "train.jsonl").write_text("bad row\n", encoding="utf-8")
        with self.assertRaisesRegex(dataset.Invalid, "file digest"):
            dataset.verify_bundle(self.output)

    def test_unexpected_files_in_data_directory_are_rejected(self):
        (self.path.parent / "notes.txt").write_text("synthetic", encoding="utf-8")
        with self.assertRaisesRegex(dataset.Invalid, "directory must contain only"):
            self.validate()

    def test_duplicate_keys_invalid_roles_empty_and_sensitive_are_rejected(self):
        failures = [
            ('{"id":"technical-approved","id":"technical-draft","messages":[]}\n', "duplicate keys"),
            (json.dumps({"id": "technical-approved", "messages": turns("user prompt")}), "last turn"),
            (json.dumps({"id": "technical-approved", "messages": turns("prompt", "   ")}), "nonempty"),
            (json.dumps({"id": "technical-approved", "messages": turns("Email test", "name＠example.com")}), "possible private"),
        ]
        for raw, reason in failures:
            with self.subTest(reason=reason):
                self.path.write_text(raw + "\n", encoding="utf-8")
                with self.assertRaisesRegex(dataset.Invalid, reason):
                    self.validate()

    def test_related_group_crossing_split_is_rejected(self):
        rows = self.read_rows(self.metadata)
        rows[1]["group_id"] = rows[0]["group_id"]
        rows[1]["split"] = "valid"
        write_rows(self.metadata, rows)
        with self.assertRaisesRegex(dataset.Invalid, "related group crosses splits"):
            self.validate()

    def test_normalized_prompt_cannot_repeat(self):
        rows = self.read_rows(self.path)
        rows[1]["messages"][0]["content"] = "TRAINING fixture Ｑuestion!"
        write_rows(self.path, rows)
        with self.assertRaisesRegex(dataset.Invalid, "duplicate conversation prompt"):
            self.validate()

    def test_heldout_answer_cannot_reappear_under_different_prompt(self):
        rows = self.read_rows(self.holdout)
        rows[0]["messages"][-1]["content"] = "An approved training answer."
        write_rows(self.holdout, rows)
        with self.assertRaisesRegex(dataset.Invalid, "normalized prompt or answer crosses splits"):
            self.assemble()

    def test_rejected_preference_cannot_be_an_assistant_target(self):
        rows = self.read_rows(self.path)
        rows[0]["messages"][-1]["content"] = "The misleading option!"
        write_rows(self.path, rows)
        with self.assertRaisesRegex(dataset.Invalid, "rejected preference answer"):
            self.validate()

    def test_duplicate_preference_comparison_is_rejected(self):
        path = self.contributions / "creative" / "preferences.jsonl"
        metadata = self.contributions / "creative" / "metadata.jsonl"
        rows = self.read_rows(path)
        entry = rows[0]
        reversed_entry = {**entry, "id": "creative-second-preference", "chosen": entry["rejected"], "rejected": entry["chosen"]}
        write_rows(path, [entry, reversed_entry])
        write_rows(metadata, self.read_rows(metadata) + [meta("creative-second-preference", "train", "critique")])
        with self.assertRaisesRegex(dataset.Invalid, "duplicate preference comparison"):
            self.validate()

    def test_normalization_keeps_musical_distinctions(self):
        self.assertEqual(dataset.norm("C♯"), dataset.norm("C#"))
        self.assertNotEqual(dataset.norm("C"), dataset.norm("C#"))
        self.assertEqual(dataset.norm("−3.5 dB"), dataset.norm("-3.5 dB"))
        self.assertNotEqual(dataset.norm("-3.5 dB"), dataset.norm("+3.5 dB"))

    def test_metadata_requires_consistent_review_and_primary_source_format(self):
        initial = self.read_rows(self.metadata)
        write_rows(self.metadata, [{**initial[0], "review": {"status": "approved", "reviewer": None}}, initial[1]])
        with self.assertRaisesRegex(dataset.Invalid, "invalid review"):
            self.validate()
        wrong_source = {"kind": "primary-doc", "reference": "https://example.com/doc?internal=1", "rights": "original-summary"}
        write_rows(self.metadata, [{**initial[0], "source": wrong_source}, initial[1]])
        with self.assertRaisesRegex(dataset.Invalid, "primary documentation requires"):
            self.validate()

    def test_cli_reports_rejection_without_prompt_contents(self):
        marker = "DRAFT CONTENT MUST STAY PRIVATE"
        write_rows(self.path, [{"id": "technical-approved", "messages": turns(marker)}])
        err = io.StringIO()
        with patch.object(sys, "argv", ["dataset.py", "validate", "--contributions", str(self.contributions)]):
            with contextlib.redirect_stderr(err):
                self.assertEqual(dataset.main(), 2)
        self.assertIn("last turn must be assistant", err.getvalue())
        self.assertNotIn(marker, err.getvalue())


if __name__ == "__main__":
    unittest.main()
