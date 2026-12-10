"""独立的「写记录」窗口：无边框、可拖动、置顶，不经过浏览器。

窗口壳用 PySide6 + QtWebEngine（Qt 自带 Chromium），**不用系统 WebView2**：
这台机器上 WebView2 连纯 HTML 都只画出一个白框（实测），而 QtWebEngine 正常。

由独立进程承载（`python -m handbook.quick_record_window <url> <w> <h> <ppid>`），
热键触发时不必依赖任何已打开的浏览器页面；主程序退出后窗口自己也退。

拖动只由顶部那条原生栏负责：网页里选字不受影响。
重复触发不再开第二个窗口，而是把已有窗口提到前面（命名互斥量 + 本地端口唤醒）。
"""
from __future__ import annotations

import ctypes
import os
import socket
import subprocess
import sys
import threading
import webbrowser

ON_WINDOWS = sys.platform == "win32"
MUTEX_NAME = "Local\\AnimeHandbookQuickRecord"
ERROR_ALREADY_EXISTS = 183
SINGLETON_HOST = "127.0.0.1"
# 43127 主服务 / 43128 局域网图库 / 43129 图库回环口都在用，别撞上
SINGLETON_PORT = 43131
BAR_HEIGHT = 34
PID_FILE = os.path.join(os.environ.get("TEMP") or os.environ.get("TMP") or ".", "anime-handbook-quick-record.pid")


def _acquire_mutex():
    """Windows 命名互斥量：进程退出（哪怕崩溃）系统自动释放，比端口可靠。

    Windows 上 SO_REUSEADDR 允许重复 bind 到同一端口，拿它当单实例锁会失效——这里踩过。
    """
    if not ON_WINDOWS:
        return object()
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    if not handle:
        return object()
    if kernel32.GetLastError() == ERROR_ALREADY_EXISTS:
        kernel32.CloseHandle(handle)
        return None
    return handle


def _ping_existing() -> bool:
    """已有实例：发一个字节让它把窗口提到前面。返回是否真的连上了。"""
    try:
        with socket.create_connection((SINGLETON_HOST, SINGLETON_PORT), timeout=1.2) as client:
            client.sendall(b"show")
        return True
    except OSError:
        return False


def _take_over_stale() -> bool:
    """老窗口没响应（白屏、卡死、刚被强杀）：按 pid 文件把它收掉，再重新占锁。

    没有这一步，一次失败就会把单实例锁永久占住——之后每次按热键都静默退出，
    表现就是「快捷键怎么按都没反应」。
    """
    import time

    try:
        with open(PID_FILE, "r", encoding="utf-8") as handle:
            pid = int(handle.read().strip() or 0)
    except (OSError, ValueError):
        return False
    if pid <= 0:
        return False
    try:
        os.kill(pid, 15)
    except OSError:
        pass
    time.sleep(0.6)
    try:
        os.remove(PID_FILE)
    except OSError:
        pass
    return True


def _open_in_browser(url: str) -> None:
    """兜底：窗口壳起不来时，退回浏览器的无边框窗口。"""
    try:
        from .global_hotkey import _browser_executable

        executable = _browser_executable() if ON_WINDOWS else ""
        if executable:
            subprocess.Popen(
                [executable, f"--app={url}", "--window-size=620,520"],
                close_fds=True,
                creationflags=0x08000000 if ON_WINDOWS else 0,
            )
            return
    except Exception:  # noqa: BLE001
        pass
    try:
        webbrowser.open(url)
    except Exception:  # noqa: BLE001
        pass


def _watch_parent(ppid: int, on_dead) -> None:
    """主程序退了就别留一个孤儿窗口。"""
    if ppid <= 0:
        return

    def loop() -> None:
        import time

        while True:
            time.sleep(2.0)
            try:
                os.kill(ppid, 0)
            except OSError:
                on_dead()
                return

    threading.Thread(target=loop, name="quick-record-parent-watch", daemon=True).start()


def main(argv: list[str]) -> int:
    url = argv[1] if len(argv) > 1 else ""
    if not url:
        print("用法：python -m handbook.quick_record_window <url> [宽] [高] [父进程号]", file=sys.stderr)
        return 2
    try:
        width = int(argv[2]) if len(argv) > 2 else 620
        height = int(argv[3]) if len(argv) > 3 else 520
    except ValueError:
        width, height = 620, 520
    try:
        ppid = int(argv[4]) if len(argv) > 4 else 0
    except ValueError:
        ppid = 0

    mutex = _acquire_mutex()
    if mutex is None:
        # 已经有窗口：能唤醒就把窗口叫到前面；唤醒不了说明它已经僵住，接管
        if _ping_existing():
            return 0
        if _take_over_stale():
            mutex = _acquire_mutex()
        if mutex is None:
            return 0

    try:
        from PySide6.QtCore import Qt, QTimer, QUrl, Signal
        from PySide6.QtGui import QColor
        from PySide6.QtWebEngineWidgets import QWebEngineView
        from PySide6.QtWidgets import (
            QApplication, QHBoxLayout, QLabel, QSizeGrip, QToolButton, QVBoxLayout, QWidget,
        )
    except Exception as error:  # noqa: BLE001 - 没装 Qt 就退回浏览器
        print(f"QtWebEngine 不可用：{error}", file=sys.stderr)
        _open_in_browser(url)
        return 0

    class DragBar(QWidget):
        """顶部原生栏：按住就能拖窗口，右边一个关闭键。"""

        def __init__(self, on_close):
            super().__init__()
            self._offset = None
            self.setObjectName("bar")
            self.setAttribute(Qt.WA_StyledBackground, True)   # 否则 QWidget 子类不吃 stylesheet 背景
            self.setFixedHeight(BAR_HEIGHT)
            self.setStyleSheet(
                "QWidget#bar { background:#f3f0f9; border-bottom:1px solid #e2dcee; }"
            )
            row = QHBoxLayout(self)
            row.setContentsMargins(10, 0, 6, 0)
            row.setSpacing(6)
            title = QLabel("写记录")
            title.setStyleSheet("color:#6b6678; font-size:12px;")
            row.addWidget(title)
            row.addStretch(1)
            close = QToolButton()
            close.setText("×")
            close.setCursor(Qt.PointingHandCursor)
            close.setStyleSheet(
                "QToolButton { border:0; color:#6b6678; font-size:16px; padding:0 6px; }"
                "QToolButton:hover { background:#e6e0f0; border-radius:7px; }"
            )
            close.clicked.connect(on_close)
            row.addWidget(close)

        def mousePressEvent(self, event):  # noqa: N802 - Qt 命名
            if event.button() == Qt.LeftButton:
                self._offset = event.globalPosition().toPoint() - self.window().frameGeometry().topLeft()
                event.accept()

        def mouseMoveEvent(self, event):  # noqa: N802
            if self._offset is not None and event.buttons() & Qt.LeftButton:
                self.window().move(event.globalPosition().toPoint() - self._offset)
                event.accept()

        def mouseReleaseEvent(self, event):  # noqa: N802
            self._offset = None

    class Shell(QWidget):
        wake = Signal()

        def __init__(self):
            super().__init__()
            self.setWindowFlags(Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint | Qt.Tool)
            self.resize(width, height)
            self.setMinimumSize(420, 340)

            layout = QVBoxLayout(self)
            layout.setContentsMargins(0, 0, 0, 0)
            layout.setSpacing(0)
            self.bar = DragBar(self.close)
            layout.addWidget(self.bar)

            self.view = QWebEngineView(self)
            self.view.page().setBackgroundColor(QColor("#f7f5fb"))
            self.view.load(QUrl(url))
            self.view.page().windowCloseRequested.connect(self.close)
            layout.addWidget(self.view, 1)

            self.grip = QSizeGrip(self)
            self.grip.setFixedSize(16, 16)
            self.wake.connect(self._raise)

        def resizeEvent(self, event):  # noqa: N802
            self.grip.move(self.width() - 16, self.height() - 16)
            super().resizeEvent(event)

        def _raise(self):
            self.show()
            self.raise_()
            self.activateWindow()

        def closeEvent(self, event):  # noqa: N802
            QApplication.instance().quit()
            super().closeEvent(event)

    try:
        with open(PID_FILE, "w", encoding="utf-8") as handle:
            handle.write(str(os.getpid()))
    except OSError:
        pass

    app = QApplication(sys.argv)
    shell = Shell()
    shell.show()
    shell.raise_()
    shell.activateWindow()

    def serve() -> None:
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            server.bind((SINGLETON_HOST, SINGLETON_PORT))
        except OSError:
            server.close()
            return
        server.listen(4)
        while True:
            try:
                connection, _ = server.accept()
            except OSError:
                return
            with connection:
                try:
                    connection.recv(16)
                except OSError:
                    pass
                shell.wake.emit()

    threading.Thread(target=serve, name="quick-record-singleton", daemon=True).start()
    _watch_parent(ppid, lambda: QTimer.singleShot(0, app.quit))

    code = app.exec()
    try:
        os.remove(PID_FILE)
    except OSError:
        pass
    try:
        if ON_WINDOWS:
            ctypes.windll.kernel32.CloseHandle(mutex)
    except Exception:  # noqa: BLE001
        pass
    return code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
