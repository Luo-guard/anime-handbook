"""Windows 全局快捷键：手账窗口没聚焦时也能唤起「快速写记录」。

做法对齐系统能力，不是浏览器扩展：用 RegisterHotKey 把组合键登记到本进程，
按键会先投递到这里，所以前台是记事本 / 资源管理器 / 别的浏览器时也能收到。

三条平台限制无解，写在这里免得以后当 bug 查：
1. 前台窗口是「以管理员身份运行」的程序时收不到（UIPI 隔离，普通权限进程被过滤）；
2. UAC 提示、锁屏 / 安全桌面不投递；
3. 少数独占全屏（DirectX exclusive）的程序会吞键。

对外只暴露三件事：SERVICE（登记状态）、HUB（推送事件给页面）、
bring_browsers_to_front / open_quick_record_window（把人叫到前面的两种退路）。
"""
from __future__ import annotations

import ctypes
import os
import queue
import subprocess
import sys
import threading
import time
import webbrowser
from ctypes import wintypes
from pathlib import Path

ON_WINDOWS = sys.platform == "win32"

# RegisterHotKey 的修饰键
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

WM_HOTKEY = 0x0312
WM_QUIT = 0x0012
HOTKEY_ID = 0xB10
SW_RESTORE = 9
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

_VK = {
    "Enter": 0x0D, "Space": 0x20, "Escape": 0x1B, "Backspace": 0x08, "Delete": 0x2E,
    "Tab": 0x09, "ArrowUp": 0x26, "ArrowDown": 0x28, "ArrowLeft": 0x25, "ArrowRight": 0x27,
    "Home": 0x24, "End": 0x23, "PageUp": 0x21, "PageDown": 0x22,
}
for _index in range(1, 13):
    _VK[f"F{_index}"] = 0x6F + _index
for _char in "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789":
    _VK[_char] = ord(_char)

_MODIFIERS = {"Ctrl": MOD_CONTROL, "Alt": MOD_ALT, "Shift": MOD_SHIFT, "Win": MOD_WIN, "Meta": MOD_WIN}

# 浏览器主程序名：用来在前台把「已经开着的窗口」叫出来。
_BROWSERS = {
    "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "vivaldi.exe",
    "opera.exe", "chromium.exe", "360se.exe", "360chromex.exe", "qqbrowser.exe",
}


def parse_hotkey(spec: str):
    """把 "Ctrl+Shift+Enter" 解析成 (modifiers, virtual_key)；无效返回 (None, 原因)。"""
    text = str(spec or "").strip()
    if not text:
        return None, "没有绑定按键"
    parts = [part.strip() for part in text.split("+") if part.strip()]
    if not parts:
        return None, "没有绑定按键"
    base, modifier_names = parts[-1], parts[:-1]
    virtual = _VK.get(base) or _VK.get(base.upper()) or _VK.get(base.title())
    if virtual is None:
        return None, f"按键 {base} 不能用于全局快捷键"
    modifiers = 0
    for name in modifier_names:
        flag = _MODIFIERS.get(name.title() if len(name) > 1 else name)
        if flag is None:
            return None, f"修饰键 {name} 不能用于全局快捷键"
        modifiers |= flag
    if not modifiers:
        # 不带修饰键就登记，会把按键从所有程序手里抢走（连打字都不行）。
        return None, "全局快捷键必须带 Ctrl / Alt / Shift / Win"
    return modifiers, virtual


def _user32():
    return ctypes.WinDLL("user32", use_last_error=True)


def _kernel32():
    return ctypes.WinDLL("kernel32", use_last_error=True)


class HotkeyService:
    """一个后台线程守着 RegisterHotKey 的消息循环。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._thread = None
        self._thread_id = 0
        self._active = False
        self._key = ""
        self._error = ""
        self._callback = None

    def status(self) -> dict:
        with self._lock:
            return {
                "active": self._active,
                "key": self._key,
                "error": self._error,
                "supported": ON_WINDOWS,
            }

    def start(self, spec: str, callback) -> dict:
        """登记（或换键）。同一组合键重复调用不会重复登记。"""
        self.stop()
        if not ON_WINDOWS:
            with self._lock:
                self._active, self._key, self._error = False, spec, "只有 Windows 支持全局快捷键"
            return self.status()
        modifiers, virtual = parse_hotkey(spec)
        if modifiers is None:
            with self._lock:
                self._active, self._key, self._error, self._callback = False, spec, str(virtual), None
            return self.status()
        ready = threading.Event()
        thread = threading.Thread(
            target=self._loop,
            args=(spec, modifiers, virtual, callback, ready),
            name="handbook-global-hotkey",
            daemon=True,
        )
        with self._lock:
            self._thread = thread
            self._key = spec
            self._error = ""
            self._active = False
            self._callback = callback
        thread.start()
        ready.wait(2.0)
        return self.status()

    def stop(self) -> None:
        thread = self._thread
        if thread is None:
            return
        thread_id = self._thread_id
        if thread_id:
            try:
                _user32().PostThreadMessageW(thread_id, WM_QUIT, 0, 0)
            except Exception:
                pass
        thread.join(1.5)
        with self._lock:
            self._thread = None
            self._thread_id = 0
            self._active = False

    def _loop(self, spec, modifiers, virtual, callback, ready) -> None:
        user32 = _user32()
        kernel32 = _kernel32()
        user32.RegisterHotKey.restype = wintypes.BOOL
        user32.RegisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.UINT, wintypes.UINT]
        self._thread_id = kernel32.GetCurrentThreadId()
        ok = user32.RegisterHotKey(None, HOTKEY_ID, modifiers | MOD_NOREPEAT, virtual)
        if not ok:
            error = ctypes.get_last_error()
            message = "这个组合键已被别的软件占用，换一个试试" if error == 1409 else f"登记失败（错误码 {error}）"
            with self._lock:
                self._active, self._error = False, message
            ready.set()
            self._thread_id = 0
            return
        with self._lock:
            self._active = True
            self._error = ""
        ready.set()
        message = wintypes.MSG()
        try:
            while user32.GetMessageW(ctypes.byref(message), None, 0, 0) > 0:
                if message.message == WM_HOTKEY and message.wParam == HOTKEY_ID:
                    try:
                        callback()
                    except Exception:
                        pass
        finally:
            user32.UnregisterHotKey(None, HOTKEY_ID)
            with self._lock:
                self._active = False
            self._thread_id = 0


class EventHub:
    """把「按键发生了」推给已经打开的手账页面（SSE 长连接）。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._listeners: set[queue.Queue] = set()
        self._last_client_at = 0.0

    def listen(self) -> queue.Queue:
        listener: queue.Queue = queue.Queue()
        with self._lock:
            self._listeners.add(listener)
            self._last_client_at = time.monotonic()
        return listener

    def drop(self, listener: queue.Queue) -> None:
        with self._lock:
            self._listeners.discard(listener)
            if not self._listeners:
                self._last_client_at = time.monotonic()

    def clients(self) -> int:
        with self._lock:
            return len(self._listeners)

    def seen_recently(self, seconds: float = 4.0) -> bool:
        """刚刚还有页面连着。

        SSE 每 25 秒主动断开一次，EventSource 重连有 1-2 秒空档；只按当前连接数
        判断的话，正好在那段空档里按键就会误开一个新窗口。
        """
        with self._lock:
            return bool(self._last_client_at) and (time.monotonic() - self._last_client_at) < seconds

    def publish(self) -> None:
        with self._lock:
            listeners = list(self._listeners)
        for listener in listeners:
            listener.put("quick-record")


def _process_name(pid: int) -> str:
    kernel32 = _kernel32()
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return ""
    try:
        buffer = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(len(buffer))
        if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
            return buffer.value.rsplit("\\", 1)[-1].lower()
        return ""
    finally:
        kernel32.CloseHandle(handle)


def _top_windows():
    user32 = _user32()
    found = []
    prototype = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def callback(hwnd, _):
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buffer = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buffer, length + 1)
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        found.append((hwnd, pid.value, buffer.value))
        return True

    user32.EnumWindows(prototype(callback), 0)
    return found


def bring_browsers_to_front() -> str:
    """把已经开着的浏览器窗口拉到前台。抢焦点不一定成功，失败就返回空串。"""
    if not ON_WINDOWS:
        return ""
    try:
        windows = _top_windows()
    except Exception:
        return ""
    candidates = []
    for hwnd, pid, title in windows:
        name = _process_name(pid)
        if name not in _BROWSERS:
            continue
        # 标题里带「手账」的优先——多开几个浏览器时先挑对的那扇窗。
        candidates.append((0 if "手账" in title else 1, hwnd, name))
    candidates.sort()
    user32 = _user32()
    for _, hwnd, name in candidates:
        try:
            user32.ShowWindow(hwnd, SW_RESTORE)
            if user32.SetForegroundWindow(hwnd):
                return name
        except Exception:
            continue
    return ""


def _browser_executable() -> str:
    import os
    roots = [
        os.environ.get("ProgramFiles", r"C:\Program Files"),
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
        os.environ.get("LocalAppData", ""),
    ]
    relatives = [
        (r"Google\Chrome\Application\chrome.exe", True),
        (r"Microsoft\Edge\Application\msedge.exe", True),
        (r"BraveSoftware\Brave-Browser\Application\brave.exe", False),
        (r"Vivaldi\Application\vivaldi.exe", False),
    ]
    # LocalAppData 下只有 Chrome 装在默认位置
    for relative, local_only in relatives:
        for root in (roots[:2] if not local_only else roots):
            if not root:
                continue
            path = os.path.join(root, relative)
            if os.path.isfile(path):
                return path
    return ""


GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_APPWINDOW = 0x00040000
HWND_TOPMOST = -1
SWP_SHOWWINDOW = 0x0040
SPI_GETWORKAREA = 0x0030


class _RECT(ctypes.Structure):
    _fields_ = [("left", wintypes.LONG), ("top", wintypes.LONG),
                ("right", wintypes.LONG), ("bottom", wintypes.LONG)]


class _POINT(ctypes.Structure):
    _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG)]


def _work_area():
    rect = _RECT()
    try:
        if _user32().SystemParametersInfoW(SPI_GETWORKAREA, 0, ctypes.byref(rect), 0):
            return rect.left, rect.top, rect.right, rect.bottom
    except Exception:
        pass
    return 0, 0, 1920, 1080


def _cursor_anchor(width: int, height: int) -> tuple[int, int]:
    """把窗口摆在鼠标附近，再夹进工作区，别让它跑到屏幕外面。"""
    point = _POINT()
    try:
        _user32().GetCursorPos(ctypes.byref(point))
    except Exception:
        point.x, point.y = 200, 200
    left, top, right, bottom = _work_area()
    x = point.x - width // 2
    y = point.y - height // 3
    x = max(left + 8, min(x, right - width - 8))
    y = max(top + 8, min(y, bottom - height - 8))
    return int(x), int(y)


def _dress_window(hwnd, width: int, height: int) -> bool:
    """让这个小窗浮在最上面、不占任务栏、落在鼠标旁边。"""
    user32 = _user32()
    try:
        user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.GetWindowLongW.restype = wintypes.LONG
        user32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.LONG]
        user32.SetWindowLongW.restype = wintypes.LONG
        user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int,
                                        ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
        user32.SetWindowPos.restype = wintypes.BOOL
        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        user32.SetForegroundWindow.restype = wintypes.BOOL
        style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE) or 0
        # WS_EX_TOOLWINDOW：不进任务栏、不参与 Alt+Tab。
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, (style | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW)
        x, y = _cursor_anchor(width, height)
        # HWND_TOPMOST 是 -1，传给 c_void_p 必须按指针宽度写全，否则 ctypes 会拒绝。
        user32.SetWindowPos(hwnd, ctypes.c_void_p(0xFFFFFFFFFFFFFFFF),
                            x, y, width, height, SWP_SHOWWINDOW)
        user32.SetForegroundWindow(hwnd)
        return True
    except Exception:
        return False


def _dress_when_ready(existing: set, width: int, height: int) -> None:
    """等窗口出现再收拾它。

    --app 交给已经在运行的浏览器时，新窗口由**别的进程**创建，子进程 PID 靠不住，
    所以按「启动之后新出现的浏览器窗口」来认。Chrome 建窗后还会自己摆一次位置，
    刚出现时改的属性会被它盖掉，所以隔一会儿再补两遍。
    """
    hwnd = None
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and hwnd is None:
        time.sleep(0.12)
        try:
            for candidate, pid, _title in _top_windows():
                if candidate in existing:
                    continue
                if _process_name(pid) in _BROWSERS:
                    hwnd = candidate
                    break
        except Exception:
            return
    if hwnd is None:
        return
    for delay in (0.0, 0.35, 0.9):
        if delay:
            time.sleep(delay)
        _dress_window(hwnd, width, height)


def _spawn_native_window(url: str, width: int, height: int) -> bool:
    """用 Qt 窗口壳开独立进程。"""
    try:
        import importlib.util

        # 窗口壳用 PySide6 + QtWebEngine：系统 WebView2 在这台机器上渲染空白（实测）
        if importlib.util.find_spec("PySide6") is None:
            return False
        script = Path(__file__).with_name("quick_record_window.py")
        if not script.is_file():
            return False
        process = subprocess.Popen(
            [sys.executable, str(script), url, str(width), str(height), str(os.getpid())],
            cwd=str(Path(__file__).resolve().parent.parent),
            close_fds=True,
            creationflags=0x08000000 if ON_WINDOWS else 0,
        )
        LAST_SPAWN.clear()
        LAST_SPAWN.update({"mode": "native", "pid": process.pid, "url": url})
        return True
    except Exception as error:  # noqa: BLE001
        LAST_SPAWN.clear()
        LAST_SPAWN.update({"mode": "native", "error": str(error)})
        return False


# 最近一次拉起窗口的结果，给 /api/quick-record/open 回报用（排查"按了没反应"）
LAST_SPAWN: dict[str, object] = {}


def open_quick_record_window(url: str, width: int = 620, height: int = 520) -> bool:
    """弹一个独立的「写记录」窗口，返回启动请求是否被接受。"""
    LAST_SPAWN.clear()
    # 窗口壳在某些机器上会白屏（WebView2 渲染不出来，连纯 HTML 都画不出）。
    # 遇到这种机器设 ANIME_HANDBOOK_QUICK_WINDOW=browser 强制走浏览器无边框窗口。
    if str(os.environ.get("ANIME_HANDBOOK_QUICK_WINDOW") or "").lower() != "browser":
        if _spawn_native_window(url, width, height):
            return True
    executable = _browser_executable() if ON_WINDOWS else ""
    if executable:
        try:
            existing = {hwnd for hwnd, _, _ in _top_windows()} if ON_WINDOWS else set()
            process = subprocess.Popen(
                [executable, f"--app={url}", f"--window-size={width},{height}"],
                close_fds=True,
                creationflags=0x08000000 if ON_WINDOWS else 0,
            )
            LAST_SPAWN.clear()
            LAST_SPAWN.update({"mode": "browser-app", "pid": process.pid, "url": url})
            if ON_WINDOWS:
                threading.Thread(
                    target=_dress_when_ready,
                    args=(existing, width, height),
                    name="handbook-quick-window",
                    daemon=True,
                ).start()
            return True
        except Exception:
            pass
    try:
        if webbrowser.open(url):
            LAST_SPAWN.clear()
            LAST_SPAWN.update({"mode": "browser", "url": url})
            return True
    except Exception:
        pass
    return False


SERVICE = HotkeyService()
HUB = EventHub()
