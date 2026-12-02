"""A kernel being made elsewhere while the app quits must not be left running there."""
import asyncio
import json
import sys

sys.path.insert(0, sys.argv[1])
import bridge  # noqa: E402
from tornado.web import Application, RequestHandler  # noqa: E402

deleted = []


class Api(RequestHandler):
    def get(self):
        self.write({"version": "2"})


class Kernels(RequestHandler):
    async def post(self):
        await asyncio.sleep(1.0)
        self.write({"id": "k1"})


class Kernel(RequestHandler):
    def delete(self):
        deleted.append("k1")
        self.set_status(204)


async def main():
    app = Application([(r"/api", Api), (r"/api/kernels", Kernels), (r"/api/kernels/k1", Kernel)], log_function=lambda *_: None)
    server = app.listen(0, "127.0.0.1")
    port = list(server._sockets.values())[0].getsockname()[1]
    bridge.emit_event = lambda *_: None
    b = bridge.MultiSessionBridge()
    start = asyncio.create_task(b._get_or_create("s").start(remote={"url": f"http://127.0.0.1:{port}", "label": "There"}))
    await asyncio.sleep(0.3)
    await b.shutdown()
    # Judged as the app does: it ends the bridge right after this answer
    at_answer = list(deleted)
    failed = isinstance((await asyncio.gather(start, return_exceptions=True))[0], Exception)
    print(json.dumps({"deleted": at_answer, "failed": failed}))


asyncio.run(main())
