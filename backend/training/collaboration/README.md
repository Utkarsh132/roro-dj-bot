# Shared training data contract

Ashu edits `technical/`. Snehil edits `creative/`. Each directory has exactly three UTF-8 JSONL files. A line is one complete JSON object. A blank file is allowed when a track has no preference records. Use Python 3.10+ and run these commands from the repository root.

```sh
python3 backend/training/collaboration/dataset.py validate
python3 -m unittest discover -s backend/training/collaboration/tests -q
```

On Windows with the standard Python launcher, use `py -3` in place of `python3`. These checks use the Python standard library. The source loader and unit tests need no hosted service, model or GPU.

## What to edit

In `examples.jsonl`, one record is a conversation you want the chatbot to imitate. Include only messages you can publish to the private repository. Use a permanent lowercase ID with a track prefix, such as `technical-my-topic-001` or `creative-my-topic-001`. Begin with `user`, alternate `user` and `assistant`, and end with `assistant`. For a multi-turn example, check every assistant turn. The model learns from the earlier answer too if masking is disabled, and earlier text still conditions the final answer when masking is enabled.

```json
{"id":"technical-stage-tempo-001","messages":[{"role":"user","content":"How many beats are in three bars of 4/4?"},{"role":"assistant","content":"Twelve quarter-note beats, because 3 × 4 = 12."}]}
```

Put one matching record in `metadata.jsonl` for every example or preference. The example ID stays the same if you revise its wording.

```json
{"id":"technical-stage-tempo-001","category":"theory","group_id":"stage-tempo-001","split":"train","source":{"kind":"original","reference":"Author-written scenario and arithmetic","rights":"original"},"review":{"status":"draft","reviewer":null}}
```

| Field | Accepted values and purpose |
| --- | --- |
| `category` | Technical uses `theory`, `terminology`, `equipment`, `troubleshooting`, `measurement`, `clarification`, `evidence`. Creative uses `lyrics`, `revision`, `rhyme`, `imagery`, `perspective`, `structure`, `arrangement`, `directions`, `critique`. |
| `group_id` | Stable lowercase hyphen-separated identifier for one seed question, concept or scenario and all its paraphrases, revisions or translations. Reuse an existing group ID across tracks where relevant. |
| `split` | `train` provides supervised examples. `valid` checks a run during development. `test` is an optional shared benchmark kept out of optimization. Keep all members of a group together. |
| `source` | Allowed `kind` and `rights` pairs are `original` / `original`, `primary-doc` / `original-summary`, and `authorized` / `explicit-permission`. `reference` holds a brief origin note, a public HTTPS primary link with no query or fragment, or the ID of an authorization record stored privately. |
| `review` | Use `{"status":"draft","reviewer":null}` when submitting. Use `quarantined` with a null reviewer for unresolved accuracy, rights or leakage questions in otherwise safe text. Utkarsh alone marks `{"status":"approved","reviewer":"utkarsh"}` after reviewing the diff. The reviewer field records that decision. GitHub access controls and the owner-controlled merge process govern who can approve. |

Verify model- or device-specific claims against the manufacturer or project documentation. Give the relevant section and version in PR notes, then write your own explanation. Store permission records outside Git and identify them in a way that exposes no personal data. A quarantine label never makes sensitive material safe to commit. Keep credentials, recordings, user conversations, reference audio, identifiable details, unreleased third-party lyrics, and copied manuals out of the repository.

## Record criticism separately

Use `preferences.jsonl` for comparisons. Its `messages` alternate roles and end with `user`. Put the two candidate replies only in `chosen` and `rejected`. Explain the tradeoff in `reason` and add a matching metadata record. The exporter excludes the entire preference record. If you also write a supervised example, use a unique ID, reuse the group and split, and check its desired assistant answer explicitly.

```json
{"id":"creative-stage-comparison-001","messages":[{"role":"user","content":"Give one line about leaving in the first person."}],"chosen":"I take my coat before the lights go out.","rejected":"She watched the sun set over a beach.","reason":"The chosen line acts on the prompt in the requested first person."}
```

## Owner-only assembly

Keep a final holdout in a private location outside Git. Each line contains a unique `holdout-…` ID, a group ID, and a user-to-assistant `messages` conversation. For detection, reuse the same group ID if you recognize a candidate group as related to a holdout item; do this comparison privately. Keep all final holdout examples and expected answers away from training contributors and generated bundles. If candidates overlap with the holdout, reject or move those candidates in the contribution set without exposing the holdout. Build the final holdout before tuning and use it for promotion decisions.

Pass a new absolute output directory whose parent exists. Approve at least one train and one validation example before assembling. The starter examples are drafts and require review.

```sh
python3 backend/training/collaboration/dataset.py assemble \
  --holdout '/absolute/path/private-holdout.jsonl' \
  --output '/absolute/path/new-dataset'
python3 backend/training/collaboration/dataset.py verify-bundle '/absolute/path/new-dataset'
```

MLX-LM 0.32.0 reads `train.jsonl`, `valid.jsonl` and optional `test.jsonl`. Its chat dataset reads the `messages` list and applies the model tokenizer's chat template. This export includes only that list for each approved supervised example. It records counts, source hashes and a private holdout fingerprint in `manifest.json`. The fingerprint contains no holdout text. Assembly refuses existing output directories. If a failed export leaves a partial directory, inspect it privately and use a new name. Bundle verification checks contents and hashes. The owner still verifies which source commit produced the bundle before passing its manifest hash to the guarded runner.

The validator checks schema, linkage, roles, duplicate normalized prompts, split crossover by group and normalized text, rejected answers as supervised targets, and some common credential and contact patterns. It cannot certify rights, factual accuracy, privacy, semantic paraphrases or originality. Before approving, read every row, check sources and authorization, and compare the groups to both shared splits and the private holdout. CI runs only the local standard-library checks. Approval and evaluation remain human decisions.
