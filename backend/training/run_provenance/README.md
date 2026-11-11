# Training run provenance

Updated 6 October 2026. `write_run_provenance.py` records dataset/manifest hashes, model ID/revision, builder/wrapper hashes, Git revision where available, MLX versions, adapter hash, log path and license-review status. `dashboard/train_logged.sh` writes sidecars for its runs; the separate history wrapper records the v5 pilot.

## v5-history

[v5-history.json](v5-history.json) records the pinned model revision `549bd405037d98ba91de026f851569932fd73d3b`, 342/133/132 data rows, 400 iterations, rank 8/eight layers, sequence length 512, learning rate 1e-5, seed 17 and prompt masking. Final assistant-only validation loss: 0.295; training completion is recorded in the log/dashboard.

Its current record has `license_review_status: unreviewed` and `release_eligible: false`. App evaluation found production/lyric regressions and provider errors. The local preview subsequently selected the base model without this adapter. See [test results](../../evaluation/test-results-2026-10-04.md).

The [6 October unchanged-runtime comparison](../../evaluation/test-results-2026-10-06.md) completed 31 replies for each model without provider errors; v5 did not establish a quality advantage over base. It stays experimental and its release eligibility was not changed. New knowledge cards and held-out workflow examples were not added to training. Actual serving commands/settings, source snapshots and adapter hash are recorded in [runtime provenance](../../evaluation/runtime-provenance-2026-10-06.json).

The source/model license evidence in the sidecar does not substitute for independent distribution/data-rights review. Project-authored summaries/exercises and linked source materials have different rights; a source URL is not blanket permission to reuse its media.

## Historical v1–v4

These runs predate sidecars. Their configs/logs are partial evidence; exact source revisions and completed license review were not recorded. Preserve their original artifacts. Their unmasked loss is not comparable with the assistant-only v5 loss.

## Future runs

Pin model/data/code/settings and retain hashes, source records, reviewer status and the actual serving configuration used for evaluation. Use a new run identity instead of overwriting completed adapters/logs. Keep dataset topics/task families separate and record inherited overlap limitations.

Training completion, validation loss and serving selection are separate states. Future release eligibility requires reviewed rights/provenance and a passed application evaluation with independent music-domain review. Additional training is planned after the current production/lyric failures have reviewed examples and acceptance criteria.
