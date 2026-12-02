# Local speech output: assets and notices

Engine: `kokoro==0.9.4`, official source https://github.com/hexgrad/kokoro.
Model: `hexgrad/Kokoro-82M`, revision `f3ff3571791e39611d31c381e3a41a3af07b4987`.
Pretrained American English voices: `af_heart` (RORO Female), `am_michael` (RORO Male).
Official model/voice documentation: https://huggingface.co/hexgrad/Kokoro-82M and its VOICES.md.

The model repository declares Apache-2.0 for these model assets. Kokoro's code license is preserved here. Asset URLs/hashes are pinned in `backend/speech-assets.json`; upstream README/voice documentation, including attribution of upstream training sources, are retained with downloaded assets. No voice cloning or personal reference recordings are used.

The isolated runtime also includes Misaki pronunciation processing, spaCy's MIT-licensed English model and phonemizer-fork, whose GPLv3-or-later notice is preserved here. The espeakng-loader0.2.4 wheel bundles the eSpeak NG fallback library/data but supplies no inspected license file or metadata; exact binary provenance and redistribution/source obligations remain unresolved. See backend/SPEECH_OUTPUT.md. These components are used inside the separate local CPU worker. This local implementation is not a new public-distribution or legal-compliance certification; review applicable redistribution/source obligations before a future release.

Full dependency versions are pinned in `backend/requirements-speech-local.lock.txt`. Licenses of all transitive dependencies remain in the isolated installed distributions. Public deployment and sealed release packages are outside this change.
