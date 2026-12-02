"""When the bridge may ask a kernel a question, and what it does with a kernel shared with others. Prints JSON."""
import asyncio
import json
import sys

sys.path.insert(0, sys.argv[1])
import bridge  # noqa: E402
import remote  # noqa: E402

events = []


class Kernel:
    n = 0
    lost = None

    def execute(self, *_, **__):
        self.n += 1
        return f"m{self.n}"


class Joined:
    join = "k1"


def reply(msg_id, value):
    said = {"status": "ok", "data": {"text/plain": repr(json.dumps(value))}}
    return {"parent_header": {"msg_id": msg_id}, "msg_type": "execute_reply", "content": {"status": "ok", "user_expressions": {"tundra": said}}}


def status(parent, state):
    return {"parent_header": {"msg_id": parent}, "msg_type": "status", "content": {"execution_state": state}}


async def fails(work):
    try:
        await asyncio.wait_for(work, 2)
        return "no error"
    except Exception as e:
        return str(e)


async def main():
    bridge.emit_event = lambda kind, data, *_: events.append([kind, data])
    out = {}

    # A connection that is gone answers at once, not after the timeout
    s = bridge.KernelSession("s")
    s.kc = Kernel()
    s.kc.lost = remote.RemoteError("The session on There has ended, and its variables with it.")
    out["lost"] = await fails(s.list_files(""))

    # While pip runs, nothing else is asked; the kernel could only answer after it
    s = bridge.KernelSession("s")
    s.kc = Kernel()
    pip = asyncio.create_task(s.pip("install", ["six"]))
    await asyncio.sleep(0.05)
    out["during_pip"] = await fails(s.list_files(""))
    out["vars_during_pip"] = await s.inspect_variables()
    s._handle_shell(reply("m1", {"ok": True, "output": "done"}))
    out["pip"] = await pip

    # An answer of the wrong shape is no answer
    task = asyncio.create_task(s.package_map([]))
    await asyncio.sleep(0.05)
    s._handle_shell(reply("m2", []))
    out["bad_shape"] = await fails(task)
    task = asyncio.create_task(s.package_map([]))
    await asyncio.sleep(0.05)
    s._handle_shell(reply("m3", {"packages": [{"name": 1}, "x", {"name": "a", "version": None, "modules": [1, "m"]}], "local": [2], "missing": []}))
    out["cleaned"] = await task

    # A kernel shared with another client there
    j = bridge.KernelSession("j")
    j.kc, j.km, j.held = Kernel(), Joined(), {"ram": 5}
    j._handle_iopub(status("theirs", "busy"))
    out["while_theirs"] = await fails(j.list_files(""))
    j._handle_iopub(status("theirs", "idle"))
    out["held_after_theirs"] = j.held
    task = asyncio.create_task(j.list_files(""))
    await asyncio.sleep(0.05)
    j._handle_shell(reply("m1", {"path": "/w", "home": "/w", "entries": []}))
    out["after_theirs"] = (await task)["path"]
    # Their run ending does not make ours look finished, and their outputs are not ours
    await j.execute("c1", "e1", "x = 1")
    events.clear()
    j._handle_iopub(status("theirs", "idle"))
    j._handle_iopub({"parent_header": {"msg_id": "theirs"}, "msg_type": "update_display_data", "content": {"transient": {"display_id": "d1"}, "data": {}}})
    out["their_events"] = [e[0] for e in events]
    print(json.dumps(out))


asyncio.run(main())
