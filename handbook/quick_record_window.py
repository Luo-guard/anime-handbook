"""独立的「写记录」窗口：无边框、可拖动、置顶，不经过浏览器。

由一个独立进程承载（`python -m handbook.quick_record_window <url>`），
这样热键触发时不必依赖任何已打开的浏览器页面；进程退出即窗口关闭。

拖动只认 `.quick-drag-handle` 这条顶栏：整窗可拖会让文本框没法选中文字。
重复按热键时不再开第二个窗口，而是把已有窗口提到前面（本地端口做单实例）。
"""
from __future__ import annotations

import ctypes
import socket
import subprocess
import time
import webbrowser
import sys
import threading

ON_WINDOWS = sys.platform == "win32"
MUTEX_NAME = "Local\\AnimeHandbookQuickRecord"
ERROR_ALREADY_EXISTS = 183
SINGLETON_HOST = "127.0.0.1"
# 43127 主服务 / 43128 局域网图库 / 43129 图库回环口都在用，别撞上
SINGLETON_PORT = 43131
HANDLE_SELECTOR = ".quick-drag-handle"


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


def _serve_singleton(window):
    """占住本地端口，供后来者发「把窗口叫到前面」的信号。"""
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        server.bind((SINGLETON_HOST, SINGLETON_PORT))
    except OSError:
        server.close()
        return None
    server.listen(4)

    def loop() -> None:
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
                try:
                    window.show()
                    window.on_top = True
                except Exception:  # noqa: BLE001 - 窗口正在销毁时忽略
                    pass

    threading.Thread(target=loop, name="quick-record-singleton", daemon=True).start()
    return server


def _page_ready(window, deadline_seconds: float = 9.0) -> bool:
    """窗口出现后确认页面真的画出来了：WebView2 起不来时窗口会是一片白。"""
    deadline = time.time() + deadline_seconds
    while time.time() < deadline:
        try:
            state = window.evaluate_js("document.readyState")
            if state in ("interactive", "complete"):
                return True
        except Exception:  # noqa: BLE001 - 还没 shown / api 未就绪
            pass
        time.sleep(0.4)
    return False


def _open_in_browser(url: str) -> None:
    """兜底：窗口壳渲染不出来时，退回浏览器的无边框窗口。"""
    try:
        from .global_hotkey import _browser_executable, ON_WINDOWS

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


def _ping_existing() -> None:
    """已有实例：发一个字节让它把窗口提到前面。"""
    try:
        with socket.create_connection((SINGLETON_HOST, SINGLETON_PORT), timeout=1.5) as client:
            client.sendall(b"show")
    except OSError:
        pass


def main(argv: list[str]) -> int:
    url = argv[1] if len(argv) > 1 else ""
    if not url:
        print("用法：python -m handbook.quick_record_window <url>", file=sys.stderr)
        return 2
    try:
        width = int(argv[2]) if len(argv) > 2 else 620
        height = int(argv[3]) if len(argv) > 3 else 520
    except ValueError:
        width, height = 620, 520

    mutex = _acquire_mutex()
    if mutex is None:
        # 已经有窗口了：叫到前面即可，不再开第二个
        _ping_existing()
        return 0

    import webview

    # 只允许从顶栏拖动，否则文本区里选字会变成拖窗口
    webview.settings["DRAG_REGION_SELECTOR"] = HANDLE_SELECTOR
    webview.settings["DRAG_REGION_DIRECT_TARGET_ONLY"] = True

    close_hook: dict[str, object] = {}

    class Api:
        def close_window(self) -> None:
            window = close_hook.get("window")
            if window is not None:
                window.destroy()

        def minimize_window(self) -> None:
            window = close_hook.get("window")
            if window is not None:
                window.minimize()

    window = webview.create_window(
        "写记录",
        url,
        width=width,
        height=height,
        frameless=True,
        easy_drag=False,          # 关掉整窗拖动，靠 DRAG_REGION_SELECTOR 指定区域
        on_top=True,
        resizable=True,
        min_size=(420, 360),
        background_color="#f7f5fb",
        js_api=Api(),
    )
    close_hook["window"] = window
    server = _serve_singleton(window)

    def after_start() -> None:
        # 页面没画出来（WebView2 缺运行库 / 显卡合成异常）：关窗，别留一个白框
        if not _page_ready(window):
            try:
                window.destroy()
            except Exception:  # noqa: BLE001
                pass
            _open_in_browser(url)

    try:
        # 必须点名 edgechromium：默认的 winforms 后端会退到 IE 内核，页面直接白屏
        webview.start(after_start, debug=False, gui="edgechromium")
    except Exception:  # noqa: BLE001 - 老机器没有 WebView2 时退回默认后端（可能仍白屏，但至少不崩）
        try:
            webview.start(debug=False)
        except Exception:
            return 1
    finally:
        try:
            server.close()
        except OSError:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
