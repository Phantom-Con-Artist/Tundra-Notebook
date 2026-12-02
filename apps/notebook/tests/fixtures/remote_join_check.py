"""Joins kernels that already run on a pretend Jupyter server, and asks a kernel about packages and files. Prints JSON."""
import asyncio
import json
import os
import sys
import tempfile

sys.path.insert(0, sys.argv[1])
import analyzer  # noqa: E402
import kernel_code  # noqa: E402
import remote  # noqa: E402
from tornado.web import Application, RequestHandler  # noqa: E402
from tornado.websocket import WebSocketHandler  # noqa: E402

SECRET = "SECRETKEY"
S = {"posted": 0, "deleted": 0, "sockets": [], "odd": False, "info": True}


def msg(channel, kind, parent, content):
    return json.dumps({"channel": channel, "header": {"msg_type": kind}, "parent_header": {"msg_id": parent}, "content": content})


class Api(RequestHandler):
    def get(self):
        self.write({"version": "2"})


class Specs(RequestHandler):
    def get(self):
        if S["odd"]:
            return self.write({"kernelspecs": {"python3": "x", "j": {"spec": [1]}}})
        # Resources hold the key on Kaggle; they must never be passed on
        self.write({"default": "python3", "kernelspecs": {
            "python3": {"name": "python3", "spec": {"language": "python"}, "resources": {"logo": f"/k/{SECRET}/logo.png"}},
            "julia": {"name": "julia", "spec": {"language": "julia"}, "resources": {}},
        }})


class Kernels(RequestHandler):
    def get(self):
        if S["odd"]:
            # Ids that are not names, and shapes that are not kernels
            return self.write(json.dumps([{"id": "", "name": "python3"}, {"id": "../sessions", "name": "python3"}, "k", {"id": "k4", "name": "python3"}, {"id": "k4", "name": "python3"}]))
        self.write(json.dumps([
            {"id": "k1", "name": "python3", "execution_state": "idle", "connections": 1, "last_activity": "2026-12-02T06:31:19Z"},
            {"id": "k2", "name": "julia", "execution_state": "idle", "connections": 0},
            {"id": "k3", "name": "python3", "execution_state": "busy", "connections": 0},
        ]))

    def post(self):
        S["posted"] += 1
        self.set_status(201)
        self.write({"id": "../sessions/x" if S["odd"] else "new"})


class Sessions(RequestHandler):
    def get(self):
        if S["odd"]:
            return self.write(json.dumps([{"kernel": "k4", "path": 3}, 7]))
        self.write(json.dumps([{"id": "s1", "path": "work/__notebook_source__.ipynb", "kernel": {"id": "k1"}}]))


class Kernel(RequestHandler):
    def get(self, kid):
        if kid not in ("k1", "k3"):
            return self.send_error(404)
        self.write({"id": kid, "execution_state": "busy" if kid == "k3" else "idle"})

    def delete(self, kid):
        S["deleted"] += 1
        self.set_status(204)


class Channels(WebSocketHandler):
    def open(self, kid):
        S["sockets"].append(self)

    def on_message(self, raw):
        m = json.loads(raw)
        if m["header"]["msg_type"] == "kernel_info_request" and S["info"]:
            self.write_message(msg("shell", "kernel_info_reply", m["header"]["msg_id"], {}))


async def main():
    base = r"/k/" + SECRET
    app = Application([
        (base + "/api", Api), (base + "/api/kernelspecs", Specs), (base + "/api/kernels", Kernels), (base + "/api/sessions", Sessions),
        (base + r"/api/kernels/(\w+)", Kernel), (base + r"/api/kernels/(\w+)/channels", Channels),
    ], log_function=lambda *_: None)
    server = app.listen(0, "127.0.0.1")
    port = list(server._sockets.values())[0].getsockname()[1]
    url = f"http://127.0.0.1:{port}/k/{SECRET}"
    out = {}

    out["kernels"] = await remote.RemoteKernelManager(url, None, "There").kernels()

    km = remote.RemoteKernelManager(url, None, "There", join="k1")
    await km.start_kernel()
    kc = km.client()
    kc.start_channels()
    await kc.wait_for_ready(5)
    # Restarted from its own page: not mistaken for memory running out
    kc.expect_restart_until = 0
    S["sockets"][-1].write_message(msg("iopub", "status", "", {"execution_state": "restarting"}))
    await asyncio.sleep(0.3)
    out["restarted_there"] = str(kc.lost)
    kc.stop_channels()
    await km.shutdown_kernel()
    out["joined"] = {"posted": S["posted"], "deleted": S["deleted"], "id": km.kernel_id}

    async def fails(join):
        try:
            await remote.RemoteKernelManager(url, None, "There", join=join).start_kernel()
            return "no error"
        except remote.RemoteError as e:
            return str(e)

    # A busy kernel answers nothing until its run ends; joining it must not wait for that
    S["info"] = False
    busy = remote.RemoteKernelManager(url, None, "There", join="k3")
    await busy.start_kernel()
    bc = busy.client()
    bc.start_channels()
    t = asyncio.get_running_loop().time()
    await bc.wait_for_ready(3)
    out["joined_busy_quickly"] = asyncio.get_running_loop().time() - t < 2
    bc.stop_channels()
    S["info"] = True

    out["gone"] = await fails("k9")
    try:
        await remote.RemoteKernelManager(url, None, "There", join="k9").check()
        out["checked_gone"] = "no error"
    except remote.RemoteError as e:
        out["checked_gone"] = str(e)
    out["odd_id"] = await fails("../../api")

    S["odd"] = True
    out["odd_kernels"] = await remote.RemoteKernelManager(url, None, "There").kernels()
    out["odd_made"] = await fails(None)
    S["odd"] = False

    # The same answer as on this machine, asked of the kernel instead
    modules = ["tornado", "json", "nothing_like_this", "helper"]
    with tempfile.TemporaryDirectory() as d:
        open(os.path.join(d, "helper.py"), "w").close()
        os.mkdir(os.path.join(d, "Data"))
        with open(os.path.join(d, "b.csv"), "w") as f:
            f.write("12345")
        here = os.getcwd()
        os.chdir(d)
        try:
            asked = json.loads(eval(kernel_code.packages(modules), {}))
            files = json.loads(eval(kernel_code.files(""), {}))
            inside = json.loads(eval(kernel_code.files("Data"), {}))
            missing = json.loads(eval(kernel_code.files("nowhere"), {}))
            nul = json.loads(eval(kernel_code.files("a\x00b"), {}))
            many = os.path.join(d, "many")
            os.mkdir(many)
            for i in range(2600):
                open(os.path.join(many, f"f{i:05}"), "w").close()
            crowd = json.loads(eval(kernel_code.files("many"), {}))
            gone = os.path.join(d, "gone")
            os.mkdir(gone)
            os.chdir(gone)
            os.rmdir(gone)
            where_gone = json.loads(eval(kernel_code.files(""), {}))
            os.chdir(d)
            # One broken package must not hide the rest
            broken = os.path.join(d, "site")
            os.makedirs(os.path.join(broken, "bad-1.0.dist-info"))
            sys.path.insert(0, broken)
            try:
                with_broken = json.loads(eval(kernel_code.packages([]), {}))
            finally:
                sys.path.remove(broken)
        finally:
            os.chdir(here)
        out["same_packages"] = asked == analyzer.packages({"modules": modules, "folder": d})
        out["local"], out["missing"] = asked["local"], asked["missing"]
        out["files"] = {"same_place": files["path"] == os.path.realpath(d) or files["path"] == d, "entries": [[e["name"], e["dir"], e["size"]] for e in files["entries"]], "home": files["home"] == files["path"], "parent": files["parent"] == os.path.dirname(files["path"])}
        out["inside"] = inside["path"].endswith("Data") and inside["entries"] == []
        out["missing_folder"] = missing.get("problem", "")
        out["nul_folder"] = nul.get("problem", "")
        out["crowd"] = [len(crowd["entries"]), crowd["more"]]
        out["deleted_cwd"] = where_gone.get("problem", "")
        out["with_broken"] = len(with_broken["packages"]) > 5
    out["pip_refused"] = json.loads(eval(kernel_code.pip("install", ["-r", "x"]), {}))
    out["no_pip"] = json.loads(eval(kernel_code.pip("uninstall", ["tundra-not-a-package"]), {}))
    out["pip_nul"] = json.loads(eval(kernel_code.pip("install", ["six\x00"]), {}))
    out["leak"] = SECRET in json.dumps(out)
    print(json.dumps(out))


asyncio.run(main())
