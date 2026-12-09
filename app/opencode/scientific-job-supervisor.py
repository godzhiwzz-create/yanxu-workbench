"""Run one reviewed local experiment. EOF on stdin releases the job on host loss."""
import ctypes
import json
import os
import shutil
import signal
import stat
import subprocess
import sys
import threading
import time

MAX_WORK_BYTES = 256 * 1024 * 1024
MAX_ENTRIES = 8192


class WindowsJob:
    """Assign before releasing the worker's startup pipe; close terminates descendants."""
    def __init__(self, process):
        from ctypes import wintypes as w

        class Basic(ctypes.Structure):
            _fields_ = [
                ("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", w.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", w.DWORD),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", w.DWORD), ("SchedulingClass", w.DWORD),
            ]

        class Extended(ctypes.Structure):
            _fields_ = [
                ("BasicLimitInformation", Basic), ("IoInfo", ctypes.c_uint64 * 6),
                ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t),
            ]

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self.close_handle = kernel.CloseHandle
        self.close_handle.argtypes = [w.HANDLE]
        create = kernel.CreateJobObjectW
        create.argtypes, create.restype = [ctypes.c_void_p, w.LPCWSTR], w.HANDLE
        configure = kernel.SetInformationJobObject
        configure.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
        assign = kernel.AssignProcessToJobObject
        assign.argtypes = [w.HANDLE, w.HANDLE]
        self.handle = create(None, None)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())
        info = Extended()
        info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not configure(self.handle, 9, ctypes.byref(info), ctypes.sizeof(info)) or not assign(self.handle, int(process._handle)):
            error = ctypes.WinError(ctypes.get_last_error())
            self.close()
            raise error

    def close(self):
        if self.handle:
            self.close_handle(self.handle)
            self.handle = None


def emit(**values):
    try:
        print(json.dumps(values), flush=True)
    except (OSError, ValueError):
        pass


def work_within_budget():
    size = entries = 0
    search = ["."]
    while search:
        try:
            with os.scandir(search.pop()) as files:
                for entry in files:
                    entries += 1
                    if entries > MAX_ENTRIES:
                        return False
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except FileNotFoundError:
                        continue
                    if getattr(info, "st_file_attributes", 0) & 0x400:  # Windows reparse point
                        continue
                    if stat.S_ISDIR(info.st_mode):
                        search.append(entry.path)
                    elif stat.S_ISREG(info.st_mode):
                        size += info.st_size
                        if size > MAX_WORK_BYTES:
                            return False
        except FileNotFoundError:
            continue
    return True


WORKER = """
import runpy, subprocess, sys
if sys.stdin.buffer.read(1) != b'1':
    sys.exit(1)
if sys.argv[1] == 'environment':
    sys.exit(subprocess.call([sys.executable, *sys.argv[2:]], stdin=subprocess.DEVNULL))
sys.argv = ['experiment.py']
runpy.run_path('experiment.py', run_name='__main__')
"""


def supervise():
    timeout = float(sys.argv[1])
    mode = sys.argv[2]
    scientific = mode != "environment"
    standard_library = mode != "project"
    lost_parent = threading.Event()
    def watch_parent():
        try:
            os.read(0, 1)
        finally:
            lost_parent.set()
    threading.Thread(target=watch_parent, daemon=True).start()
    options = ["-I", "-X", "utf8", "-B", "-u"]
    if standard_library:
        options.append("-S")
    process = subprocess.Popen(
        [sys.executable, *options, "-c", WORKER, mode, *sys.argv[3:]], stdin=subprocess.PIPE,
        stdout=sys.stderr if scientific else sys.stdout, stderr=sys.stderr, start_new_session=os.name != "nt",
    )
    job = None
    status, code = "failed", None
    try:
        if os.name == "nt":
            job = WindowsJob(process)
        if not lost_parent.is_set():
            process.stdin.write(b'1')
            process.stdin.close()
            if scientific:
                emit(stage="started", python=sys.version.split()[0])
        started = time.monotonic()
        next_budget_check = started
        while not lost_parent.is_set():
            code = process.poll()
            if code is not None:
                status = ("completed" if code == 0 else "failed") if (not scientific or work_within_budget()) else "quota"
                break
            current = time.monotonic()
            if current - started >= timeout:
                status = "timeout"
                break
            if scientific and current >= next_budget_check:
                if not work_within_budget():
                    status = "quota"
                    break
                next_budget_check = current + 1
            lost_parent.wait(0.1)
    finally:
        if os.name == "nt":
            if job:
                job.close()
            else:
                process.kill()
        else:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        process.wait()
        if not process.stdin.closed:
            process.stdin.close()
        if scientific and lost_parent.is_set():
            work = os.getcwd()
            os.chdir(os.path.dirname(work))
            shutil.rmtree(work, ignore_errors=True)
        elif scientific:
            emit(stage="finished", status=status, exitCode=code)
    if not scientific:
        return code if code is not None and code >= 0 else 124 if status == "timeout" else 1


if __name__ == "__main__":
    sys.exit(supervise())
