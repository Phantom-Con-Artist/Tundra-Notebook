"""Drives remote.py against a small pretend Jupyter server, and prints what happened as JSON."""
import asyncio
import json
import sys

sys.path.insert(0, sys.argv[1])
import remote  # noqa: E402
from tornado.web import Application, RequestHandler  # noqa: E402
from tornado.websocket import WebSocketHandler  # noqa: E402

remote.RECONNECT_FOR = 4.0
remote.ANSWER_WITHIN = 0.6
SECRET = "SECRETKEY"
S = {"sockets": [], "gone": False, "sessions": [], "auth": [], "deleted": 0, "mode": "ok", "swallow": False, "state": "idle", "got": [], "redirected": 0, "down": False}


def msg(channel, kind, parent, content):
    return json.dumps({"channel": channel, "header": {"msg_type": kind}, "parent_header": {"msg_id": parent}, "content": content})


class Api(RequestHandler):
    def get(self, *_):
        S["auth"].append(self.request.headers.get("Authorization"))
        if S["mode"] == "redirect":
            return self.redirect("/elsewhere")
        if S["mode"] == "html":
            return self.write("<html>")
        if S["mode"] == "refused":
            return self.send_error(403)
        self.write({"version": "2"})


class Elsewhere(RequestHandler):
    def get(self):
        S["redirected"] += 1


class Kernels(RequestHandler):
    def post(self):
        self.set_status(201)
        self.write({"id": "k1"})


class Kernel(RequestHandler):
    def get(self):
        if S["down"]:
            return self.send_error(503)
        if S["gone"]:
            return self.send_error(404)
        self.write({"id": "k1", "execution_state": S["state"]})

    def delete(self):
        S["deleted"] += 1
        self.set_status(204)


class Channels(WebSocketHandler):
    def open(self):
        S["sockets"].append(self)
        S["sessions"].append(self.get_argument("session_id"))

    def on_message(self, raw):
        m = json.loads(raw)
        i, kind = m["header"]["msg_id"], m["header"]["msg_type"]
        if kind == "execute_request":
            S["got"].append(m["content"]["code"])
        if kind == "kernel_info_request":
            self.write_message(msg("shell", "kernel_info_reply", i, {}))
        elif kind == "execute_request" and not S["swallow"]:
            self.write_message(msg("iopub", "stream", i, {"name": "stdout", "text": m["content"]["code"]}))
            self.write_message(msg("shell", "execute_reply", i, {"status": "ok"}))
            if not S.get("half"):
                self.write_message(msg("iopub", "status", i, {"execution_state": "idle"}))


class Restart(RequestHandler):
    def post(self):
        self.write({"id": "k1"})


def time_passed(kc):
    kc.expect_restart_until = 0
    return True


async def drain(kc, n=4, t=1.5):
    out = []
    for _ in range(n):
        try:
            m = await kc.get_iopub_msg(t)
            out.append([m["msg_type"], m["content"].get("text") or m["content"].get("ename") or m["content"].get("execution_state")])
            if m["msg_type"] == "status":
                break
        except asyncio.TimeoutError:
            break
        except remote.RemoteError as e:
            out.append(["lost", str(e)])
            break
    return out


async def main():
    app = Application([(r"/k/" + SECRET + "/api", Api), (r"/elsewhere", Elsewhere), (r"/k/" + SECRET + "/api/kernels", Kernels), (r"/k/" + SECRET + "/api/kernels/k1", Kernel), (r"/k/" + SECRET + "/api/kernels/k1/restart", Restart), (r"/k/" + SECRET + "/api/kernels/k1/channels", Channels)], log_function=lambda *_: None)
    server = app.listen(0, "127.0.0.1")
    port = list(server._sockets.values())[0].getsockname()[1]
    url = f"http://127.0.0.1:{port}/k/{SECRET}"
    out = {"errors": []}

    async def fails(km):
        try:
            await km.check()
            return "no error"
        except remote.RemoteError as e:
            return str(e)

    for mode in ("redirect", "html", "refused"):
        S["mode"] = mode
        out["errors"].append(await fails(remote.RemoteKernelManager(url, "tok", "There")))
    S["mode"] = "ok"
    out["errors"].append(await fails(remote.RemoteKernelManager(f"http://127.0.0.1:{port}/{SECRET}x", None, "There")))
    out["errors"].append(await fails(remote.RemoteKernelManager(f"http://127.0.0.1:1/{SECRET}", None, "There")))
    out["redirected"] = S["redirected"]
    out["auth"] = S["auth"][0]

    km = remote.RemoteKernelManager(url, None, "There")
    await km.start_kernel()
    kc = km.client()
    kc.start_channels()
    await kc.wait_for_ready(5)
    kc.execute("one")
    out["run"] = await drain(kc)
    await kc.get_shell_msg(1)

    S["down"] = True
    S["sockets"][-1].close()
    while kc.open.is_set():
        await asyncio.sleep(0.01)
    # Asked for while there is no connection: it waits, then goes
    kc.execute("two")
    S["down"] = False
    out["after_drop"] = await drain(kc, t=4)
    await kc.get_shell_msg(2)
    out["same_session"] = len(set(S["sessions"])) == 1 and len(S["sessions"]) == 2

    S["swallow"] = True
    kc.execute("three")
    await asyncio.sleep(0.2)
    S["sockets"][-1].close()
    out["lost_run"] = await drain(kc, t=5)
    out["lost_reply"] = (await kc.get_shell_msg(2))["content"]["status"]
    S["swallow"] = False

    S["sockets"][-1].write_message(b"\x00")
    S["sockets"][-1].write_message("not json")
    kc.execute("four")
    out["after_nonsense"] = await drain(kc)

    # Lost behind a long run: the kernel is busy at first, and it must still be told
    S["swallow"], S["state"] = True, "busy"
    kc.execute("five")
    await asyncio.sleep(0.2)
    S["sockets"][-1].close()
    await asyncio.sleep(2.5)
    out["not_yet"] = kc.queues["iopub"].empty()
    # A run made after the connection came back is not in doubt
    six = kc.execute("six")
    S["state"] = "idle"
    out["lost_later"] = await drain(kc, t=5)
    await kc.get_shell_msg(2)
    await asyncio.sleep(1.5)
    out["new_run_kept"] = six in kc.running
    kc.running.clear()
    S["swallow"] = False

    async def drop():
        S["down"] = True
        S["sockets"][-1].close()
        while kc.open.is_set():
            await asyncio.sleep(0.01)

    # Stopped, or restarted, before it left: it must never run
    await drop()
    kc.execute("seven")
    kc.drop_unsent("KeyboardInterrupt", "Stopped.")
    out["stopped"] = await drain(kc)
    await kc.get_shell_msg(2)
    kc.execute("eight")
    kc.restarting()
    S["down"] = False
    kc.execute("nine")
    out["after_restart"] = await drain(kc, t=4)
    out["never_ran"] = not {"seven", "eight"} & set(S["got"])
    S["sockets"][-1].write_message(json.dumps({"channel": "shell", "header": {"msg_type": "execute_reply"}, "parent_header": {"msg_id": {}}, "content": "x"}))
    S["sockets"][-1].write_message(json.dumps({"channel": "iopub", "header": {"msg_type": "status"}, "parent_header": "x", "content": []}))
    await asyncio.sleep(0.3)
    out["survived"] = kc.lost is None

    # The reply came, the last word did not: how it ended is known
    while not kc.queues["shell"].empty():
        kc.queues["shell"].get_nowait()
    S["half"] = True
    kc.execute("ten")
    await asyncio.sleep(0.2)
    S["half"] = False
    S["sockets"][-1].close()
    out["half"] = [await drain(kc, t=4), (await kc.get_shell_msg(2))["content"]["status"], kc.queues["shell"].empty()]

    # A write that fails in an unknown way must not stop all later ones
    real = kc.ws.write_message

    async def broken(_):
        kc.ws.write_message = real
        raise OSError("reset")

    kc.ws.write_message = broken
    kc.execute("eleven")
    await asyncio.sleep(0.4)
    S["sockets"][-1].close()
    out["after_bad_write"] = await drain(kc, t=4)
    await kc.get_shell_msg(2)

    # The kernel dies: nothing more is sent to what comes after it, until it is restarted
    S["sockets"][-1].write_message(msg("iopub", "status", "", {"execution_state": "autorestarting"})) if time_passed(kc) else None
    await asyncio.sleep(0.3)
    out["died"] = await drain(kc)
    kc.execute("twelve")
    await asyncio.sleep(0.3)
    out["not_sent"] = "twelve" not in S["got"]
    await km.restart_kernel()
    await kc.wait_for_ready(5)
    kc.execute("thirteen")
    out["revived"] = await drain(kc, t=4)
    await kc.get_shell_msg(2)

    kc.restarting()
    S["sockets"][-1].write_message(msg("iopub", "status", "", {"execution_state": "restarting"}))
    await asyncio.sleep(0.2)
    out["asked_restart"] = kc.lost is None
    kc.expect_restart_until = 0
    S["gone"] = True
    S["sockets"][-1].close()
    out["ended"] = await drain(kc, t=5) if kc.lost else (await asyncio.sleep(2.5), await drain(kc))[1]
    out["alive"] = await km.is_alive()
    kc.stop_channels()
    await km.shutdown_kernel()
    await km.shutdown_kernel()
    out["deleted"] = S["deleted"]
    out["leak"] = SECRET in json.dumps(out)
    print(json.dumps(out))


asyncio.run(main())
