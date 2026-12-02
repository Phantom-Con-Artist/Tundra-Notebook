"""Joins a kernel on a real local Jupyter server that another client also uses. Prints JSON.

argv: resources/python, the jupyter command. The server's key lives only in this process.
"""
import asyncio
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

sys.path.insert(0, sys.argv[1])
import bridge  # noqa: E402
import remote  # noqa: E402

events = []
bridge.emit_event = lambda kind, data, *_: events.append([kind, data])


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


async def main():
    token = secrets.token_hex(16)
    port = free_port()
    url = f"http://127.0.0.1:{port}"
    root = tempfile.mkdtemp(prefix="tundra-joined-")
    server = subprocess.Popen(
        [sys.argv[2], "server", "--no-browser", f"--port={port}", "--ip=127.0.0.1", f"--ServerApp.root_dir={root}", f"--IdentityProvider.token={token}"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env={**os.environ, "JUPYTER_RUNTIME_DIR": root}
    )
    out = {}
    try:
        def api(method, path, body=None):
            req = urllib.request.Request(url + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={"Authorization": f"token {token}", "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=5) as r:
                return json.loads(r.read() or b"null")

        for _ in range(100):
            try:
                api("GET", "/api")
                break
            except Exception:
                time.sleep(0.2)
        kid = api("POST", "/api/kernels", {"name": "python3"})["id"]

        # The other person: a client of their own on the same kernel
        them = remote.RemoteKernelManager(url, token, "Them", join=kid)
        await them.start_kernel()
        tc = them.client()
        tc.start_channels()
        await tc.wait_for_ready(30)

        async def theirs(code):
            msg_id = tc.execute(code)
            for _ in range(200):
                m = await tc.get_iopub_msg(timeout=0.2) if True else None
                if m and m.get("parent_header", {}).get("msg_id") == msg_id and m.get("msg_type") == "status" and m["content"].get("execution_state") == "idle":
                    return
        await theirs("df = 'from them'")

        s = bridge.KernelSession("j")
        await s.start(remote={"url": url, "token": token, "join": kid, "label": "Here"})
        for _ in range(100):
            if s.watching is not None:
                break
            await asyncio.sleep(0.05)
        out["watching"] = s.watching
        out["said"] = [d.get("watching") for k, d in events if k == "kernel_watch"]

        async def ours(cell, code):
            events.clear()
            await s.execute(cell, cell + "e", code)
            for _ in range(200):
                if any(k == "execution_completed" and d.get("cellId") == cell for k, d in events):
                    break
                await asyncio.sleep(0.05)
            await asyncio.sleep(0.2)
            return {
                "text": "".join(d.get("text") or "" for k, d in events if k == "execution_stream" and d.get("cellId") == cell),
                "written": [d.get("written") for k, d in events if k == "kernel_state" and d.get("cellId") == cell],
            }

        out["reads_theirs"] = await ours("c1", "print(df)")
        out["ours"] = await ours("c2", "x = 1")
        events.clear()
        await theirs("x = 999")
        await asyncio.sleep(0.3)
        # Their run is not reported as any cell's here
        out["their_reports"] = [d for k, d in events if k == "kernel_state"]
        out["sees_theirs"] = await ours("c3", "print(x)")
        await s.stop()
        tc.stop_channels()
        # Left running: it is theirs
        out["still_there"] = any(k["id"] == kid for k in api("GET", "/api/kernels"))
    finally:
        server.terminate()
        try:
            server.wait(10)
        except Exception:
            server.kill()
    print(json.dumps(out))


asyncio.run(main())
