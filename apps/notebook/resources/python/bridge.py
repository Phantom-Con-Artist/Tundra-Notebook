#!/usr/bin/env python3
"""
Tundra Notebook — Multi-Session Jupyter Client Bridge (Protocol v1.0)

- Manages multiple independent Jupyter kernels keyed by sessionId.
- Communicates with Electron's Node.js main process via versioned JSON-RPC over stdin/stdout.
- Reserves stdout strictly for protocol NDJSON frames; diagnostics go to stderr.
- Correlates Shell and IOPub messages independently without assuming global ordering.
"""
import ast
import asyncio
import collections
import json
import os
import queue
import subprocess
import sys
import time
from dataclasses import dataclass
from typing import Any, Optional

from jupyter_client.asynchronous.client import AsyncKernelClient
from jupyter_client.kernelspec import KernelSpec, KernelSpecManager
from jupyter_client.manager import AsyncKernelManager

import kernel_code
from meter import Meter
from remote import RemoteError, RemoteKernelManager

PROTOCOL_VERSION = "1.0"
# asyncio's default of 64 KB is smaller than many real cells
# Libraries that put things on a GPU through PyTorch
USES_TORCH = ("torch", "transformers", "diffusers", "accelerate", "lightning", "fastai", "ultralytics", "timm", "peft", "unsloth")
MAX_FRAME = 256 * 1024 * 1024

# One value that cannot be shown must not hide the rest, and a huge one must not be printed whole
VAR_INTROSPECT_CODE = r"""
import json, reprlib
r = reprlib.Repr()
r.maxstring = r.maxother = r.maxlong = 400
r.maxlist = r.maxtuple = r.maxset = r.maxfrozenset = r.maxdeque = r.maxarray = 20
r.maxdict = 12
r.maxlevel = 3
skip = ('In', 'Out', 'get_ipython', 'exit', 'quit', 'open')
module = type(json)
found = []
for k, v in list(g.items()):
    if not isinstance(k, str) or k.startswith('_') or k in skip or isinstance(v, module):
        continue
    if len(found) >= 1000:
        break
    try:
        name = type(v).__name__
        try:
            shape = getattr(v, 'shape', None)
            shape = str(shape)[:60] if shape is not None and type(shape) is tuple or hasattr(shape, 'numel') else None
        except Exception:
            shape = None
        try:
            preview = r.repr(v)[:160]
        except Exception as e:
            preview = '<cannot be shown: ' + type(e).__name__ + '>'
        found.append({'name': k, 'type': str(name), 'shape': shape, 'preview': str(preview)})
    except Exception:
        pass
out = json.dumps(found)
"""
VAR_INTROSPECT_EXPR = (
    "(lambda d: (__import__('builtins').exec(" + repr(VAR_INTROSPECT_CODE) + ", d), d['out'])[1])({'g': globals()})"
)


def log_err(message: str) -> None:
    sys.stderr.write(f"[tundra-bridge] {message}\n")
    sys.stderr.flush()


def emit_frame(frame: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(frame, default=str) + "\n")
    sys.stdout.flush()


def emit_response(request_id: str, ok: bool, result: Any = None, error: Optional[str] = None) -> None:
    frame: dict[str, Any] = {
        "protocolVersion": PROTOCOL_VERSION,
        "kind": "response",
        "requestId": request_id,
        "ok": ok,
    }
    if ok:
        frame["result"] = result
    else:
        frame["error"] = error or "Unknown error"
    emit_frame(frame)


def emit_event(event: str, data: dict[str, Any], session_id: Optional[str] = None) -> None:
    frame: dict[str, Any] = {
        "protocolVersion": PROTOCOL_VERSION,
        "kind": "event",
        "event": event,
        "data": data,
    }
    if session_id is not None:
        frame["sessionId"] = session_id
    emit_frame(frame)


def _answer(content: dict[str, Any], name: str) -> Any:
    """The value of an expression that gave JSON text, or None."""
    expr = (content.get("user_expressions") or {}).get(name) or {}
    raw = (expr.get("data") or {}).get("text/plain") if isinstance(expr, dict) else None
    try:
        if isinstance(raw, str) and raw[:1] in ("'", '"'):
            raw = ast.literal_eval(raw)
        return json.loads(raw)
    except Exception:
        return None


def _shaped(found: Any, fields: dict[str, type]) -> dict[str, Any]:
    """A remote kernel is untrusted: an answer of another shape is no answer."""
    if not isinstance(found, dict) or not all(isinstance(found.get(k), t) for k, t in fields.items()):
        raise RuntimeError("The kernel could not answer.")
    return found


@dataclass
class ExecutionTracker:
    cell_id: str
    execution_id: str
    started_at: float
    iopub_idle: bool = False
    shell_status: Optional[str] = None
    memory: Optional[dict[str, int]] = None
    asked: bool = False


class KernelSession:
    def __init__(self, session_id: str) -> None:
        self.session_id = session_id
        # Requests that ended, newest last, and their cell: a thread may still print after its cell ended
        self.ended: dict[str, str] = {}
        self.km: Optional[AsyncKernelManager] = None
        self.kc: Optional[AsyncKernelClient] = None
        self.iopub_task: Optional[asyncio.Task[None]] = None
        self.shell_task: Optional[asyncio.Task[None]] = None
        self.stdin_task: Optional[asyncio.Task[None]] = None
        self.telemetry_task: Optional[asyncio.Task[None]] = None
        self.executions: dict[str, ExecutionTracker] = {}
        self.pending_shell: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self.kernel_pid: Optional[int] = None
        # What the kernel held after the last run
        self.held: Optional[dict[str, Any]] = None
        self.ask_memory = False
        self.look_id: Optional[str] = None
        self.silent: collections.deque[str] = collections.deque(maxlen=200)
        self.installing = False
        """pip runs in the kernel, which answers nothing else until it ends."""
        self.watching: Optional[bool] = None
        """Whether the kernel reports what each run wrote. None until it has said."""
        self.theirs: set[str] = set()
        """Runs of another client in a kernel shared with it, which have not ended."""
        self._closing = False
        self.starting: Optional[asyncio.Future[None]] = None
        """Done once a kernel that is being made exists, or failed to."""

    async def start(
        self,
        python_path: Optional[str] = None,
        kernelspec_name: Optional[str] = None,
        cwd: Optional[str] = None,
        env_overrides: Optional[dict[str, str]] = None,
        remote: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        await self.stop()
        self._closing = False

        emit_event("kernel_status_changed", {"status": "starting"}, self.session_id)

        env = os.environ.copy()
        if env_overrides:
            env.update(env_overrides)

        if remote:
            self.km = remote_manager(remote)
        elif kernelspec_name and not python_path:
            self.km = AsyncKernelManager(kernel_name=kernelspec_name)
        else:
            if not python_path:
                raise ValueError("Either pythonPath or kernelspecName is required.")
            self.km = AsyncKernelManager()
            self.km._kernel_spec = KernelSpec(
                argv=[
                    python_path,
                    "-m",
                    "ipykernel_launcher",
                    "-f",
                    "{connection_file}",
                ],
                display_name="Tundra Python",
                language="python",
            )

        patience = 60 if remote else 20
        km = self.km
        self.starting = asyncio.get_running_loop().create_future()
        try:
            await km.start_kernel(cwd=cwd or os.getcwd(), env=env)
            if self._closing or self.km is not km:
                # Stopped meanwhile, when there was no kernel yet to stop
                await km.shutdown_kernel(now=True)
                raise RuntimeError("The kernel was stopped while it started.")
        except RemoteError:
            if self.km is km:
                self.km = None
                emit_event("kernel_status_changed", {"status": "dead"}, self.session_id)
            raise
        finally:
            self.starting.set_result(None)
        self.kc = km.client()
        self.kc.start_channels()

        try:
            await asyncio.wait_for(self.kc.wait_for_ready(timeout=patience), timeout=patience + 2)
        except Exception as exc:
            if self._closing or self.km is not km:
                raise
            emit_event("kernel_status_changed", {"status": "dead"}, self.session_id)
            emit_event("kernel_died", {"reason": f"Kernel failed to become ready: {exc}"}, self.session_id)
            await self.stop()
            raise

        if self._closing or self.km is not km:
            raise RuntimeError("The kernel was stopped while it started.")

        proc = getattr(self.km.provisioner, "process", None)
        self.kernel_pid = proc.pid if proc is not None else None

        emit_event(
            "kernel_status_changed",
            {"status": "idle", "pid": self.kernel_pid},
            self.session_id,
        )

        self.iopub_task = asyncio.create_task(self._listen_iopub())
        self.shell_task = asyncio.create_task(self._listen_shell())
        self.stdin_task = asyncio.create_task(self._listen_stdin())
        if not remote:
            self.telemetry_task = asyncio.create_task(self._telemetry_loop())
        # Another machine, or a system that does not say: only the kernel knows
        self.ask_memory = bool(remote) or self._read_from_here() is None
        self._watch()
        self._look_again()

        return {"pid": self.kernel_pid, "status": "idle"}

    def _maybe_finish_execution(self, msg_id: str) -> None:
        tracker = self.executions.get(msg_id)
        if not tracker:
            return
        if tracker.iopub_idle and tracker.shell_status is not None:
            self.executions.pop(msg_id, None)
            self.ended[msg_id] = tracker.cell_id
            while len(self.ended) > 200:
                self.ended.pop(next(iter(self.ended)))
            duration_ms = round((time.monotonic() - tracker.started_at) * 1000.0, 1)
            emit_event(
                "execution_completed",
                {
                    "cellId": tracker.cell_id,
                    "executionId": tracker.execution_id,
                    "status": tracker.shell_status,
                    "durationMs": duration_ms,
                    **({"memory": tracker.memory} if tracker.memory else {}),
                },
                self.session_id,
            )

    def _listener_failed(self, channel: str, exc: Exception) -> None:
        """Without its listeners a kernel cannot finish anything, so say it is gone."""
        if self._closing:
            return
        log_err(f"{channel} listener failed ({self.session_id}): {exc!r}")
        for task in (self.iopub_task, self.shell_task, self.stdin_task):
            if task is not None and task is not asyncio.current_task():
                task.cancel()
        self.executions.clear()
        for fut in self.pending_shell.values():
            if not fut.done():
                fut.cancel()
        self.pending_shell.clear()
        self.ended.clear()
        emit_event("kernel_status_changed", {"status": "dead"}, self.session_id)
        emit_event(
            "kernel_died", {"reason": str(exc) if isinstance(exc, RemoteError) else f"Lost contact with the kernel ({channel})."}, self.session_id
        )

    async def _listen_iopub(self) -> None:
        assert self.kc is not None
        while not self._closing:
            try:
                msg = await self.kc.get_iopub_msg(timeout=1.0)
            except (asyncio.TimeoutError, queue.Empty):
                continue
            except asyncio.CancelledError:
                break
            except Exception as exc:
                self._listener_failed("iopub", exc)
                break

            try:
                self._handle_iopub(msg)
            except Exception as exc:
                log_err(f"Skipped a bad iopub message ({self.session_id}): {exc!r}")

    def _handle_iopub(self, msg: dict[str, Any]) -> None:
        parent_id = (msg.get("parent_header") or {}).get("msg_id")
        tracker = self.executions.get(parent_id) if parent_id else None
        cell_id = tracker.cell_id if tracker else None
        msg_type = msg.get("msg_type")
        # Printed by a thread after its cell ended: it still belongs to that cell
        late = not tracker and parent_id in self.ended and msg_type in ("stream", "display_data", "update_display_data", "clear_output")
        if late:
            cell_id = self.ended[parent_id]
        content = msg.get("content", {})

        # In a joined kernel, another client's runs say things on the same stream
        foreign = bool(getattr(self.km, "join", None)) and not tracker and not late and parent_id not in self.ended and parent_id not in self.silent and parent_id not in self.pending_shell
        if msg_type == "status":
            state = content.get("execution_state", "idle")
            if foreign and parent_id:
                if state == "busy":
                    self.theirs.add(parent_id)
                elif state == "idle":
                    self.theirs.discard(parent_id)
                    # What it holds changed, but not by any cell here
                    self.held = None
            # Tundra's own questions are not the notebook working, and their run ending is not ours
            if parent_id not in self.silent and not (foreign and state == "idle" and self.executions):
                emit_event(
                    "kernel_status_changed",
                    {"status": state, "pid": self.kernel_pid},
                    self.session_id,
                )
            if state == "busy" and tracker:
                # It may have waited behind a question
                tracker.started_at = time.monotonic()
            if state == "idle" and parent_id and tracker:
                tracker.iopub_idle = True
                self._maybe_finish_execution(parent_id)

        elif msg_type == "tundra_state" and tracker:
            names = lambda v: [str(x) for x in v][:20000] if isinstance(v, list) else []
            emit_event(
                "kernel_state",
                {
                    "cellId": cell_id,
                    "executionId": tracker.execution_id,
                    "written": names(content.get("written")),
                    "deleted": names(content.get("deleted")),
                    "failed": bool(content.get("failed")),
                    "ms": content.get("ms") if isinstance(content.get("ms"), (int, float)) else None,
                },
                self.session_id,
            )

        elif msg_type == "execute_input" and cell_id:
            emit_event(
                "execution_input",
                {
                    "cellId": cell_id,
                    "executionCount": content.get("execution_count"),
                },
                self.session_id,
            )

        elif msg_type == "stream" and cell_id:
            emit_event(
                "execution_stream",
                {
                    "cellId": cell_id,
                    "name": content.get("name", "stdout"),
                    "text": content.get("text", ""),
                },
                self.session_id,
            )

        elif msg_type == "display_data" and cell_id:
            transient = content.get("transient", {})
            emit_event(
                "execution_display_data",
                {
                    "cellId": cell_id,
                    "displayId": transient.get("display_id"),
                    "output": {
                        "output_type": "display_data",
                        "data": content.get("data", {}),
                        "metadata": content.get("metadata", {}),
                    },
                },
                self.session_id,
            )

        elif msg_type == "update_display_data" and not foreign:
            transient = content.get("transient", {})
            display_id = transient.get("display_id")
            if display_id:
                emit_event(
                    "execution_update_display_data",
                    {
                        "cellId": cell_id,
                        "displayId": display_id,
                        "data": content.get("data", {}),
                        "metadata": content.get("metadata", {}),
                    },
                    self.session_id,
                )

        elif msg_type == "execute_result" and cell_id:
            emit_event(
                "execution_output",
                {
                    "cellId": cell_id,
                    "output": {
                        "output_type": "execute_result",
                        "data": content.get("data", {}),
                        "metadata": content.get("metadata", {}),
                        "execution_count": content.get("execution_count"),
                    },
                },
                self.session_id,
            )

        elif msg_type == "error" and cell_id:
            emit_event(
                "execution_error",
                {
                    "cellId": cell_id,
                    "ename": content.get("ename", "Error"),
                    "evalue": content.get("evalue", ""),
                    "traceback": content.get("traceback", []),
                },
                self.session_id,
            )

        elif msg_type == "clear_output" and cell_id:
            emit_event(
                "execution_clear_output",
                {
                    "cellId": cell_id,
                    "wait": bool(content.get("wait", False)),
                },
                self.session_id,
            )

    async def _listen_shell(self) -> None:
        assert self.kc is not None
        while not self._closing:
            try:
                msg = await self.kc.get_shell_msg(timeout=1.0)
            except (asyncio.TimeoutError, queue.Empty):
                continue
            except asyncio.CancelledError:
                break
            except Exception as exc:
                self._listener_failed("shell", exc)
                break

            try:
                self._handle_shell(msg)
            except Exception as exc:
                log_err(f"Skipped a bad shell message ({self.session_id}): {exc!r}")

    def _handle_shell(self, msg: dict[str, Any]) -> None:
        parent_id = (msg.get("parent_header") or {}).get("msg_id")
        if not parent_id:
            return
        content = msg.get("content", {})

        if parent_id == self.look_id:
            # At once: the next cell's answer may already be waiting behind this one
            self.look_id = None
            self.held = _answer(content, "tundra")
            return

        fut = self.pending_shell.pop(parent_id, None)
        if fut and not fut.done():
            fut.set_result(content)
            return

        tracker = self.executions.get(parent_id)
        if tracker and msg.get("msg_type") == "execute_reply":
            status = content.get("status", "ok")
            tracker.shell_status = status if status in ("ok", "error", "abort") else "ok"
            if status == "ok":
                tracker.memory = self._added(_answer(content, "tundra_mem") if tracker.asked else None if self.ask_memory else self._read_from_here())
            else:
                # What a failed run left must not be told of the next one. This is asked before that can start
                self._look_again()
            self._maybe_finish_execution(parent_id)

    async def _listen_stdin(self) -> None:
        assert self.kc is not None
        while not self._closing:
            try:
                msg = await self.kc.get_stdin_msg(timeout=1.0)
            except (asyncio.TimeoutError, queue.Empty):
                continue
            except asyncio.CancelledError:
                break
            except Exception:
                break

            if msg.get("msg_type") == "input_request":
                parent_id = (msg.get("parent_header") or {}).get("msg_id")
                tracker = self.executions.get(parent_id) if parent_id else None
                content = msg.get("content", {})
                emit_event(
                    "kernel_input_request",
                    {
                        "cellId": tracker.cell_id if tracker else None,
                        "prompt": content.get("prompt", ""),
                        "password": bool(content.get("password", False)),
                    },
                    self.session_id,
                )

    async def _telemetry_loop(self) -> None:
        # Looking at processes and GPUs can block, so it never happens on this loop
        try:
            meter = await asyncio.to_thread(Meter, self.kernel_pid) if self.kernel_pid else None
        except Exception as exc:
            log_err(f"No meter ({self.session_id}): {exc!r}")
            meter = None

        while not self._closing:
            try:
                await asyncio.sleep(1.0)

                if self.km and not await self.km.is_alive():
                    if not self._closing:
                        emit_event("kernel_status_changed", {"status": "dead"}, self.session_id)
                        emit_event("kernel_died", {"reason": "Kernel process exited unexpectedly"}, self.session_id)
                        self.executions.clear()
                        self.ended.clear()
                        self._drop_pending()
                        for task in (self.iopub_task, self.shell_task, self.stdin_task):
                            if task:
                                task.cancel()
                    break

                if meter is not None:
                    emit_event("kernel_telemetry", await asyncio.to_thread(meter.sample), self.session_id)
            except asyncio.CancelledError:
                break
            except Exception:
                pass

    async def execute(self, cell_id: str, execution_id: str, code: str) -> dict[str, Any]:
        if not self.kc:
            raise RuntimeError(f"Kernel not started for session {self.session_id}")
        # Answering costs a kernel a few milliseconds, so it is asked only for what cannot be read from here
        if not self.ask_memory and any(word in code for word in USES_TORCH):
            self.ask_memory = True
            # What was held before is not this run's doing. This is asked before it
            self._look_again()
        # Only a cell's latest run takes output that comes late
        for old in [m for m, c in self.ended.items() if c == cell_id]:
            del self.ended[old]
        msg_id = self.kc.execute(code, store_history=True, **({"user_expressions": {"tundra_mem": kernel_code.memory(False)}} if self.ask_memory else {}))
        self.executions[msg_id] = ExecutionTracker(
            cell_id=cell_id,
            execution_id=execution_id,
            started_at=time.monotonic(),
            asked=self.ask_memory,
        )
        emit_event(
            "execution_started",
            {"cellId": cell_id, "executionId": execution_id},
            self.session_id,
        )
        return {"msgId": msg_id, "executionId": execution_id}

    async def complete(self, code: str, cursor_pos: int) -> dict[str, Any]:
        if not self.kc:
            return {"matches": [], "cursorStart": cursor_pos, "cursorEnd": cursor_pos}
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        msg_id = self.kc.complete(code, cursor_pos)
        self.pending_shell[msg_id] = fut
        try:
            content = await asyncio.wait_for(fut, timeout=3.0)
            return {
                "matches": content.get("matches", []),
                "cursorStart": content.get("cursor_start", cursor_pos),
                "cursorEnd": content.get("cursor_end", cursor_pos),
            }
        except (Exception, asyncio.CancelledError):
            self.pending_shell.pop(msg_id, None)
            return {"matches": [], "cursorStart": cursor_pos, "cursorEnd": cursor_pos}

    def _added(self, now: Any) -> Optional[dict[str, int]]:
        was, self.held = self.held, now if isinstance(now, dict) else None
        if not was or not self.held:
            return None
        out = {}
        for key in ("ram", "vram"):
            if key not in was or key not in self.held:
                continue
            # A library that held nothing yet says nothing
            a, b = (x if x is not None or key == "ram" else 0 for x in (was[key], self.held[key]))
            if isinstance(a, int) and isinstance(b, int):
                out[key] = b - a
        return out or None

    def _read_from_here(self) -> Optional[dict[str, Any]]:
        try:
            with open(f"/proc/{self.kernel_pid}/statm") as f:
                return {"ram": int(f.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")}
        except (OSError, ValueError, IndexError, AttributeError):
            return None

    def _look_again(self) -> None:
        if not self.ask_memory:
            self.held = self._read_from_here()
            return
        # Unknown until it answers, and a run that ends before is told nothing rather than something wrong
        self.held = None
        if not self.kc:
            return
        # It answers in turn, before any cell sent after it
        self.look_id = self.kc.execute("", silent=True, store_history=False, user_expressions={"tundra": kernel_code.memory(False)})
        self.silent.append(self.look_id)

    def _watch(self) -> None:
        """Before any cell: the kernel answers in order, so the first run is already watched."""
        if not self.kc:
            return
        self.watching = None
        msg_id, fut = self._send_ask(kernel_code.watch())
        kc = self.kc

        def said(f: "asyncio.Future[dict[str, Any]]") -> None:
            self.pending_shell.pop(msg_id, None)
            if self.kc is not kc:
                return
            ok = not f.cancelled() and f.exception() is None and _answer(f.result(), "tundra") is True
            # A joined kernel is shared: names were there before Tundra came, and other clients' runs
            # change them unseen. Its reports still come, but they are not the whole story
            if ok and getattr(self.km, "join", None):
                ok = False
            self.watching = ok
            emit_event("kernel_watch", {"watching": ok}, self.session_id)

        fut.add_done_callback(said)

    def _send_ask(self, expr: str) -> tuple[str, "asyncio.Future[dict[str, Any]]"]:
        fut: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        msg_id = self.kc.execute("", silent=True, store_history=False, user_expressions={"tundra": expr})
        self.silent.append(msg_id)
        self.pending_shell[msg_id] = fut
        return msg_id, fut

    def _cannot_answer(self) -> Optional[str]:
        """Why a question now would wait behind something else, or None."""
        if not self.kc:
            return "The kernel is not running."
        lost = getattr(self.kc, "lost", None)
        if lost is not None:
            return str(lost)
        if self.executions:
            return "A cell is running, so the kernel cannot answer now."
        if self.installing:
            return "The kernel is installing packages. Ask again when that ends."
        if self.theirs:
            return "The kernel is busy with a run started there. Ask again when it ends."
        return None

    async def _ask(self, expr: str, timeout: float) -> Any:
        """One expression, between cells. A busy kernel could only answer once it is too late to matter."""
        why = self._cannot_answer()
        if why:
            raise RuntimeError(why)
        return await self._ask_now(expr, timeout)

    async def _ask_now(self, expr: str, timeout: float) -> Any:
        msg_id, fut = self._send_ask(expr)
        try:
            content = await asyncio.wait_for(fut, timeout=timeout)
        except asyncio.TimeoutError:
            raise RuntimeError("The kernel did not answer in time.") from None
        except asyncio.CancelledError:
            raise RuntimeError("The kernel was restarted or stopped.") from None
        finally:
            self.pending_shell.pop(msg_id, None)
        answer = _answer(content, "tundra")
        if answer is None:
            raise RuntimeError("The kernel could not answer.")
        return answer

    def _drop_pending(self) -> None:
        # A new kernel has none of the old one's runs
        self.theirs.clear()
        for fut in self.pending_shell.values():
            if not fut.done():
                fut.cancel()
        self.pending_shell.clear()
        self.look_id = None

    async def variable_details(self, names: list[str]) -> list[dict[str, Any]]:
        found = await self._ask(kernel_code.detail(names[:20]), 20.0)
        return found if isinstance(found, list) else []

    async def kernel_memory(self) -> dict[str, Any]:
        return await self._ask(kernel_code.memory(True), 6.0)

    async def free_memory(self) -> dict[str, Any]:
        freed = await self._ask(kernel_code.free(), 20.0)
        after = freed.get("after") if isinstance(freed, dict) else None
        if isinstance(after, dict) and self.held is not None:
            self.held = {k: after.get(k) for k in (("ram", "vram") if self.ask_memory else ("ram",))}
        return freed

    async def package_map(self, modules: list[str]) -> dict[str, Any]:
        found = _shaped(await self._ask(kernel_code.packages(modules), 60.0), {"packages": list, "local": list, "missing": list})
        strings = lambda v: [x for x in v if isinstance(x, str)] if isinstance(v, list) else []
        return {
            "packages": [
                {"name": p["name"], "version": str(p.get("version") or ""), "summary": str(p.get("summary") or "")[:160], "modules": strings(p.get("modules")), "needs": strings(p.get("needs"))}
                for p in found["packages"] if isinstance(p, dict) and isinstance(p.get("name"), str)
            ],
            "local": strings(found["local"]),
            "missing": strings(found["missing"]),
        }

    async def list_files(self, path: str) -> dict[str, Any]:
        found = _shaped(await self._ask(kernel_code.files(path), 20.0), {"path": str, "home": str})
        number = lambda v: v if isinstance(v, (int, float)) and not isinstance(v, bool) else None
        out: dict[str, Any] = {"path": found["path"], "home": found["home"]}
        if isinstance(found.get("problem"), str):
            out["problem"] = found["problem"]
            return out
        out["parent"] = found["parent"] if isinstance(found.get("parent"), str) else None
        out["more"] = number(found.get("more")) or 0
        out["entries"] = [
            {"name": e["name"], "dir": bool(e.get("dir")), "size": number(e.get("size")), "modified": number(e.get("modified")) or 0}
            for e in found.get("entries") or [] if isinstance(e, dict) and isinstance(e.get("name"), str)
        ][:500]
        return out

    async def pip(self, action: str, names: list[str]) -> dict[str, Any]:
        why = self._cannot_answer()
        if why:
            raise RuntimeError(why)
        self.installing = True
        try:
            # pip stops itself after 15 minutes
            found = await self._ask_now(kernel_code.pip(action, names), 960.0)
        finally:
            self.installing = False
        return _shaped(found, {"ok": bool, "output": str})

    async def inspect_variables(self) -> list[dict[str, Any]]:
        if self._cannot_answer():
            return []
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        msg_id = self.kc.execute(
            "",
            silent=True,
            store_history=False,
            user_expressions={"tundra_vars": VAR_INTROSPECT_EXPR},
        )
        self.silent.append(msg_id)
        self.pending_shell[msg_id] = fut
        try:
            content = await asyncio.wait_for(fut, timeout=4.0)
            expr = content.get("user_expressions", {}).get("tundra_vars", {})
            raw_json = expr.get("data", {}).get("text/plain", "[]")
            if isinstance(raw_json, str) and len(raw_json) >= 2 and raw_json[0] in ("'", '"'):
                raw_json = ast.literal_eval(raw_json)
            return json.loads(raw_json) if isinstance(raw_json, str) else []
        except (Exception, asyncio.CancelledError) as exc:
            self.pending_shell.pop(msg_id, None)
            log_err(f"inspect_variables failed ({self.session_id}): {exc}")
            return []

    async def interrupt(self) -> None:
        if not self.km:
            return
        # An idle kernel ignores interrupts, so nothing would ever clear this status
        if self.executions:
            emit_event("kernel_status_changed", {"status": "interrupting"}, self.session_id)
        await self.km.interrupt_kernel()

    async def restart(self) -> dict[str, Any]:
        if not self.km:
            raise RuntimeError(f"Kernel not started for session {self.session_id}")
        emit_event("kernel_status_changed", {"status": "restarting"}, self.session_id)
        # Its threads end with it
        self.ended.clear()
        for tracker in list(self.executions.values()):
            emit_event(
                "execution_completed",
                {
                    "cellId": tracker.cell_id,
                    "executionId": tracker.execution_id,
                    "status": "abort",
                },
                self.session_id,
            )
        self.executions.clear()
        # Nobody will answer for the old kernel
        self._drop_pending()

        # Pause channel listeners while waiting for the restarted kernel to become ready
        # Telemetry too: it would mistake the gap between processes for a crash
        old_tasks = [
            t
            for t in (self.iopub_task, self.shell_task, self.stdin_task, self.telemetry_task)
            if t is not None
        ]
        for task in old_tasks:
            task.cancel()
        if old_tasks:
            await asyncio.gather(*old_tasks, return_exceptions=True)
        self.iopub_task = None
        self.shell_task = None
        self.stdin_task = None
        self.telemetry_task = None

        await self.km.restart_kernel(now=True)
        if self.kc:
            patience = 60 if isinstance(self.km, RemoteKernelManager) else 15
            await asyncio.wait_for(self.kc.wait_for_ready(timeout=patience), timeout=patience + 2)

        self.iopub_task = asyncio.create_task(self._listen_iopub())
        self.shell_task = asyncio.create_task(self._listen_shell())
        self.stdin_task = asyncio.create_task(self._listen_stdin())

        proc = getattr(self.km.provisioner, "process", None)
        self.kernel_pid = proc.pid if proc is not None else None
        if not isinstance(self.km, RemoteKernelManager):
            self.telemetry_task = asyncio.create_task(self._telemetry_loop())
        emit_event("kernel_restarted", {"pid": self.kernel_pid}, self.session_id)
        self._watch()
        self._look_again()
        emit_event("kernel_status_changed", {"status": "idle", "pid": self.kernel_pid}, self.session_id)
        return {"pid": self.kernel_pid, "status": "idle"}

    async def input_reply(self, value: str) -> None:
        if self.kc:
            self.kc.input(value)

    def forget(self, cell_id: str) -> None:
        for old in [m for m, c in self.ended.items() if c == cell_id]:
            del self.ended[old]

    async def stop(self) -> None:
        self._closing = True
        # Its threads end with it
        self.ended.clear()
        for task in (self.iopub_task, self.shell_task, self.stdin_task, self.telemetry_task):
            if task:
                task.cancel()
        self.iopub_task = None
        self.shell_task = None
        self.stdin_task = None
        self.telemetry_task = None

        for fut in self.pending_shell.values():
            if not fut.done():
                fut.cancel()
        self.pending_shell.clear()
        self.executions.clear()
        self.theirs.clear()

        if self.kc:
            try:
                self.kc.stop_channels()
            except Exception:
                pass
            self.kc = None
        if self.km:
            try:
                await self.km.shutdown_kernel(now=True)
            except Exception:
                pass
            self.km = None
        self.kernel_pid = None


def remote_manager(remote: dict[str, Any]) -> RemoteKernelManager:
    join = remote.get("join")
    return RemoteKernelManager(str(remote["url"]), remote.get("token"), str(remote.get("label") or "The server"), join=str(join) if join else None)


class MultiSessionBridge:
    def __init__(self) -> None:
        self.sessions: dict[str, KernelSession] = {}

    def _get_or_create(self, session_id: str) -> KernelSession:
        if session_id not in self.sessions:
            self.sessions[session_id] = KernelSession(session_id)
        return self.sessions[session_id]

    async def handle_request(self, req: dict[str, Any]) -> None:
        request_id = str(req.get("requestId", ""))
        method = str(req.get("method", ""))
        session_id = req.get("sessionId")
        params = req.get("params") or {}

        try:
            if method == "ping":
                emit_response(request_id, True, {"pong": True, "sessions": list(self.sessions.keys())})
                return

            if method == "list_kernelspecs":
                ksm = KernelSpecManager()
                specs = ksm.find_kernel_specs()
                result = []
                for name, res_dir in specs.items():
                    try:
                        spec = ksm.get_kernel_spec(name)
                        result.append({
                            "name": name,
                            "displayName": spec.display_name,
                            "language": spec.language,
                            "resourceDir": res_dir,
                        })
                    except Exception:
                        result.append({
                            "name": name,
                            "displayName": name,
                            "language": "unknown",
                            "resourceDir": res_dir,
                        })
                emit_response(request_id, True, {"kernelspecs": result})
                return

            if method == "check_server":
                # Before anything that runs now is stopped for it
                remote = params["remote"]
                await remote_manager(remote).check()
                emit_response(request_id, True, {"ok": True})
                return

            if method == "server_kernels":
                emit_response(request_id, True, {"kernels": await remote_manager(params["remote"]).kernels()})
                return

            if method == "shutdown_all":
                await self.shutdown()
                emit_response(request_id, True, {"stopped": True})
                return

            if not session_id or not isinstance(session_id, str):
                raise ValueError(f"Missing sessionId for method '{method}'")

            if method == "start_kernel":
                sess = self._get_or_create(session_id)
                res = await sess.start(
                    python_path=params.get("pythonPath"),
                    kernelspec_name=params.get("kernelspecName"),
                    cwd=params.get("cwd"),
                    env_overrides=params.get("env"),
                    remote=params.get("remote"),
                )
                emit_response(request_id, True, res)
            elif method == "stop_kernel":
                sess = self.sessions.pop(session_id, None)
                if sess:
                    await sess.stop()
                if not params.get("quiet"):
                    emit_event("kernel_status_changed", {"status": "disconnected"}, session_id)
                emit_response(request_id, True, {"stopped": True})
            elif method == "restart_kernel":
                sess = self.sessions.get(session_id)
                if not sess:
                    raise RuntimeError(f"Session '{session_id}' not found")
                res = await sess.restart()
                emit_response(request_id, True, res)
            elif method == "interrupt_kernel":
                sess = self.sessions.get(session_id)
                if not sess:
                    raise RuntimeError(f"Session '{session_id}' not found")
                await sess.interrupt()
                emit_response(request_id, True, {"interrupted": True})
            elif method == "forget_cell":
                # Emptied and run, or no longer code: output a thread of an earlier run prints is not its own any more
                sess = self.sessions.get(session_id)
                if sess:
                    sess.forget(str(params["cellId"]))
                emit_response(request_id, True, {"forgotten": True})
            elif method == "execute":
                sess = self.sessions.get(session_id)
                if not sess:
                    raise RuntimeError(f"Session '{session_id}' not found")
                res = await sess.execute(
                    cell_id=str(params["cellId"]),
                    execution_id=str(params["executionId"]),
                    code=str(params["code"]),
                )
                emit_response(request_id, True, res)
            elif method == "complete":
                sess = self.sessions.get(session_id)
                if not sess:
                    emit_response(request_id, True, {"matches": [], "cursorStart": 0, "cursorEnd": 0})
                    return
                res = await sess.complete(str(params["code"]), int(params["cursorPos"]))
                emit_response(request_id, True, res)
            elif method == "inspect_variables":
                sess = self.sessions.get(session_id)
                if not sess:
                    emit_response(request_id, True, {"variables": []})
                    return
                vars_list = await sess.inspect_variables()
                emit_response(request_id, True, {"variables": vars_list})
            elif method in ("package_map", "list_files", "pip"):
                sess = self.sessions.get(session_id)
                if not sess:
                    raise RuntimeError("The kernel is not running.")
                if method == "package_map":
                    emit_response(request_id, True, await sess.package_map([str(m) for m in params.get("modules") or []]))
                elif method == "list_files":
                    emit_response(request_id, True, await sess.list_files(str(params.get("path") or "")))
                else:
                    emit_response(request_id, True, await sess.pip(str(params["action"]), [str(n) for n in params.get("names") or []]))
            elif method in ("variable_details", "kernel_memory", "free_memory"):
                sess = self.sessions.get(session_id)
                if not sess:
                    raise RuntimeError("The kernel is not running.")
                if method == "variable_details":
                    emit_response(request_id, True, {"details": await sess.variable_details([str(n) for n in params.get("names") or []])})
                elif method == "kernel_memory":
                    emit_response(request_id, True, await sess.kernel_memory())
                else:
                    emit_response(request_id, True, await sess.free_memory())
            elif method == "input_reply":
                sess = self.sessions.get(session_id)
                if sess:
                    await sess.input_reply(str(params.get("value", "")))
                emit_response(request_id, True, {"sent": True})
            else:
                raise ValueError(f"Unknown method: '{method}'")
        except Exception as exc:
            log_err(f"Request '{method}' failed: {exc}")
            emit_response(request_id, False, error=str(exc))

    async def shutdown(self) -> None:
        # Together: the app waits only seconds, and another machine may be slow to answer
        # A kernel still being made elsewhere is stopped by its own start once it exists
        waits = [sess.stop() for sess in self.sessions.values()]
        waits += [asyncio.shield(sess.starting) for sess in self.sessions.values() if sess.starting]
        await asyncio.wait([asyncio.ensure_future(w) for w in waits], timeout=7.0) if waits else None
        self.sessions.clear()


async def main() -> None:
    bridge = MultiSessionBridge()
    tasks: set[asyncio.Task[None]] = set()
    loop = asyncio.get_running_loop()

    reader = asyncio.StreamReader(limit=MAX_FRAME)
    protocol = asyncio.StreamReaderProtocol(reader)
    await loop.connect_read_pipe(lambda: protocol, sys.stdin)

    emit_event("bridge_ready", {"protocolVersion": PROTOCOL_VERSION})

    while True:
        try:
            line = await reader.readline()
        except ValueError as exc:
            log_err(f"Dropped an oversized request: {exc}")
            continue
        if not line:
            break
        raw = line.decode("utf-8", errors="replace").strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
        except Exception as exc:
            log_err(f"Malformed JSON input: {exc}")
            continue

        # Dispatch concurrently so one slow kernel start/execute never blocks other sessions
        # The loop holds tasks weakly, so one nobody else holds could vanish
        task = asyncio.create_task(bridge.handle_request(req))
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    await bridge.shutdown()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
