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
