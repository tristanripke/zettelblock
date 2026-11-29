"""A Windows desktop of its own for the windowed tests (ARCHITECTURE.md 18.3.8).

Windows gives the keyboard focus only to windows of the input desktop, the one the person at the
computer sees. A process started on another desktop of the same window station runs, draws and can
be captured with PrintWindow, but its windows can never become the foreground window of the
person's desktop. Every process it starts inherits its desktop, so starting the test command there
puts every app, web view, zblock and dotnet process of the test there too.

    proc = desktop.start(["python", "test.py"], env)   # on the desktop zb-tests
    for line in proc.stdout: ...
    proc.wait()

One fixed name means that a desktop left by an earlier run is opened again, not made anew, and
Windows removes a desktop once no handle and no process uses it any more.
"""
import atexit
import ctypes
import msvcrt
import os
import subprocess
from ctypes import wintypes

NAME = "zb-tests"
DEFAULT = "Default"

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

GENERIC_ALL = 0x10000000
CREATE_UNICODE_ENVIRONMENT = 0x00000400
STARTF_USESTDHANDLES = 0x00000100
INFINITE = 0xFFFFFFFF
UOI_NAME = 2
STILL_ACTIVE = 259


class STARTUPINFOW(ctypes.Structure):
    _fields_ = [("cb", wintypes.DWORD), ("lpReserved", wintypes.LPWSTR), ("lpDesktop", wintypes.LPWSTR), ("lpTitle", wintypes.LPWSTR),
                ("dwX", wintypes.DWORD), ("dwY", wintypes.DWORD), ("dwXSize", wintypes.DWORD), ("dwYSize", wintypes.DWORD),
                ("dwXCountChars", wintypes.DWORD), ("dwYCountChars", wintypes.DWORD), ("dwFillAttribute", wintypes.DWORD),
                ("dwFlags", wintypes.DWORD), ("wShowWindow", wintypes.WORD), ("cbReserved2", wintypes.WORD),
                ("lpReserved2", ctypes.c_void_p), ("hStdInput", wintypes.HANDLE), ("hStdOutput", wintypes.HANDLE),
                ("hStdError", wintypes.HANDLE)]


class PROCESS_INFORMATION(ctypes.Structure):
    _fields_ = [("hProcess", wintypes.HANDLE), ("hThread", wintypes.HANDLE), ("dwProcessId", wintypes.DWORD),
                ("dwThreadId", wintypes.DWORD)]


user32.CreateDesktopW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p]
user32.CreateDesktopW.restype = wintypes.HANDLE
user32.CloseDesktop.argtypes = [wintypes.HANDLE]
user32.GetThreadDesktop.argtypes = [wintypes.DWORD]
user32.GetThreadDesktop.restype = wintypes.HANDLE
user32.GetUserObjectInformationW.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
kernel32.CreateProcessW.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, wintypes.BOOL, wintypes.DWORD,
                                    ctypes.c_void_p, wintypes.LPCWSTR, ctypes.POINTER(STARTUPINFOW), ctypes.POINTER(PROCESS_INFORMATION)]
kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
kernel32.WaitForSingleObject.restype = wintypes.DWORD
kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.GetCurrentThreadId.restype = wintypes.DWORD

_desktops = {}


def current():
    """The name of the desktop that this process's thread runs on, for example Default."""
    desk = user32.GetThreadDesktop(kernel32.GetCurrentThreadId())
    buf = ctypes.create_unicode_buffer(256)
    needed = wintypes.DWORD()
    if not desk or not user32.GetUserObjectInformationW(desk, UOI_NAME, buf, ctypes.sizeof(buf), ctypes.byref(needed)):
        return ""
    return buf.value


def _open(name):
    """Creates the desktop, or opens it when it exists. The handle stays open until this process ends."""
    if name not in _desktops:
        desk = user32.CreateDesktopW(name, None, None, 0, GENERIC_ALL, None)
        if not desk:
            raise OSError(ctypes.get_last_error(), f"cannot create or open the desktop {name}")
        _desktops[name] = desk
        atexit.register(user32.CloseDesktop, desk)
    return _desktops[name]


class Process:
    """A started command: its id, its output as text lines, and its exit code."""

    def __init__(self, info, stdout):
        self.pid = info.dwProcessId
        self.stdout = stdout
        self.returncode = None
        self._handle = info.hProcess

    def poll(self):
        if self.returncode is None:
            code = wintypes.DWORD()
            kernel32.GetExitCodeProcess(self._handle, ctypes.byref(code))
            if code.value != STILL_ACTIVE:
                self._finish()
        return self.returncode

    def wait(self):
        kernel32.WaitForSingleObject(self._handle, INFINITE)
        self._finish()
        return self.returncode

    def _finish(self):
        if self.returncode is None:
            code = wintypes.DWORD()
            kernel32.GetExitCodeProcess(self._handle, ctypes.byref(code))
            self.returncode = code.value
            kernel32.CloseHandle(self._handle)


def start(argv, env, name=NAME):
    """Starts the command on the desktop with stdout and stderr in one pipe, like
    subprocess.Popen(argv, stdout=PIPE, stderr=STDOUT, text=True), and stdin from the null device."""
    _open(name)
    read_end, write_end = os.pipe()
    null = os.open(os.devnull, os.O_RDONLY)
    out_handle, null_handle = msvcrt.get_osfhandle(write_end), msvcrt.get_osfhandle(null)
    os.set_handle_inheritable(out_handle, True)
    os.set_handle_inheritable(null_handle, True)
    info = STARTUPINFOW()
    info.cb = ctypes.sizeof(STARTUPINFOW)
    info.lpDesktop = f"WinSta0\\{name}"
    info.dwFlags = STARTF_USESTDHANDLES
    info.hStdInput, info.hStdOutput, info.hStdError = null_handle, out_handle, out_handle
    # Windows wants the block sorted by name without regard to case.
    block = "".join(f"{k}={v}\0" for k, v in sorted(env.items(), key=lambda item: item[0].upper())) + "\0"
    environment = ctypes.create_unicode_buffer(block, len(block))
    command = ctypes.create_unicode_buffer(subprocess.list2cmdline(argv))
    created = PROCESS_INFORMATION()
    try:
        if not kernel32.CreateProcessW(None, command, None, None, True, CREATE_UNICODE_ENVIRONMENT, environment, None,
                                       ctypes.byref(info), ctypes.byref(created)):
            os.close(read_end)
            raise OSError(ctypes.get_last_error(), f"cannot start {argv[0]!r} on the desktop {name}")
    finally:
        os.close(write_end)
        os.close(null)
    kernel32.CloseHandle(created.hThread)
    return Process(created, open(read_end, encoding="utf-8", errors="replace"))
