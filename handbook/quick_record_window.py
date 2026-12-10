"""独立的「写记录」窗口：无边框、可拖动、默认置顶，不经过浏览器。

窗口壳用 PySide6 + QtWebEngine（Qt 自带 Chromium），**不用系统 WebView2**：
这台机器上 WebView2 连纯 HTML 都只画出一个白框（实测），而 QtWebEngine 正常。

由独立进程承载（`python -m handbook.quick_record_window <url> <w> <h> <ppid>`），
热键触发时不必依赖任何已打开的浏览器页面；主程序退出后窗口自己也退。

拖动从卡片最上沿到标题区都可发起，正文可以照常选字。
重复触发不再开第二个窗口，而是把已有窗口提到前面（命名互斥量 + 本地端口唤醒）。
"""
from __future__ import annotations

import ctypes
import json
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
    try:
        import psutil

        with open(PID_FILE, "r", encoding="utf-8") as handle:
            owner = json.load(handle)
        if not isinstance(owner, dict):
            return False
        process = psutil.Process(owner["pid"])
        args = process.cmdline()
        if process.create_time() != owner["started"] or len(args) < 2:
            return False
        if os.path.normcase(os.path.abspath(args[1])) != os.path.normcase(os.path.abspath(__file__)):
            return False
        process.terminate()
        process.wait(timeout=2)
    except (ImportError, OSError, ValueError, KeyError, TypeError):
        return False
    except psutil.Error:
        return False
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
        if ON_WINDOWS:
            import _winapi

            try:
                process = _winapi.OpenProcess(0x00100000, False, ppid)  # SYNCHRONIZE
            except OSError as error:
                if error.winerror == 87:  # Parent already exited.
                    on_dead()
                return
            try:
                if _winapi.WaitForSingleObject(process, _winapi.INFINITE) == _winapi.WAIT_OBJECT_0:
                    on_dead()
            finally:
                _winapi.CloseHandle(process)
            return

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
        from PySide6.QtCore import QFile, QIODevice, QObject, Qt, QUrl, Signal, Slot
        from PySide6.QtWebChannel import QWebChannel
        from PySide6.QtGui import QColor
        from PySide6.QtWebEngineCore import QWebEngineScript
        from PySide6.QtWebEngineWidgets import QWebEngineView
        from PySide6.QtWidgets import QApplication, QSizeGrip, QVBoxLayout, QWidget
    except Exception as error:  # noqa: BLE001 - 没装 Qt 就退回浏览器
        print(f"QtWebEngine 不可用：{error}", file=sys.stderr)
        _open_in_browser(url)
        return 0

    class Shell(QWidget):
        wake = Signal()
        parent_gone = Signal()

        def __init__(self):
            super().__init__()
            self.setWindowFlags(Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint | Qt.Tool)
            self.always_on_top = True
            # 让网页绘制带抗锯齿的圆角，系统窗口只负责合成透明像素。
            self.setAttribute(Qt.WA_TranslucentBackground)
            self.setWindowTitle("写记录")
            self.resize(width, height)
            self.setMinimumSize(420, 340)

            layout = QVBoxLayout(self)
            layout.setContentsMargins(0, 0, 0, 0)
            layout.setSpacing(0)

            self.view = QWebEngineView(self)
            self.view.page().setBackgroundColor(QColor(Qt.transparent))
            self.view.page().windowCloseRequested.connect(self.close)
            layout.addWidget(self.view, 1)

            self.grip = QSizeGrip(self)
            self.grip.setFixedSize(16, 16)
            self.wake.connect(self._raise)
            self.parent_gone.connect(self.close)

        def resizeEvent(self, event):  # noqa: N802
            self.grip.move(self.width() - self.grip.width() - 6,
                           self.height() - self.grip.height() - 6)
            super().resizeEvent(event)

        def set_always_on_top(self, enabled: bool) -> bool:
            if self.always_on_top == enabled:
                return self.always_on_top
            if ON_WINDOWS:
                # 修改原窗口的层级，避免 Qt 切换 flags 时隐藏并重建窗口。
                window = ctypes.c_void_p(int(self.winId()))
                insert_after = ctypes.c_void_p(-1 if enabled else -2)  # HWND_TOPMOST / HWND_NOTOPMOST
                flags = 0x0001 | 0x0002 | 0x0010  # SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
                if not ctypes.windll.user32.SetWindowPos(window, insert_after, 0, 0, 0, 0, flags):
                    return self.always_on_top
            else:
                geometry = self.geometry()
                self.setWindowFlag(Qt.WindowStaysOnTopHint, enabled)
                self.setGeometry(geometry)
                self.show()
            self.always_on_top = enabled
            return self.always_on_top

        def _raise(self):
            self.show()
            self.raise_()
            self.activateWindow()

        def closeEvent(self, event):  # noqa: N802
            QApplication.instance().quit()
            super().closeEvent(event)

    class Bridge(QObject):
        """让卡片控制独立窗口的位置、置顶和关闭。"""

        @Slot(int, int)
        def moveBy(self, dx: int, dy: int) -> None:  # noqa: N802 - 给 JS 调的驼峰名
            shell.move(shell.x() + int(dx), shell.y() + int(dy))

        @Slot(result=bool)
        def isAlwaysOnTop(self) -> bool:  # noqa: N802
            return shell.always_on_top

        @Slot(bool, result=bool)
        def setAlwaysOnTop(self, enabled: bool) -> bool:  # noqa: N802
            return shell.set_always_on_top(enabled)

        @Slot()
        def closeWindow(self) -> None:  # noqa: N802
            shell.close()

    app = QApplication(sys.argv)
    shell = Shell()
    bridge = Bridge()
    channel = QWebChannel(shell.view.page())
    channel.registerObject("hb", bridge)
    shell.view.page().setWebChannel(channel)
    # Inject Qt's bundled client into the page instead of asking HTTP to load a qrc URL.
    channel_client = QFile(":/qtwebchannel/qwebchannel.js")
    if channel_client.open(QIODevice.ReadOnly):
        script = QWebEngineScript()
        script.setName("handbook-quick-webchannel")
        script.setInjectionPoint(QWebEngineScript.DocumentCreation)
        script.setWorldId(QWebEngineScript.MainWorld)
        script.setSourceCode(bytes(channel_client.readAll()).decode("utf-8"))
        shell.view.page().scripts().insert(script)
        channel_client.close()
    shell.view.load(QUrl(url))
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

    try:
        import psutil

        with open(PID_FILE, "w", encoding="utf-8") as handle:
            json.dump({"pid": os.getpid(), "started": psutil.Process().create_time()}, handle)
    except (ImportError, OSError):
        pass

    threading.Thread(target=serve, name="quick-record-singleton", daemon=True).start()
    _watch_parent(ppid, shell.parent_gone.emit)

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
