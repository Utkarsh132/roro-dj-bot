import threading
import gc
from queue import Queue
from uuid import uuid4
import weakref

import pytest

from app.services.generation_control import GenerationControl, ControlBusy


def generation():
    control = GenerationControl()
    control.engine_thread = threading.get_ident()
    entry = control.claim(uuid4())
    return control, entry


def test_cancel_is_a_request_and_never_an_acknowledgement():
    control, entry = generation()
    class Context:
        stopped = False
        def stop(self):
            self.stopped = True
    context = Context()
    control.bind_context(entry, context)
    control.cancel(entry)
    assert context.stopped
    assert control.snapshot(entry)["state"] == "stopping"
    assert not control.snapshot(entry)["completion_confirmed"]
    with pytest.raises(ControlBusy):
        control.claim(uuid4())


def test_batch_removal_and_synchronization_are_both_required_before_ack():
    control, entry = generation()
    entry.queued = True
    class Batch:
        active = True
        def _find_uids(self, uids):
            return {uids[0]: (2, 0)} if self.active else {}
    batch = Batch()
    queue = Queue()
    entry.batch, entry.uid, entry.queue = batch, 7, queue
    control.cancel(entry)
    syncs = []
    assert control.acknowledge(entry, lambda: syncs.append(True)) is False
    assert not syncs and queue.empty()
    batch.active = False
    def synchronized():
        assert not entry.done.is_set()
        assert queue.empty()
        with pytest.raises(ControlBusy):
            control.claim(uuid4())
        syncs.append(True)
    assert control.acknowledge(entry, synchronized)
    assert syncs == [True]
    assert queue.get_nowait() is None
    assert entry.context is entry.queue is entry.batch is entry.uid is None
    assert control.snapshot(entry)["state"] == "stopped"
    assert control.snapshot(entry)["completion_confirmed"]
    assert control.claim(uuid4()) is not None


def test_failed_gpu_synchronization_keeps_generation_occupied():
    control, entry = generation()
    def failed_sync():
        raise RuntimeError("synthetic device failure")
    with pytest.raises(RuntimeError):
        control.acknowledge(entry, failed_sync)
    assert not entry.done.is_set()
    with pytest.raises(ControlBusy):
        control.claim(uuid4())


def test_http_thread_cannot_acknowledge_queued_work():
    control, entry = generation()
    errors = []
    def other_thread():
        try:
            control.acknowledge(entry, lambda: None)
        except RuntimeError as exc:
            errors.append(type(exc).__name__)
    thread = threading.Thread(target=other_thread)
    thread.start(); thread.join()
    assert errors == ["RuntimeError"] and not entry.done.is_set()


def test_only_never_enqueued_rejections_can_complete_without_engine_work():
    control, entry = generation()
    entry.queued = True
    with pytest.raises(RuntimeError):
        control.acknowledge(entry, lambda: None, no_work=True)
    entry.queued = False
    assert control.acknowledge(entry, lambda: None, no_work=True)


def test_pre_cancelled_context_stops_as_soon_as_engine_creates_it():
    control, entry = generation()
    control.cancel(entry)
    class Context:
        stopped = False
        def stop(self): self.stopped = True
    context = Context()
    control.bind_context(entry, context)
    assert context.stopped and not entry.done.is_set()


def test_completed_records_are_bounded_and_never_evicted_while_active():
    now = [0]
    control = GenerationControl(clock=lambda: now[0], max_entries=1, ttl_seconds=5)
    first = control.claim(uuid4())
    now[0] = 20
    with pytest.raises(ControlBusy):
        control.claim(uuid4())
    control.acknowledge(first, lambda: None, no_work=True)
    with pytest.raises(ControlBusy):
        control.claim(uuid4())
    now[0] += 5
    assert control.claim(uuid4()) is not None


@pytest.mark.parametrize("cancelled", [False, True])
def test_terminal_registry_releases_private_engine_references_and_retains_status(cancelled):
    control, entry = generation()
    class Context:
        prompt = ["synthetic-private-prompt"]
        def stop(self): pass
    class Batch:
        def _find_uids(self, values): return {}
    class Output:
        text = "synthetic-private-output"
    context, batch, queue, output = Context(), Batch(), Queue(), Output()
    control.bind_context(entry, context)
    entry.batch, entry.uid, entry.queue, entry.queued = batch, 7, queue, True
    entry.pending = True
    queue.put(output)
    references = [weakref.ref(value) for value in (context, batch, queue, output)]
    if cancelled:
        control.cancel(entry)
    assert control.acknowledge(entry, lambda: None)
    assert entry.context is entry.queue is entry.batch is entry.uid is None
    assert not entry.pending
    assert control.snapshot(entry)["state"] == ("stopped" if cancelled else "completed")
    assert control.get(entry.id) is entry
    # The HTTP consumer may still own its queue, but the registry must not.
    assert queue.get_nowait() is output
    if cancelled:
        assert queue.get_nowait() is None
    control.cancel(entry)
    assert control.snapshot(entry)["completion_confirmed"] is True
    assert control.acknowledge(entry, lambda: pytest.fail("A terminal replay must not synchronize again"))
    with pytest.raises(RuntimeError, match="Completed generation"):
        control.bind_context(entry, Context())
    del context, batch, queue, output
    gc.collect()
    assert all(reference() is None for reference in references)


def test_readiness_requires_engine_thread_and_is_not_completion_or_warmth():
    control, entry = generation()
    assert not control.engine_ready.is_set()
    failures = []
    def other_thread():
        try:
            control.mark_engine_ready()
        except RuntimeError:
            failures.append(True)
    thread = threading.Thread(target=other_thread)
    thread.start(); thread.join()
    assert failures == [True] and not control.engine_ready.is_set()
    control.mark_engine_ready()
    assert control.engine_ready.is_set()
    assert not control.snapshot(entry)["completion_confirmed"]
