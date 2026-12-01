"""Runs the code Tundra asks a kernel to run, on real libraries, and prints what it answers as JSON."""
import json
import sys
import time
import types

sys.path.insert(0, sys.argv[1])
import kernel_code as k  # noqa: E402


def ask(g, *names):
    before = set(g)
    found = json.loads(eval(k.detail(list(names)), g))
    assert set(g) - {"__builtins__"} == before - {"__builtins__"}, "left names behind"
    return {d["name"]: d for d in found}


out = {}
import numpy as np  # noqa: E402

g = {"plain": 3, "text": "x" * 10_000, "mod": types}
g["a"] = np.array([[1.0, 2.0], [np.nan, np.inf]], dtype=np.float32)
g["ints"] = np.arange(10)
g["flags"] = np.array([True, False, True, True])
g["empty"] = np.zeros((0, 3))
g["scalar"] = np.float64(2)
g["objs"] = np.array(["a", None], dtype=object)
g["cplx"] = np.array([1 + 2j])
g["big"] = np.ones((60_000, 1000), dtype=np.float32)
g["strided"] = np.arange(100.0).reshape(10, 10)[:, ::2].T
# Patterns that fall in step with any regular sample
g["step"] = np.ones(62_000_000, dtype=np.float32)
g["step"][::32] = np.nan
g["grid"] = np.zeros((8000, 8000), dtype=np.float32)
g["grid"][::6] = 1
state_np = np.random.get_state()[1].copy()
t = time.time()
out["numpy"] = ask(g, "a", "ints", "flags", "empty", "scalar", "objs", "cplx", "big", "strided", "plain", "text", "gone", "step", "grid")
out["secs"] = time.time() - t
out["np_rng_same"] = bool((np.random.get_state()[1] == state_np).all())


class Bad:
    @property
    def shape(self):
        raise RuntimeError("no")

    def __repr__(self):
        raise RuntimeError("no")


class Slow:
    def __len__(self):
        raise KeyboardInterrupt


g["bad"], g["slow"] = Bad(), Slow()
out["bad"] = ask(g, "bad", "slow", "a")

try:
    import pandas as pd

    g["df"] = pd.DataFrame({"n": [1.0, None, 3.0, 4.0], "s": ["a", None, None, "b"], "d": pd.to_datetime(["2020-01-01"] * 4), "b": [True, False, True, True], "c": pd.Categorical(["x", "y", "x", "x"])})
    g["df"]["o"] = [[1], {}, None, 3]
    g["ser"] = pd.Series([1, 2, None], name="q")
    g["wide"] = pd.DataFrame(np.zeros((3, 500)))
    g["dup"] = pd.DataFrame([[1, 2]], columns=["x", "x"])
    g["nodf"] = pd.DataFrame()
    g["long"] = pd.DataFrame({"x": np.arange(3_000_000)})
    g["every4"] = pd.DataFrame({"b": np.where(np.arange(3_000_000) % 4 == 0, np.nan, np.arange(3_000_000) % 2)})
    g["multi"] = pd.DataFrame({("a", 1): [1], ("b", 2): [2]})
    out["pandas"] = ask(g, "df", "ser", "wide", "dup", "nodf", "long", "multi", "every4")
except ImportError:
    pass
try:
    import polars as pl

    g["pf"] = pl.DataFrame({"n": [1.0, None, 3.0], "s": ["a", None, "b"], "f": [float("nan"), 1.0, 2.0]})
    g["pl4"] = pl.DataFrame({"b": [None if i % 4 == 0 else i % 2 for i in range(2_400_000)]})
    g["lazy"] = g["pf"].lazy()
    out["polars"] = ask(g, "pf", "lazy", "pl4")
except ImportError:
    pass
try:
    import torch

    g["t"] = torch.tensor([1.0, float("nan"), 3.0], requires_grad=True)
    g["half"] = torch.ones(4, 4, dtype=torch.bfloat16)
    g["meta"] = torch.empty(3, device="meta")
    g["sparse"] = torch.eye(3).to_sparse()
    g["ti"] = torch.arange(5)
    g["tstep"] = torch.ones(62_000_000)
    g["tstep"][::32] = float("nan")
    net = torch.nn.Sequential(torch.nn.Linear(3, 4), torch.nn.BatchNorm1d(4), torch.nn.Linear(4, 1))
    net(torch.ones(2, 3)).sum().backward()
    net[0].weight.requires_grad_(False)
    with torch.no_grad():
        net[2].weight[0, 0] = float("nan")
    net.eval()
    g["net"] = net
    g["fresh_net"] = torch.nn.Linear(2, 2)
    state = torch.random.get_rng_state().clone()
    out["torch"] = ask(g, "t", "half", "meta", "sparse", "ti", "net", "fresh_net", "tstep")
    out["rng_same"] = bool((torch.random.get_rng_state() == state).all())
    out["grad_same"] = g["t"].grad is None
except ImportError:
    pass
try:
    import jax.numpy as jnp

    g["j"] = jnp.array([1.0, jnp.nan])
    out["jax"] = ask(g, "j")
except ImportError:
    pass
out["memory"] = json.loads(eval(k.memory(), g))
out["freed"] = json.loads(eval(k.free(), g))
bare = {}
out["bare"] = json.loads(eval(k.memory(), bare))
print(json.dumps(out))
