"""A cell's answer that is already waiting behind the memory answer still gets the right difference."""
import asyncio
import json
import sys

sys.path.insert(0, sys.argv[1])
import bridge  # noqa: E402

done = []


class Kernel:
    n = 0

    def execute(self, *_, **__):
        self.n += 1
        return f"m{self.n}"


def answer(msg_id, key, ram):
    said = {"status": "ok", "data": {"text/plain": repr(json.dumps({"ram": ram, "vram": None, "devices": []}))}}
    return {"parent_header": {"msg_id": msg_id}, "msg_type": "execute_reply", "content": {"status": "ok", "user_expressions": {key: said}}}


async def main():
    bridge.emit_event = lambda kind, data, *_: None
    s = bridge.KernelSession("s")
    s.kc = Kernel()
    seen = []
    s._maybe_finish_execution = lambda i: seen.append(s.executions[i].memory)
    await s.execute("c1", "e1", "import torch")
    asked, first = "m1", "m2"
    s._handle_shell(answer(asked, "tundra", 100))
    s._handle_shell(answer(first, "tundra_mem", 150))
    s.executions.clear()
    await asyncio.sleep(0.05)
    await s.execute("c2", "e2", "y = 1")
    s._handle_shell(answer("m3", "tundra_mem", 160))

    # Asking while the kernel is restarted ends, and says nothing
    s.executions.clear()
    s.kc.complete = lambda *_: "c1"
    waits = [asyncio.create_task(s.inspect_variables()), asyncio.create_task(s.complete("x", 1))]
    await asyncio.sleep(0.05)
    s._drop_pending()
    ended = await asyncio.wait_for(asyncio.gather(*waits, return_exceptions=True), 2)
    print(json.dumps({"memory": seen, "ended": [repr(e) if isinstance(e, BaseException) else e for e in ended]}))


asyncio.run(main())
