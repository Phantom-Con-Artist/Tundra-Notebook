"""
A kernel on another machine, over a Jupyter server's HTTP and WebSocket protocol.

It offers what the bridge uses of jupyter_client's manager and client. The
server's address holds a key, so it is never put into a message or a log.
"""
import asyncio
import json
import posixpath
import re
import struct
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from tornado.httpclient import AsyncHTTPClient, HTTPClientError, HTTPRequest
from tornado.websocket import websocket_connect

MAX_MESSAGE = 256 * 1024 * 1024
RECONNECT_FOR = 90.0
"""How long a kernel may say it is idle before a run without an answer counts as lost."""
ANSWER_WITHIN = 6.0
KERNEL_ID = re.compile(r"[A-Za-z0-9-]{1,64}")
"""Kernel ids go into addresses that carry the key, so they must be nothing but names."""


class RemoteError(Exception):
    """Words that are safe to show: no address, no key."""

    def __init__(self, message: str, ended: bool = False) -> None:
        super().__init__(message)
        self.ended = ended
        """Trying again cannot help."""


class RemoteKernelManager:
    def __init__(self, url: str, token: Optional[str], name: str, join: Optional[str] = None) -> None:
        self.url = url.rstrip("/")
        self.token = token
        self.name = name
        self.join = join
        """A kernel that already runs there. It is the person's: never deleted, only left."""
        self.join_busy = False
        """It was running something when joined, so it cannot say it is ready until that ends."""
        self.kernel_id: Optional[str] = None
        self.provisioner = None
        self.kc: Optional[RemoteKernelClient] = None

    def headers(self) -> dict[str, str]:
        out = {"Content-Type": "application/json"}
        if self.token:
            out["Authorization"] = f"token {self.token}"
        return out

    async def api(self, method: str, path: str, body: Any = None, timeout: float = 30.0) -> Any:
        request = HTTPRequest(
            self.url + path,
            method=method,
            headers=self.headers(),
            body=json.dumps(body if body is not None else {}) if method == "POST" else None,
            connect_timeout=min(15.0, timeout),
            request_timeout=timeout,
            # A redirect would hand the key to someone else
            follow_redirects=False,
        )
        try:
            res = await AsyncHTTPClient().fetch(request)
        except HTTPClientError as exc:
            code = exc.code
            if code in (401, 403):
                raise RemoteError(f"{self.name} refused the link. It may have expired: copy a new one.", ended=True) from None
            if code == 404:
                raise RemoteError(f"{self.name} has no such kernel or server. The session may have ended.", ended=True) from None
            if code in (301, 302, 303, 307, 308):
                raise RemoteError(f"{self.name} sent a sign-in page instead of a server. The link may have expired.", ended=True) from None
            if code == 599:
                raise RemoteError(f"{self.name} did not answer in time.") from None
            raise RemoteError(f"{self.name} answered with an error ({code}).") from None
        except Exception:
            raise RemoteError(f"{self.name} could not be reached.") from None
        if not res.body:
            return None
        try:
            return json.loads(res.body)
        except Exception:
            raise RemoteError(f"{self.name} did not answer like a Jupyter server.") from None

    async def check(self) -> None:
        status = await self.api("GET", "/api")
        if not isinstance(status, dict) or "version" not in status:
            raise RemoteError(f"{self.name} did not answer like a Jupyter server.")
        if self.join is not None:
            # A kernel that has gone since it was listed must not cost the one that runs now
            if not KERNEL_ID.fullmatch(self.join):
                raise RemoteError(f"{self.name} has no such kernel or server. The session may have ended.", ended=True)
            await self.api("GET", f"/api/kernels/{self.join}")

    async def kernels(self) -> list[dict[str, Any]]:
        """The Python kernels that run there now, and the notebook of each, if it has one."""
        await self.check()
        # A server is untrusted: every shape is checked before it is used
        dicts = lambda v: v if isinstance(v, dict) else {}
        specs = dicts(dicts(await self.api("GET", "/api/kernelspecs")).get("kernelspecs"))
        language = {}
        for n, spec in specs.items():
            said = dicts(dicts(spec).get("spec")).get("language")
            language[n] = said if isinstance(said, str) else None
        running = await self.api("GET", "/api/kernels")
        try:
            sessions = await self.api("GET", "/api/sessions")
        except RemoteError:
            sessions = []
        notebook = {}
        for s in sessions if isinstance(sessions, list) else []:
            kernel = dicts(dicts(s).get("kernel"))
            if isinstance(kernel.get("id"), str) and isinstance(s.get("path"), str):
                notebook[kernel["id"]] = posixpath.basename(s["path"]) or None
        out = []
        for k in running if isinstance(running, list) else []:
            if not isinstance(k, dict) or not isinstance(k.get("id"), str) or not KERNEL_ID.fullmatch(k["id"]):
                continue
            if any(o["id"] == k["id"] for o in out):
                continue
            name = str(k.get("name") or "")
            if (language.get(name) or ("python" if name.startswith("python") else "")).lower() != "python":
                continue
            text = lambda v: v if isinstance(v, str) else None
            out.append({
                "id": k["id"],
                "notebook": text(notebook.get(k["id"])),
                "state": text(k.get("execution_state")),
                "connections": k.get("connections") if isinstance(k.get("connections"), int) and not isinstance(k.get("connections"), bool) else None,
                "lastActivity": text(k.get("last_activity")),
            })
        return out

    async def start_kernel(self, **_: Any) -> None:
        await self.check()
        if self.join is not None:
            # It goes into the address, so it must be nothing but a name
            if not KERNEL_ID.fullmatch(self.join):
                raise RemoteError(f"{self.name} has no such kernel or server. The session may have ended.", ended=True)
            info = await self.api("GET", f"/api/kernels/{self.join}")
            self.join_busy = isinstance(info, dict) and info.get("execution_state") == "busy"
            self.kernel_id = self.join
            return
        made = await self.api("POST", "/api/kernels", {"name": "python3"}, timeout=90.0)
        if not isinstance(made, dict) or not isinstance(made.get("id"), str) or not KERNEL_ID.fullmatch(made["id"]):
            raise RemoteError(f"{self.name} did not start a kernel.")
        self.kernel_id = made["id"]

    def client(self) -> "RemoteKernelClient":
        self.kc = RemoteKernelClient(self)
        return self.kc

    async def is_alive(self) -> bool:
        return self.kc is None or self.kc.lost is None

    async def interrupt_kernel(self) -> None:
        if self.kc:
            self.kc.drop_unsent("KeyboardInterrupt", "Stopped before it reached the kernel.")
        await self.api("POST", f"/api/kernels/{self.kernel_id}/interrupt")

    async def restart_kernel(self, now: bool = True) -> None:
        if self.kc:
            self.kc.restarting()
        await self.api("POST", f"/api/kernels/{self.kernel_id}/restart", timeout=90.0)
        if self.kc and self.kc.lost is not None:
            self.kc.revive()

    async def shutdown_kernel(self, now: bool = True) -> None:
        """Only ever the kernel made here, never one the person started there."""
        if self.join is not None:
            self.kernel_id = None
            return
        if self.kernel_id:
            kernel, self.kernel_id = self.kernel_id, None
            await self.api("DELETE", f"/api/kernels/{kernel}", timeout=6.0)


class RemoteKernelClient:
    def __init__(self, km: RemoteKernelManager) -> None:
        self.km = km
        self.session = uuid.uuid4().hex
        self.queues: dict[str, asyncio.Queue[dict[str, Any]]] = {c: asyncio.Queue() for c in ("iopub", "shell", "stdin")}
        self.outbox: asyncio.Queue[tuple[str, str]] = asyncio.Queue()
        self.lost: Optional[RemoteError] = None
        self.ws: Any = None
        self.open = asyncio.Event()
        self.tasks: list[asyncio.Task[None]] = []
        self.running: dict[str, set[str]] = {}
        """What each unfinished run still waits for: its reply, and word that the kernel is idle."""
        self.sent: set[str] = set()
        """Those of them that were given to a connection."""
        self.dropped: set[str] = set()
        """Runs taken back before they were given to one."""
        self.heard = 0.0
        self.expect_restart_until = 0.0

    # ------------------------------------------------------------- Lifetime

    def start_channels(self) -> None:
        self.tasks = [asyncio.create_task(self._read()), asyncio.create_task(self._write())]

    def stop_channels(self) -> None:
        for t in self.tasks:
            t.cancel()
        self.tasks = []
        if self.ws is not None:
            self.ws.close()
            self.ws = None

    def restarting(self) -> None:
        # What never left must not run in the new kernel, where nobody waits for it
        self.dropped |= set(self.running) - self.sent
        self.running.clear()
        self.sent.clear()
        # Longer than the request may take, plus the wait until it is ready
        self.expect_restart_until = time.monotonic() + 160.0

    def revive(self) -> None:
        """A new kernel answers where an old one was lost."""
        self.stop_channels()
        self.lost = None
        self.open.clear()
        self.session = uuid.uuid4().hex
        self.queues = {c: asyncio.Queue() for c in ("iopub", "shell", "stdin")}
        self.outbox = asyncio.Queue()
        self.dropped.clear()
        self.start_channels()

    async def _connect(self) -> None:
        base = "ws" + self.km.url[4:]
        headers = self.km.headers()
        headers.pop("Content-Type", None)
        request = HTTPRequest(
            f"{base}/api/kernels/{self.km.kernel_id}/channels?session_id={self.session}",
            headers=headers,
            connect_timeout=20.0,
            request_timeout=30.0,
            follow_redirects=False,
        )
        self.ws = await websocket_connect(request, ping_interval=20, max_message_size=MAX_MESSAGE)
        self.open.set()

    async def _read(self) -> None:
        first = True
        try:
            while True:
                try:
                    if first:
                        await self._connect()
                    else:
                        await self._reconnect()
                except RemoteError:
                    raise
                except Exception:
                    raise RemoteError(f"{self.km.name} could not be reached.") from None
                again, first = not first, False
                doubtful = set(self.running) & self.sent if again else set()
                check = asyncio.create_task(self._find_lost_runs(doubtful)) if doubtful else None
                try:
                    while True:
                        raw = await self.ws.read_message()
                        if raw is None:
                            break
                        self.heard = time.monotonic()
                        try:
                            self._take(raw)
                        except Exception:
                            # One message nobody can read must not end the rest
                            pass
                        if self.lost is not None:
                            # The server starts an empty kernel by itself; nothing more may be sent to it
                            self.ws.close()
                            return
                finally:
                    self.open.clear()
                    if check:
                        check.cancel()
        except asyncio.CancelledError:
            raise
        except RemoteError as exc:
            self.lost = exc
        except Exception:
            self.lost = RemoteError(f"The connection to {self.km.name} failed.")

    async def _reconnect(self) -> None:
        """The server keeps what the kernel says meanwhile, and gives it to the same session."""
        until = time.monotonic() + RECONNECT_FOR
        delay = 0.5
        while True:
            try:
                await self.km.api("GET", f"/api/kernels/{self.km.kernel_id}", timeout=15.0)
                await self._connect()
                return
            except RemoteError as exc:
                if exc.ended:
                    raise RemoteError(f"The session on {self.km.name} has ended, and its variables with it.") from None
            except Exception:
                pass
            if time.monotonic() + delay > until:
                raise RemoteError(f"The connection to {self.km.name} was lost and did not come back.")
            await asyncio.sleep(delay)
            delay = min(delay * 2, 10.0)

    async def _find_lost_runs(self, doubtful: set[str]) -> None:
        """A run sent as the connection broke may never have arrived. It must not seem to run for ever.

        Only runs from before the break are in doubt. While the kernel works, or
        the server still hands over what it kept, nothing is known yet.
        """
        self.heard = time.monotonic()
        while doubtful & set(self.running):
            await asyncio.sleep(ANSWER_WITHIN)
            try:
                info = await self.km.api("GET", f"/api/kernels/{self.km.kernel_id}", timeout=15.0)
            except RemoteError:
                continue
            if not isinstance(info, dict) or info.get("execution_state") != "idle":
                continue
            if time.monotonic() - self.heard < ANSWER_WITHIN:
                continue
            for msg_id in doubtful & set(self.running):
                self._give_up(msg_id, "ConnectionLost", f"The connection to {self.km.name} dropped while this ran, so its result is unknown.")

    def _give_up(self, msg_id: str, name: str, why: str) -> None:
        """Answer a run in the kernel's place, with only what is still missing."""
        missing = self.running.pop(msg_id, set())
        self.sent.discard(msg_id)
        parent = {"msg_id": msg_id}
        if "reply" not in missing:
            # It ended, and how is known. Only the last word was lost
            self.queues["iopub"].put_nowait({"msg_type": "status", "parent_header": parent, "content": {"execution_state": "idle"}})
            return
        self.queues["iopub"].put_nowait({"msg_type": "error", "parent_header": parent, "content": {"ename": name, "evalue": why, "traceback": []}})
        self.queues["iopub"].put_nowait({"msg_type": "status", "parent_header": parent, "content": {"execution_state": "idle"}})
        self.queues["shell"].put_nowait({"msg_type": "execute_reply", "parent_header": parent, "content": {"status": "error"}})

    def drop_unsent(self, name: str, why: str) -> None:
        for msg_id in set(self.running) - self.sent:
            self.dropped.add(msg_id)
            self._give_up(msg_id, name, why)

    async def _write(self) -> None:
        while True:
            msg_id, message = await self.outbox.get()
            while True:
                await self.open.wait()
                if msg_id in self.dropped:
                    self.dropped.discard(msg_id)
                    break
                ws = self.ws
                try:
                    if msg_id in self.running:
                        self.sent.add(msg_id)
                    await ws.write_message(message)
                    break
                except Exception:
                    # It did not leave whole, so the next connection gets it
                    self.sent.discard(msg_id)
                    if ws is self.ws:
                        self.open.clear()
                    await asyncio.sleep(0.2)

    # ------------------------------------------------------------- Messages

    def _take(self, raw: Any) -> None:
        try:
            if isinstance(raw, bytes):
                count = struct.unpack("!i", raw[:4])[0]
                offsets = struct.unpack("!" + "I" * count, raw[4 : 4 * (count + 1)])
                raw = raw[offsets[0] : offsets[1] if count > 1 else None].decode("utf-8")
            msg = json.loads(raw)
            header = msg.get("header") or {}
            msg["msg_type"] = header.get("msg_type") or msg.get("msg_type")
            channel = msg.get("channel")
        except Exception:
            return
        parent = (msg.get("parent_header") or {}).get("msg_id")
        kind = msg["msg_type"]
        content = msg.get("content") or {}
        if channel == "iopub" and kind == "status" and content.get("execution_state") in ("restarting", "autorestarting", "dead"):
            if time.monotonic() < self.expect_restart_until:
                return
            # What is on screen would not be true of the kernel that comes after it
            if self.km.join is not None:
                self.lost = RemoteError(f"The kernel on {self.km.name} was restarted or stopped, perhaps from its own page there, or because memory ran out.")
            else:
                self.lost = RemoteError(f"The kernel on {self.km.name} stopped by itself, often because memory ran out.")
            return
        if channel == "shell" and kind == "execute_reply":
            self._arrived(parent, "reply")
        elif channel == "iopub" and kind == "status" and content.get("execution_state") == "idle":
            self._arrived(parent, "idle")
        if channel in self.queues:
            self.queues[channel].put_nowait(msg)

    def _arrived(self, msg_id: Any, what: str) -> None:
        missing = self.running.get(msg_id)
        if missing is None:
            return
        missing.discard(what)
        if not missing:
            self.running.pop(msg_id, None)
            self.sent.discard(msg_id)

    def _send(self, channel: str, msg_type: str, content: dict[str, Any]) -> str:
        msg_id = uuid.uuid4().hex
        header = {
            "msg_id": msg_id,
            "session": self.session,
            "username": "tundra",
            "msg_type": msg_type,
            "version": "5.3",
            "date": datetime.now(timezone.utc).isoformat(),
        }
        self.outbox.put_nowait((msg_id, json.dumps({"channel": channel, "header": header, "parent_header": {}, "metadata": {}, "content": content, "buffers": []})))
        return msg_id

    def execute(self, code: str, silent: bool = False, store_history: bool = True, user_expressions: Optional[dict[str, str]] = None) -> str:
        msg_id = self._send("shell", "execute_request", {
            "code": code, "silent": silent, "store_history": store_history,
            "user_expressions": user_expressions or {}, "allow_stdin": True, "stop_on_error": True,
        })
        # Questions too: one lost in a dropped connection must end, and one taken back must never be sent
        self.running[msg_id] = {"reply", "idle"}
        return msg_id

    def complete(self, code: str, cursor_pos: int) -> str:
        return self._send("shell", "complete_request", {"code": code, "cursor_pos": cursor_pos})

    def input(self, value: str) -> None:
        self._send("stdin", "input_reply", {"value": value})

    async def _get(self, channel: str, timeout: float) -> dict[str, Any]:
        # One listener tells of the end; the others just hear nothing
        if self.lost is not None and channel == "iopub" and self.queues["iopub"].empty():
            raise self.lost
        return await asyncio.wait_for(self.queues[channel].get(), timeout)

    async def get_iopub_msg(self, timeout: float = 1.0) -> dict[str, Any]:
        return await self._get("iopub", timeout)

    async def get_shell_msg(self, timeout: float = 1.0) -> dict[str, Any]:
        return await self._get("shell", timeout)

    async def get_stdin_msg(self, timeout: float = 1.0) -> dict[str, Any]:
        return await self._get("stdin", timeout)

    async def wait_for_ready(self, timeout: float = 60.0) -> None:
        until = time.monotonic() + timeout
        if self.km.join_busy:
            # Its shell answers only after the run there ends, which may take hours. It runs, so it is there
            self.km.join_busy = False
            try:
                await asyncio.wait_for(self.open.wait(), timeout)
            except asyncio.TimeoutError:
                raise self.lost or RemoteError(f"The kernel on {self.km.name} did not become ready.") from None
            if self.lost is not None:
                raise self.lost
            return
        asked: set[str] = set()
        while time.monotonic() < until:
            if self.lost is not None:
                raise self.lost
            asked.add(self._send("shell", "kernel_info_request", {}))
            next_ask = time.monotonic() + 2.0
            while time.monotonic() < next_ask:
                try:
                    msg = await self._get("shell", 0.5)
                except asyncio.TimeoutError:
                    if self.lost is not None:
                        raise self.lost
                    continue
                if msg["msg_type"] == "kernel_info_reply" and (msg.get("parent_header") or {}).get("msg_id") in asked:
                    self.expect_restart_until = time.monotonic() + 3.0
                    while not self.queues["iopub"].empty():
                        self.queues["iopub"].get_nowait()
                    return
        raise RemoteError(f"The kernel on {self.km.name} did not become ready.")
