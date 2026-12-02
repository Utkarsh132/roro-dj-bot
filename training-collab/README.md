# RORO DJ training collaboration

Start with [Ashu’s technical guide](../ashu.md) or [Snehil’s creative guide](../snehil.md). Use Git and Python 3.10 or later for data work. The original starter records are drafts for practice and review.

- [Data contract](../backend/training/collaboration/README.md) for editable files, schema, provenance, splits, validation and assembly.
- [Guarded training](TRAINING.md) for a later owner-reviewed experiment on a compatible Apple Silicon host.
- [Recovery](RECOVERY.md) and [checkpoint manifest](checkpoint.json) for the current local baseline.
- [Promotion](PROMOTION.md) for reviewing and selecting a later adapter.

## Where to work

The private repository is `Utkarsh132/roro-dj-bot`. Its existing default, `codex/full-project-20261111`, remains the application branch. The independent `codex/training-collaboration-20261202` branch is the approved data baseline and the target for contributor pull requests. A single-branch clone keeps older application and evaluation material out of a data-only checkout. Anyone granted repository access can still access the default branch.

Ashu edits `backend/training/collaboration/technical/`. Snehil edits `backend/training/collaboration/creative/`. Keep a short review note in the pull request instead of editing the other track. Utkarsh owns shared files, review statuses, assembly, private promotion evaluations, training runs and serving selection.

## GitHub access

On 2 December 2026, the GitHub API reported a private repository owned by a GitHub Free personal account. The default branch reported `protected: false`. Protection and rulesets endpoints both returned HTTP 403 with a plan limitation. A personal private repository grants collaborators write access. CODEOWNERS provides review routing, and CI provides validation results. Neither enforces a merge gate here. [GitHub branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches) · [Personal repository permissions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/permission-levels-for-a-personal-account-repository)

Use owner-controlled submissions by default. Utkarsh can give each contributor an authorized private copy of the collaboration tree for local work and receive a reviewed patch through an approved private channel. Supply the exact base commit with the copy. A Git bundle created from a **single-branch clone of the collaboration branch** preserves its history without copying the application branch. Recovery bundles and original application files stay with the owner.

```bash
git clone --single-branch --branch codex/training-collaboration-20261202 \
  https://github.com/Utkarsh132/roro-dj-bot.git roro-collaboration
cd roro-collaboration
git bundle create ../roro-collaboration-data-only.bundle HEAD codex/training-collaboration-20261202
git bundle verify ../roro-collaboration-data-only.bundle
```

With that bundle, contributors may clone the local path instead of the GitHub URL in their guide. Utkarsh provides a newly approved bundle or commit when the baseline advances. Use verified GitHub usernames before any access change. If Utkarsh explicitly chooses to grant write access, review the entire repository and the stable-branch risk first, then use **Settings → Collaborators → Add people** and select the verified account. Recheck branch protections before relying on direct contributor GitHub access.

## First review and submission

1. Ask for the contributor’s expected base SHA, changed example IDs, category counts, provenance summary and rubric check.
2. Start from a clean collaboration checkout. Fetch and check the approved base. Create a distinct owner branch and inspect the patch before applying it.

   ```bash
   git status --short
   git fetch origin
   git switch -c codex/utkarsh/integration-first-technical origin/codex/training-collaboration-20261202
   git apply --stat ../technical-review.patch
   git apply --check ../technical-review.patch
   ```

3. Read the patch. Accept only the contributor’s data paths, and look for secrets, user data, third-party material, incorrect evidence, generic targets and split leakage. If clean, run `git am ../technical-review.patch` to preserve authorship. If import conflicts, use `git am --abort` to stop that import and ask for a new patch from the updated base. The alternate creative patch uses its own integration branch.
4. Run both checks. Read the resulting diff and open a PR against `codex/training-collaboration-20261202`. Utkarsh approves provenance and target quality before marking accepted rows approved.

   ```bash
   python3 backend/training/collaboration/dataset.py validate
   python3 -m unittest discover -s backend/training/collaboration/tests -q
   git diff origin/codex/training-collaboration-20261202...HEAD --check
   git diff --stat origin/codex/training-collaboration-20261202...HEAD
   git push -u origin codex/utkarsh/integration-first-technical
   ```

5. Wait for validation and resolve reviews. Utkarsh merges only into the collaboration branch. To reverse a bad merged change, create a new branch from the latest approved baseline, use `git revert <commit-sha>`, review its diff and open a reversal PR. A merge commit needs the reviewed mainline parent, so ask Utkarsh to handle it.

CI runs the validator and its tests on GitHub with a read-only token. CI consumes no production secrets and runs no model downloads or training. Keep strong local review even if CI succeeds.
