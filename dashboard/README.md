---
title: roroDJ Training Dashboard
emoji: 🎛️
colorFrom: indigo
colorTo: pink
sdk: gradio
app_file: app.py
pinned: false
---

# roroDJ training dashboard

The dashboard charts LoRA loss, throughput, train/validation gap, historical evaluations, chat scorecards, dataset mix and run configs. Data comes from `DASH_DATA_REPO` when configured, or local `./data`. `push.py` synchronizes data when explicitly run.

## Recorded status — 6 October 2026

- v1: 400 iterations; v2/v3/v4: 800 each. Their metrics are historical.
- `data/runs/v5-history/` contains a finished 400-iteration source-conditioned pilot. Final validation loss 0.295 uses assistant-only prompt masking and is **not comparable with older unmasked losses**.
- v5 remains experimental. The latest local chatbot preview used base Gemma without an adapter after targeted application comparisons.
- The backend's 200-message benchmark is completed: 190 successes, ten original provider errors; all ten completed on retry. The full result is in [the test report](../backend/evaluation/test-results-2026-10-04.md).
- Dashboard `eval.json` and `chat_scorecard.json` are historical inputs. This documentation update does not populate them with new scores or claim that all new backend captures are visualized.
- The separate 6 October workflow comparison completed 31 replies each for base/v5 without provider errors. Agent rubric review favored base; v5 remains experimental. See [current app results](../backend/evaluation/test-results-2026-10-06.md). These are application-level results, not new dashboard loss scores.

## Local use

From this directory, install `requirements.txt` into an isolated environment and run `python -m app`. Use the configured data source consistently when comparing charts. Website/dashboard publication is a separate action and was not performed in this update.

## Interpreting charts

Compare only runs with compatible dataset/model/objective/settings. A small train/validation gap can coexist with template overlap and poor real-world advice. Loss, throughput and automatic keyword flags are not independent music-quality or release scores.

Generation-time category tags are preferred; text matching is a fallback for older datasets. A run ending successfully establishes training completion, not approval to serve its adapter.

## Training records and next work

`train_logged.sh` preserves existing run identities, checks candidate overlap metadata and captures provenance. The v5 history pilot uses its separate `backend/training/run_history.sh`. No new training or remote push is part of this documentation update.

The new source collection and held-out workflow capture are available; independent expert/rights review and remaining creative/production precision fixes are next. See [ROADMAP.md](../ROADMAP.md), [evaluation instructions](../backend/evaluation/README.md) and [provenance](../backend/training/run_provenance/README.md).
