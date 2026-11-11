# Emergency Copilot disable — existing controls only

This is a future authorized-operator procedure. No production switch was operated
during preparation. Website accounts, uploads and saved conversations stay intact.

1. Use the website's existing ADMIN-only `/admin/flags` control for `DJ_COPILOT`.
   Set Enabled off / rollout0 and give an audit reason. Do not alter account
   grants, signing keys, passwords, DB contents or unrelated feature flags.
2. The website policy is checked without the generic feature-flag cache on
   protected Copilot entry, during work and at save. Existing session/control
   cancellation must drain active native work; verify its ACK and closed durable
   lease. A disappearing waiting label alone is not cancellation proof.
3. For a persistent deployment-level stop, set
   `RORO_DJ_COPILOT_ENABLED=false` in the website's existing protected environment
   and `RORODJ_COPILOT_ENABLED=false` on the optional API. Perform only the
   authorized app/API graceful restart; preserve API/native cancellation and
   sufficient shutdown grace. Never kill unknown native work or clear its quota
   ledger to free a slot. Keep the rest of the website/worker running.
4. Confirm no new generation is admitted, no cancelled/obsolete answer saves,
   saved history/accounts/media remain, and Lyric Lab shows a clear unavailable
   state while normal pages and feedback remain usable.
5. Recovery is a deliberate activation after verifying private inference,
   website authority and empty/acknowledged capacity. Do not reset daily quotas,
   create extra users, enable forced flags or automatically replay failed drafts.

Normal beta access uses `RORO_DJ_BETA_MODE=false` and the existing signed-in
policy, not a Copilot allowlist. Generic percentage rollout/forced environment
flags must not be used to bypass the explicit Copilot policy. Active/outage
recovery is verified locally in the release evidence; exact intended-host
shutdown/proxy behavior remains a separate check.
