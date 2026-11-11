# Separate inference configuration

Actual external inference destination, private routing, intended-host capacity,
availability and TLS are **unverified operator inputs**. No host has been chosen,
purchased or provisioned by preparing this release. No local service or tunnel
has been exposed. The current local model does not remain available when its
Mac sleeps or goes offline.

## Required compatible runtime

The maintained serving implementation is MLX on compatible Apple Silicon/macOS,
not a Linux model image for the small website server. The inspected local runtime
is Python3.12.14, `mlx==0.32.3`, `mlx-lm==0.32.0`. The project-owned wrapper
checks the installed native source hashes and supplies authenticated native
completion acknowledgement/cancellation. Do not bypass those guards or install
an arbitrary "OpenAI-compatible" service that lacks this private control protocol.

Model: `unsloth/gemma-4-E4B-it-UD-MLX-4bit`, snapshot revision
`549bd405037d98ba91de026f851569932fd73d3b`. No adapter or draft model. Existing
settings: temperature0.3; max500 output tokens/pass; prefill512; cache entry
setting4; CLI retained-cache setting536870912bytes; prompt/decode concurrency1;
chat template `{"enable_thinking":false}`. The CLI cache setting is not a total
memory limit. No throughput, RAM-residency or25-second guarantee follows from
these settings. Insertion-cache optimisation and the full latency program remain
deferred; do not enable an unverified experiment to conceal latency.

`inference/scripts/mlx_controlled_server.py` and the matching
`inference/app/services/generation_control.py` are included without weights,
virtual environments or training material. A future authorized operator must
install the pinned runtime, make the exact approved snapshot available, verify
source/model fingerprints and store a separate strong control key in an
owner-only file. Preserve existing secrets when upgrading. Bind native serving
to127.0.0.1:8080, never a public interface. The reviewed launch arguments are:

```text
python inference/scripts/mlx_controlled_server.py
  --control-key-file /operator/private/control.key
  --model /operator/model/snapshots/549bd405037d98ba91de026f851569932fd73d3b
  --host 127.0.0.1 --port 8080 --max-tokens 500
  --prompt-cache-size 4 --prompt-cache-bytes 536870912
  --prefill-step-size 512 --decode-concurrency 1 --prompt-concurrency 1
  --chat-template-args {"enable_thinking":false}
```

This is a launch specification, not an executed command or a model download.

## Private server-to-server route

The prepared route is website→private HTTPS API→API-local forwarder→private TLS
inference gateway→loopback native wrapper. `copilot-api.compose.example.yml`
shares the API network namespace with the forwarding sidecar. Consequently
`RORODJ_MLX_URL=http://127.0.0.1:8080` reaches THAT explicit forwarder, not the
Mac, the Docker host or another container automatically. The forwarder validates
the upstream certificate/name and preserves the existing authenticated control
headers, streaming and cancellation requests. No TLS-skip configuration exists.

The inference gateway binds only a verified private interface and permits only
the verified API peer CIDR. Reuse reviewed existing certificates/CA trust; do not
request new public certificates or change DNS as part of preparation. Restrict
gateway ingress/firewall at the host/network as well. The native control key is
separate from the website bridge key and the website's unchanged `AUTH_SECRET`.
Do not place either server-only key in browser JavaScript, feedback, logs or a
URL. A native gateway example is supplied, but no network has been created.

## Intended-host acceptance still required

Verify matching model/tokenizer/runtime/control source; private TLS and peers;
authenticated `/roro/capabilities`; actual engine readiness; incremental
`/v1/chat/completions` streaming; same-generation cancellation and terminal ACK;
absence of parallel/pending restart; deadline/output accounting; unavailable
provider recovery; and accepted owner/history readback. Native SSE end alone is
not a completed/stopped engine. Use the existing controlled lifecycle, not a
detached provider request that can continue after a user presses Stop.

One global generation and zero queue remain. Publish modest scheduled testing
windows only after actual availability is verified. Busy/quota/outage responses
must preserve drafts. Do not put inference, API audio analysis or builds on the
1-vCPU/2-GB website server without separately measured resource budgets.
