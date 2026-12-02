"""What the kernel says each run wrote and deleted, from a real local kernel. Prints JSON."""
import asyncio
import json
import os
import sys
import time

sys.path.insert(0, sys.argv[1])
import bridge  # noqa: E402

PYTHON = sys.argv[2]
events = []


async def main():
    bridge.emit_event = lambda kind, data, *_: events.append([kind, data])
    s = bridge.KernelSession("w")
    await s.start(python_path=PYTHON, cwd=os.getcwd())
    out = {}
    n = 0

    async def run(code):
        nonlocal n
        n += 1
        cell = f"c{n}"
        events.clear()
        await s.execute(cell, f"e{n}", code)
        for _ in range(200):
            if any(k == "execution_completed" and d.get("cellId") == cell for k, d in events):
                break
            await asyncio.sleep(0.05)
        await asyncio.sleep(0.1)
        said = [d for k, d in events if k == "kernel_state" and d.get("cellId") == cell]
        outputs = [[k, d.get("text")] for k, d in events if k in ("execution_output", "execution_stream", "execution_display_data") and d.get("cellId") == cell]
        return said[-1] if said else None, outputs

    for _ in range(100):
        if s.watching is not None:
            break
        await asyncio.sleep(0.05)
    out["watching"] = s.watching
    out["write"] = (await run("x = 1"))[0]
    out["alias"] = (await run("y = x"))[0]
    out["same_object"] = (await run("y = x"))[0]
    out["delete"] = (await run("del x"))[0]
    out["exec"] = (await run("exec('z = 2')"))[0]
    out["global"] = (await run("def f():\n    global g\n    g = 1\nf()"))[0]
    out["failed"] = (await run("a = 1\n1/0"))[0]
    out["quiet"] = await run("q = 5\nq")
    out["bad"] = (await run("class Bad:\n    def __eq__(s, o): raise RuntimeError\n    def __repr__(s): raise RuntimeError\n    def __len__(s): raise RuntimeError\n    __hash__ = None\nb = Bad()"))[0]
    many, _ = await run("for i in range(5000):\n    globals()[f'v{i}'] = i")
    out["many"] = [len(many["written"]), many["ms"] < 50]
    out["reset"] = (await run("%reset -f"))[0]
    out["after_reset"] = (await run("r = 1"))[0]
    await s.restart()
    for _ in range(100):
        if s.watching is not None:
            break
        await asyncio.sleep(0.05)
    out["after_restart"] = (await run("k = 1"))[0]
    out["names_left"] = (await run("print(sorted(n for n in dir() if 'tundra' in n.lower()))"))[1]
    await s.stop()
    for v in out.values():
        if isinstance(v, dict):
            v.pop("ms", None)
    print(json.dumps(out))


asyncio.run(main())
