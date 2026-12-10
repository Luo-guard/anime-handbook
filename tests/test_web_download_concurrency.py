"""一次下整季时不要把机器打满：同时真正在跑的任务要有上限。"""
import threading
import time

from handbook import web_download as wd


def test_only_limited_tasks_run_at_once(monkeypatch, tmp_path):
    running = []
    peak = []
    lock = threading.Lock()

    def fake_prepare(self):
        return "http://example.invalid/x", "file"

    def fake_download(self, target):
        with lock:
            running.append(self.media_id)
            peak.append(len(running))
        time.sleep(0.3)
        with lock:
            running.remove(self.media_id)

    monkeypatch.setattr(wd.WebTask, "_prepare", fake_prepare)
    monkeypatch.setattr(wd.WebTask, "_download_file", fake_download)

    tasks = [wd.WebTask(index, "http://example.invalid/x", "file", {}, tmp_path / f"t{index}") for index in range(5)]
    for task in tasks:
        task.start()
    for task in tasks:
        task._thread.join(timeout=10)

    assert peak, "任务没有真正跑起来"
    assert max(peak) <= wd.MAX_RUNNING_TASKS, f"并发 {max(peak)} 超过上限 {wd.MAX_RUNNING_TASKS}"
    assert all(task.status == "done" for task in tasks)


def test_resume_waits_for_paused_worker_to_finish(monkeypatch, tmp_path):
    entered = threading.Event()
    release = threading.Event()
    attempts = []

    def prepare(task):
        attempts.append(task.paused)
        if len(attempts) == 1:
            entered.set()
            assert release.wait(2)
            assert task.paused
        return "fixture", "file"

    monkeypatch.setattr(wd.WebTask, "_prepare", prepare)
    monkeypatch.setattr(wd.WebTask, "_download_file", lambda *_args: None)
    task = wd.WebTask(1, "http://example.invalid/x", "file", {}, tmp_path)
    task.start()
    first = task._thread
    try:
        assert entered.wait(2)
        task.pause()
        task.resume()
        assert task.paused
    finally:
        release.set()
        first.join(3)
    task._thread.join(3)
    assert attempts == [False, False]
    assert task.status == "done"


def test_cancel_cleans_partial_files_after_writer_stops(monkeypatch, tmp_path):
    written = threading.Event()
    release = threading.Event()
    destination = tmp_path / "task"
    partial = destination / "video.mp4.part"

    def prepare(task):
        with partial.open("wb") as handle:
            handle.write(b"partial")
            written.set()
            assert release.wait(2)
        return "fixture", "file"

    monkeypatch.setattr(wd.WebTask, "_prepare", prepare)
    task = wd.WebTask(1, "http://example.invalid/x", "file", {}, destination)
    task.start()
    try:
        assert written.wait(2)
        task.cancel(discard_files=True)
        assert partial.exists()
    finally:
        release.set()
        task._thread.join(3)
    assert not destination.exists()
