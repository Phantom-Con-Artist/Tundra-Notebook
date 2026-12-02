"""A kernel that answers it is watched: only a kernel of Tundra's own counts as watched, never a joined one. Prints JSON."""
import asyncio
import json
import sys

sys.path.insert(0, sys.argv[1])
import bridge  # noqa: E402

events = []
bridge.emit_event = lambda kind, data, *_: events.append([kind, data])


async def watching(km):
    s = bridge.KernelSession("j")
    s.kc, s.km = object(), km

    def ask(expr):
        fut = asyncio.get_running_loop().create_future()
        fut.set_result({"user_expressions": {"tundra": {"data": {"text/plain": "'true'"}}}})
        return "m", fut

    s._send_ask = ask
    events.clear()
    s._watch()
    await asyncio.sleep(0)
    return [s.watching, events[-1][1]["watching"]]


class Own:
    pass


class Joined:
    join = "k1"


async def main():
    print(json.dumps({"own": await watching(Own()), "joined": await watching(Joined())}))


asyncio.run(main())
