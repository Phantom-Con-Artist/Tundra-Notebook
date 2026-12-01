"""
What one notebook's kernel and the processes it started are using. Never the
whole machine: a busy browser must not look like a busy notebook.
"""
import glob
import os
import shutil
import subprocess
import time

try:
    import psutil  # type: ignore
except ImportError:
    psutil = None

MB = 1024.0 * 1024.0
NVIDIA_EVERY = 2.0


def _number(text):
    """`24632 KiB` to bytes."""
    parts = text.split()
    try:
        value = float(parts[0])
    except (IndexError, ValueError):
        return 0.0
    unit = parts[1] if len(parts) > 1 else ""
    return value * {"KiB": 1024, "MiB": 1024**2, "GiB": 1024**3}.get(unit, 1)


class Meter:
    def __init__(self, pid, proc="/proc", drm="/sys/class/drm"):
        self.pid = pid
        self.proc = proc
        self.drm = drm
        self.known = {}
        self.engines = {}
        self.engines_at = None
        self.smi = shutil.which("nvidia-smi")
        self.nvidia = {}
        self.nvidia_at = 0.0
        self.gpu = self._find_gpu()
        self._processes()

    # ------------------------------------------------------------ CPU and memory

    def _processes(self):
        """The kernel and everything below it. Kept between samples: CPU is measured since the last look."""
        if psutil is None:
            return []
        try:
            root = self.known.get(self.pid) or psutil.Process(self.pid)
            found = [root] + root.children(recursive=True)
        except psutil.Error:
            return []
        now = {}
        for p in found:
            kept = self.known.get(p.pid)
            if kept is None or kept != p:
                kept = p
                try:
                    kept.cpu_percent(interval=None)
                except psutil.Error:
                    continue
            now[p.pid] = kept
        self.known = now
        return list(now.values())

    def _memory(self, p):
        """Memory shared between worker processes is counted once, where the system can say so."""
        try:
            with open(f"{self.proc}/{p.pid}/smaps_rollup") as f:
                for line in f:
                    if line.startswith("Pss:"):
                        return float(line.split()[1]) * 1024
        except (OSError, ValueError, IndexError):
            pass
        return float(p.memory_info().rss)

    def sample(self):
        processes = self._processes()
        cpu, memory = 0.0, 0.0
        for p in processes:
            try:
                cpu += p.cpu_percent(interval=None)
                memory += self._memory(p)
            except psutil.Error:
                continue
        out = {
            "kernelPid": self.pid,
            "cpuPercent": round(cpu, 1),
            "cpuCount": os.cpu_count() or 1,
            "ramMb": round(memory / MB, 1),
            "processes": len(processes),
        }
        if psutil is not None:
            machine = psutil.virtual_memory()
            out["ramTotalMb"] = round(machine.total / MB)
            # What is left for anyone: the point where a cell takes the machine down with it
            out["ramFreeMb"] = round(machine.available / MB)
        pids = [p.pid for p in processes] or [self.pid]
        out.update(self._gpu(pids))
        return out

    # ----------------------------------------------------------------------- GPU

    def _find_gpu(self):
        if self.smi:
            try:
                cards = [
                    line.rsplit(",", 1)
                    for line in subprocess.check_output(
                        [self.smi, "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                        text=True, stderr=subprocess.DEVNULL, timeout=3,
                    ).strip().splitlines()
                ]
                # What is used is added up over all of them, so what there is must be too
                name = cards[0][0].strip()
                return {"kind": "nvidia", "name": f"{name} × {len(cards)}" if len(cards) > 1 else name, "total": sum(float(t) if t.strip().replace(".", "", 1).isdigit() else 0.0 for _, t in cards), "cards": len(cards)}
            except (OSError, subprocess.SubprocessError, ValueError, IndexError):
                pass
        name, total = None, 0.0
        for card in sorted(glob.glob(f"{self.drm}/card[0-9]*/device")):
            try:
                driver = os.path.basename(os.path.realpath(f"{card}/driver"))
                if driver not in ("amdgpu", "i915", "xe", "nouveau"):
                    continue
                name = name or {"amdgpu": "AMD", "i915": "Intel", "xe": "Intel", "nouveau": "NVIDIA"}[driver]
                with open(f"{card}/mem_info_vram_total") as f:
                    total += float(f.read()) / MB
            except (OSError, ValueError):
                continue
        return {"kind": "drm", "name": name, "total": total} if name else None

    def _gpu(self, pids):
        if self.gpu is None:
            return {}
        busy, used = self._nvidia(pids) if self.gpu["kind"] == "nvidia" else self._drm(pids)
        out = {"gpuName": self.gpu["name"], "gpuUtilPercent": round(busy, 1), "vramUsedMb": round(used, 1)}
        if self.gpu["total"]:
            out["vramTotalMb"] = round(self.gpu["total"])
        return out

    def _drm(self, pids):
        """Linux keeps, for each open GPU handle, the time its engines worked and the memory it holds."""
        engines, memory, seen = {}, 0.0, set()
        for pid in pids:
            for fd in glob.glob(f"{self.proc}/{pid}/fd/*"):
                try:
                    if not os.readlink(fd).startswith("/dev/dri/"):
                        continue
                    with open(f"{self.proc}/{pid}/fdinfo/{os.path.basename(fd)}") as f:
                        info = dict(line.split(":", 1) for line in f if ":" in line)
                except OSError:
                    continue
                client = (info.get("drm-pdev", "").strip(), info.get("drm-client-id", "").strip())
                # Copies of one handle report the same numbers
                if client in seen:
                    continue
                seen.add(client)
                for key, value in info.items():
                    if key.startswith("drm-engine-") and not key.startswith("drm-engine-capacity"):
                        engines[(client, key)] = _number(value)
                for region in ("vram", "gtt", "local0"):
                    memory += _number(info.get(f"drm-resident-{region}") or info.get(f"drm-memory-{region}") or "0")
        now = time.monotonic()
        busy = 0.0
        if self.engines_at is not None and now > self.engines_at:
            spent = {}
            for (client, engine), ns in engines.items():
                before = self.engines.get((client, engine))
                if before is not None and ns > before:
                    key = (client[0], engine)
                    spent[key] = spent.get(key, 0.0) + ns - before
            busy = min(100.0, max(spent.values(), default=0.0) / ((now - self.engines_at) * 1e9) * 100)
        self.engines, self.engines_at = engines, now
        return busy, memory / MB

    def _nvidia(self, pids):
        now = time.monotonic()
        if now - self.nvidia_at >= NVIDIA_EVERY:
            self.nvidia_at = now
            mine = set(pids)
            busy, used, here = {}, 0.0, False
            try:
                apps = subprocess.check_output(
                    [self.smi, "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
                    text=True, stderr=subprocess.DEVNULL, timeout=3,
                )
                for line in apps.splitlines():
                    pid, _, mem = line.partition(",")
                    if pid.strip().isdigit() and int(pid) in mine:
                        here = True
                        used += float(mem) if mem.strip().replace(".", "").isdigit() else 0.0
                # Some systems do not say how much, only who
                if here:
                    # Columns: gpu, pid, type, sm, mem, ...
                    for line in subprocess.check_output(
                        [self.smi, "pmon", "-c", "1", "-s", "u"], text=True, stderr=subprocess.DEVNULL, timeout=4
                    ).splitlines():
                        f = line.split()
                        if len(f) > 3 and f[1].isdigit() and int(f[1]) in mine and f[3].isdigit():
                            busy[f[0]] = min(100.0, busy.get(f[0], 0.0) + float(f[3]))
            except (OSError, subprocess.SubprocessError, ValueError):
                pass
            self.nvidia = {"busy": sum(busy.values()) / self.gpu["cards"], "used": used}
        return self.nvidia.get("busy", 0.0), self.nvidia.get("used", 0.0)
