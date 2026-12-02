"""
Code a kernel is asked to run between cells, to say what it holds. Each piece is one
expression: it leaves no name behind, is not in the history, imports no library the
notebook has not imported, and never raises.
"""

PROBE = r'''
import sys, json

def human(n):
    for unit in ('B', 'KB', 'MB', 'GB'):
        if n < 1024 or unit == 'GB':
            return ('%d %s' if unit == 'B' else '%.1f %s') % (n, unit)
        n /= 1024

def num(x):
    try:
        x = float(x)
        return '%d' % x if x == int(x) and abs(x) < 1e15 else '%.4g' % x
    except Exception:
        return str(x)[:40]

def loaded(name):
    return sys.modules.get(name)

def memory(full):
    ram = None
    try:
        import os
        with open('/proc/self/statm') as f:
            ram = int(f.read().split()[1]) * os.sysconf('SC_PAGE_SIZE')
    except Exception:
        ps = loaded('psutil')
        if ps:
            try:
                ram = ps.Process().memory_info().rss
            except Exception:
                pass
    vram, devices = None, []
    torch = loaded('torch')
    try:
        if torch and torch.cuda.is_available() and torch.cuda.is_initialized():
            vram = 0
            # Asking about a card nobody uses would take memory on it
            used = [i for i in range(torch.cuda.device_count()) if torch.cuda.memory_reserved(i)] or [torch.cuda.current_device()]
            for i in range(torch.cuda.device_count()):
                held = torch.cuda.memory_allocated(i)
                vram += held
                if full and i in used:
                    free, total = torch.cuda.mem_get_info(i)
                    devices.append({'name': torch.cuda.get_device_name(i), 'free': free, 'total': total, 'allocated': held, 'reserved': torch.cuda.memory_reserved(i)})
        elif torch and torch.backends.mps.is_available() and torch.mps.current_allocated_memory() > 0:
            vram = torch.mps.current_allocated_memory()
            if full:
                total = torch.mps.recommended_max_memory()
                held = torch.mps.driver_allocated_memory()
                devices.append({'name': 'Apple GPU', 'free': max(0, total - held), 'total': total, 'allocated': vram, 'reserved': held})
    except Exception:
        pass
    return {'ram': ram, 'vram': vram, 'devices': devices}
'''

DETAIL = PROBE + r'''
FULL = 50000000
SAMPLE = 1000000
CHUNK = 4000000
COLUMNS = 100
ROWS = 2000000
# Missing values are counted up to here, and sampled beyond
COUNTED = 20000000

def rows_said(shape):
    return ' × '.join(str(int(n)) for n in shape) or 'one value'

def part_of(v, n):
    """
    Single places picked at random, with a generator of our own. A regular step would fall
    in with any pattern in the data, whatever its shape. Only the picked values are copied.
    """
    if n <= FULL:
        return v, False
    torch = loaded('torch')
    if torch and isinstance(v, torch.Tensor):
        gen = torch.Generator().manual_seed(0)
        return v[tuple(torch.randint(0, s, (SAMPLE,), generator=gen).to(v.device) for s in v.shape)], True
    gen = loaded('numpy').random.default_rng(0)
    return v[tuple(gen.integers(0, s, SAMPLE) for s in v.shape)], True

def some_rows(n):
    np = loaded('numpy')
    return np.unique(np.random.default_rng(0).integers(0, n, ROWS))

def pieces(v, n):
    """Slices along the longest side, so no step copies much at once."""
    if n <= CHUNK or not len(v.shape):
        yield v
        return
    side = max(range(len(v.shape)), key=lambda k: v.shape[k])
    per = max(1, int(v.shape[side] * CHUNK / n))
    for i in range(0, v.shape[side], per):
        yield v[(slice(None),) * side + (slice(i, i + per),)]

def measure(d, v, n, lib, floating, boolean):
    """Range, mean, and what is no number. `lib` is numpy, or torch on the device the tensor is on."""
    if not n:
        return
    part, sampled = part_of(v, n)
    size = 1
    for s in part.shape:
        size *= int(s)
    if boolean:
        whole = [p.compressed() if hasattr(p, 'compressed') else p for p in pieces(part, size)]
        yes = sum(int(p.sum()) for p in whole)
        size = sum(int(p.numel() if hasattr(p, 'numel') else p.size) for p in whole)
        d['facts'].append(['True', '%d of %d' % (yes, size)])
    else:
        nan = inf = good = 0
        lo = hi = None
        mean = away = 0.0
        for p in pieces(part, size):
            if hasattr(p, 'compressed'):
                p = p.compressed()
            if floating:
                bad = lib.isnan(p)
                nan += int(bad.sum())
                endless = lib.isinf(p)
                inf += int(endless.sum())
                p = p[~(bad | endless)]
            if not int(p.numel() if hasattr(p, 'numel') else p.size):
                continue
            if hasattr(p, 'double'):
                # Apple GPUs have no double
                p = p.float() if p.device.type == 'mps' else p.double()
            else:
                p = p.astype('float64')
            count = int(p.numel() if hasattr(p, 'numel') else p.size)
            a, b = float(p.min()), float(p.max())
            lo = a if lo is None else min(lo, a)
            hi = b if hi is None else max(hi, b)
            # Put together piece by piece, so large numbers close to each other keep their spread
            m = float((p / count).sum())
            d2 = float((((p - m) / b1) ** 2).sum()) * b1 * b1 if (b1 := max(abs(a - m), abs(b - m))) else 0.0
            gap = m - mean
            both = good + count
            away += d2 + gap * gap * good * count / both
            mean += gap * count / both
            good = both
        if good:
            d['facts'] += [['Min', num(lo)], ['Max', num(hi)], ['Mean', num(mean)]]
            # Beyond what a number can hold, nothing is said
            if away == away and away != float('inf'):
                d['facts'].append(['Spread', num((away / good) ** 0.5)])
        if nan:
            d['warnings'].append('%d NaN' % nan)
        if inf:
            d['warnings'].append('%d infinite' % inf)
    if sampled:
        d['notes'].append('From a sample of %d of %d values.' % (size, n))

def array(d, v):
    np = loaded('numpy')
    d['facts'] += [['Shape', rows_said(v.shape)], ['Type', str(v.dtype)], ['Memory', human(int(v.nbytes))], ['Device', 'cpu']]
    if hasattr(v, 'compressed'):
        hidden = int(np.ma.count_masked(v))
        if hidden:
            d['notes'].append('%d masked values are left out.' % hidden)
    else:
        # A matrix never becomes one row of values
        v = np.asarray(v)
    if v.dtype.kind in 'biuf':
        measure(d, v, int(v.size), np, v.dtype.kind == 'f', v.dtype.kind == 'b')

def values_of(t):
    t = t.detach()
    torch = loaded('torch')
    if t.is_quantized:
        return t.dequantize()
    if t.layout is torch.strided:
        return t
    if t.is_mkldnn:
        return t.to_dense()
    return t.coalesce().values() if t.layout is torch.sparse_coo else t.values()

def bytes_of(t):
    torch = loaded('torch')
    if t.layout is torch.strided or t.is_mkldnn:
        parts = [t]
    elif t.layout is torch.sparse_coo:
        t = t.detach()
        parts = [t._indices(), t._values()]
    else:
        t = t.detach()
        rows = t.layout in (torch.sparse_csr, torch.sparse_bsr)
        parts = [t.crow_indices(), t.col_indices(), t.values()] if rows else [t.ccol_indices(), t.row_indices(), t.values()]
    return sum(int(p.numel()) * int(p.element_size()) for p in parts)

def size_of(t):
    t = values_of(t)
    return float((t.abs() if t.is_complex() else t).float().norm())

def tensor(d, v):
    torch = loaded('torch')
    n = int(v.numel())
    d['facts'] += [['Shape', rows_said(v.shape)], ['Type', str(v.dtype).replace('torch.', '')], ['Memory', human(bytes_of(v))], ['Device', str(v.device)]]
    if v.requires_grad:
        g = v.grad if v.is_leaf else None
        d['facts'].append(['Gradients', 'on, none yet' if g is None else 'on, size %s' % num(size_of(g))])
        if g is not None and not bool(torch.isfinite(values_of(g)).all()):
            d['warnings'].append('gradient has NaN or infinite values')
    if v.device.type == 'meta':
        d['notes'].append('It holds no values yet.')
    elif v.layout is not torch.strided or v.is_complex() or v.is_quantized:
        d['notes'].append('Values of this kind are not measured.')
    else:
        with torch.no_grad():
            measure(d, v.detach(), n, torch, v.is_floating_point(), v.dtype is torch.bool)

def model(d, v):
    torch = loaded('torch')
    ps = list(v.named_parameters())
    count = sum(int(p.numel()) for _, p in ps)
    held = sum(bytes_of(p) for _, p in ps)
    trains = sum(int(p.numel()) for _, p in ps if p.requires_grad)
    where = sorted(set(str(p.device) for _, p in ps))
    d['facts'] += [['Parameters', str(count)], ['Trainable', str(trains)], ['Memory', human(held)], ['Device', ', '.join(where) or 'none'], ['Mode', 'training' if v.training else 'evaluating']]
    if len(where) > 1:
        d['warnings'].append('parts are on different devices: ' + ', '.join(where))
    budget, size, seen, all_seen = FULL, 0.0, False, True
    with torch.no_grad():
        for name, p in ps:
            g = p.grad
            if budget < p.numel() or p.device.type == 'meta':
                d['notes'].append('Not every weight was looked at.')
                all_seen = False
                break
            budget -= int(p.numel())
            bad = int((~torch.isfinite(values_of(p))).sum())
            if bad:
                nan = int(torch.isnan(values_of(p)).sum())
                d['warnings'].append('%s has %d %s' % (name, bad, 'NaN' if nan == bad else 'NaN or infinite values'))
            if g is not None:
                seen = True
                size += size_of(g) ** 2
    # Of some weights, no size is the whole one, and none is not none
    if ps and all_seen:
        d['facts'].append(['Gradient size', num(size ** 0.5) if seen else 'none yet'])
    if seen and (size != size or size == float('inf')):
        d['warnings'].append('gradients hold NaN or infinite values')

def table(d, v):
    pd = loaded('pandas')
    if isinstance(v, pd.Series):
        v = v.to_frame(str(v.name) if v.name is not None else 'value')
    d['facts'] += [['Rows', str(len(v))], ['Columns', str(v.shape[1])], ['Memory', human(int(v.memory_usage(deep=False).sum()))]]
    part = v
    if len(v) > ROWS:
        part = v.take(some_rows(len(v)))
        d['notes'].append('Ranges%s are from a sample of %d of %d rows.' % (' and missing values' if len(v) > COUNTED else '', len(part), len(v)))
    d['columns'] = []
    for i in range(min(v.shape[1], COLUMNS)):
        s = part.iloc[:, i]
        c = {'name': str(v.columns[i])[:80], 'type': str(s.dtype)}
        try:
            whole = v.iloc[:, i] if len(v) <= COUNTED else s
            missing = int(whole.isna().sum())
            c['missing'] = round(missing * len(v) / len(whole)) if len(whole) else 0
            c['missingPercent'] = round(100.0 * missing / len(whole), 1) if len(whole) else 0
            some = bool(s.notna().any())
            if pd.api.types.is_numeric_dtype(s.dtype) and not pd.api.types.is_bool_dtype(s.dtype) and some:
                q = s.quantile([0, 0.25, 0.5, 0.75, 1])
                c.update(zip(('min', 'low', 'median', 'high', 'max'), (num(x) for x in q)))
            elif pd.api.types.is_datetime64_any_dtype(s.dtype) and some:
                c['min'], c['max'] = str(s.min())[:19].replace(' 00:00:00', ''), str(s.max())[:19].replace(' 00:00:00', '')
        except Exception:
            pass
        d['columns'].append(c)
    if v.shape[1] > COLUMNS:
        d['notes'].append('The first %d of %d columns.' % (COLUMNS, v.shape[1]))

def polars_table(d, v):
    pl = loaded('polars')
    if isinstance(v, pl.LazyFrame):
        schema = v.collect_schema()
        d['columns'] = [{'name': k, 'type': str(t)} for k, t in list(schema.items())[:COLUMNS]]
        d['facts'].append(['Columns', str(len(schema))])
        d['notes'].append('Lazy: not computed, so only the columns are known.')
        return
    if isinstance(v, pl.Series):
        v = v.to_frame()
    d['facts'] += [['Rows', str(v.height)], ['Columns', str(v.width)], ['Memory', human(int(v.estimated_size()))]]
    part = v
    if v.height > ROWS:
        part = v.sample(ROWS, seed=0)
        d['notes'].append('Ranges are from a sample of %d of %d rows.' % (part.height, v.height))
    d['columns'] = []
    for s in part.get_columns()[:COLUMNS]:
        c = {'name': s.name[:80], 'type': str(s.dtype)}
        try:
            whole = v[s.name]
            c['missing'] = int(whole.null_count()) + (int(whole.is_nan().sum() or 0) if s.dtype.is_float() else 0)
            c['missingPercent'] = round(100.0 * c['missing'] / v.height, 1) if v.height else 0
            s = s.drop_nulls()
            if s.dtype.is_float():
                s = s.drop_nans()
            if s.dtype.is_numeric() and s.len():
                c.update({k: num(s.quantile(q)) for k, q in (('min', 0.0), ('low', 0.25), ('median', 0.5), ('high', 0.75), ('max', 1.0))})
        except Exception:
            pass
        d['columns'].append(c)
    if v.width > COLUMNS:
        d['notes'].append('The first %d of %d columns.' % (COLUMNS, v.width))

def describe(name, v):
    d = {'name': name, 'type': type(v).__name__, 'facts': [], 'warnings': [], 'notes': []}
    torch, np, pd, pl, jax = (loaded(m) for m in ('torch', 'numpy', 'pandas', 'polars', 'jax'))
    try:
        if torch and isinstance(v, torch.Tensor):
            tensor(d, v)
        elif torch and isinstance(v, torch.nn.Module):
            model(d, v)
        elif pd and isinstance(v, (pd.DataFrame, pd.Series)):
            table(d, v)
        elif pl and isinstance(v, (pl.DataFrame, pl.LazyFrame, pl.Series)):
            polars_table(d, v)
        elif np and isinstance(v, np.ndarray):
            array(d, v)
        elif jax and np and isinstance(v, getattr(jax, 'Array', ())):
            where = ', '.join(sorted(str(x) for x in v.devices()))
            if int(v.size) <= FULL:
                array(d, np.asarray(v))
                d['facts'] = [f if f[0] != 'Device' else ['Device', where] for f in d['facts']]
            else:
                d['facts'] += [['Shape', rows_said(v.shape)], ['Type', str(v.dtype)], ['Device', where]]
        else:
            try:
                d['facts'].append(['Size', human(sys.getsizeof(v))])
                if isinstance(v, (list, tuple, dict, set, str, bytes)):
                    d['facts'].append(['Length', str(len(v))])
            except Exception:
                d['notes'].append('It cannot be measured.')
    except Exception as e:
        # A measure that does not fit in GPU memory must not cost the rest
        d['notes'].append('It could not be measured: %s.' % type(e).__name__)
    if not d['facts'] and not d['notes']:
        d['notes'].append('It cannot be measured.')
    return d

found = []
for name in names:
    if name in g:
        found.append(describe(name, g[name]))
out = json.dumps(found)
'''

FREE = PROBE + r'''
before = memory(True)
import gc
gc.collect()
torch = loaded('torch')
try:
    if torch and torch.cuda.is_available() and torch.cuda.is_initialized():
        torch.cuda.empty_cache()
    elif torch and torch.backends.mps.is_available():
        torch.mps.empty_cache()
except Exception:
    pass
out = json.dumps({'before': before, 'after': memory(True)})
'''


def expression(code, **given):
    named = ", ".join(f"{key!r}: {value!r}" for key, value in given.items())
    return f"(lambda d: (__import__('builtins').exec({code!r}, d), d['out'])[1])({{'g': globals(), {named}}})"


def detail(names):
    return expression(DETAIL, names=[str(n) for n in names])


# After every run, so it is as little as it can be
LIGHT = r'''
import sys, json, os
ram = vram = None
try:
    with open('/proc/self/statm') as f:
        ram = int(f.read().split()[1]) * os.sysconf('SC_PAGE_SIZE')
except Exception:
    try:
        ram = sys.modules['psutil'].Process().memory_info().rss
    except Exception:
        pass
t = sys.modules.get('torch')
if t:
    try:
        if t.cuda.is_available() and t.cuda.is_initialized():
            vram = sum(t.cuda.memory_allocated(i) for i in range(t.cuda.device_count()))
        elif t.backends.mps.is_available():
            vram = t.mps.current_allocated_memory()
    except Exception:
        pass
out = json.dumps({'ram': ram, 'vram': vram})
'''
LIGHT_EXPRESSION = expression(LIGHT)


def memory(full=True):
    if not full:
        return LIGHT_EXPRESSION
    return expression(PROBE + f"\nout = json.dumps(memory({bool(full)}))\n")


def free():
    return expression(FREE)


# What is installed, what each package provides and needs. The analyzer runs the same
# code on this machine, so both answers have one shape.
PACKAGES = r'''
import json, os, re, sys
import importlib.metadata as md

def packages(req):
    normal = lambda n: re.sub(r"[-_.]+", "-", n).lower()
    provides = {}
    try:
        for module, dists in md.packages_distributions().items():
            for d in dists:
                provides.setdefault(normal(d), set()).add(module)
    except Exception:
        pass
    found = {}
    # One broken package must not hide the others
    for d in md.distributions():
        try:
            meta = d.metadata
            name = meta.get("Name") if meta is not None else None
            if not isinstance(name, str) or not name or normal(name) in found:
                continue
            requires = d.requires or []
            version = d.version or ""
            summary = meta.get("Summary") or ""
        except Exception:
            continue
        needs = set()
        for r in requires:
            # Optional extras are not needed unless somebody asked for them
            if re.search(r";.*\bextra\s*==", r):
                continue
            m = re.match(r"\s*([A-Za-z0-9][A-Za-z0-9._-]*)", r)
            if m:
                needs.add(normal(m.group(1)))
        found[normal(name)] = {
            "name": name,
            "version": str(version),
            "summary": str(summary)[:160],
            "modules": sorted(provides.get(normal(name), ())),
            "needs": sorted(needs),
        }
    folder = req.get("folder")
    stdlib = set(sys.stdlib_module_names) | {"__future__"}
    here = lambda m: folder and (os.path.exists(os.path.join(folder, m + ".py")) or os.path.isdir(os.path.join(folder, m)))
    asked = [m for m in req.get("modules", []) if m not in stdlib]
    known = {m for p in found.values() for m in p["modules"]}
    return {
        "packages": sorted(found.values(), key=lambda p: p["name"].lower()),
        "local": sorted(m for m in asked if m not in known and here(m)),
        "missing": sorted(m for m in asked if m not in known and not here(m)),
    }
'''


def packages(modules):
    """Asked of the kernel: its own folder holds what the notebook may import as files."""
    return expression(PACKAGES + "\nout = json.dumps(packages({'modules': modules, 'folder': '.'}))\n", modules=[str(m) for m in modules])


FILES = r'''
import json, os
def here():
    try:
        return os.getcwd()
    except OSError:
        return ''
home = here()
try:
    p = os.path.abspath(os.path.expanduser(path or '.'))
    # A dataset folder may hold a million files on a slow disk: look at a few, count a few more
    seen, more = [], 0
    with os.scandir(p) as found:
        for e in found:
            if len(seen) < 5000:
                try:
                    seen.append((e.name, e.is_dir()))
                except OSError:
                    pass
            elif more < 100000:
                more += 1
            else:
                break
    seen.sort(key=lambda x: (not x[1], x[0].lower()))
    more += max(0, len(seen) - 500)
    items = []
    for name, folder in seen[:500]:
        try:
            st = os.stat(os.path.join(p, name))
        except OSError:
            continue
        items.append({'name': name, 'dir': folder, 'size': None if folder else st.st_size, 'modified': st.st_mtime})
    up = os.path.dirname(p)
    out = json.dumps({'path': p, 'parent': up if up != p else None, 'home': home or p, 'entries': items, 'more': more})
except (OSError, ValueError) as e:
    out = json.dumps({'path': str(path), 'home': home, 'problem': ((getattr(e, 'strerror', None) or 'It could not be read') + '.') if isinstance(e, OSError) else 'That is not a folder name.'})
'''


def files(path):
    """One folder there; the kernel's own folder when no path is given."""
    return expression(FILES, path=str(path))


PIP = r'''
import json, os, signal, subprocess, sys, importlib
if not names or any(not n.strip() or n.strip().startswith('-') or '\x00' in n for n in names):
    out = json.dumps({'ok': False, 'output': 'That is not a package name.'})
else:
    args = [sys.executable, '-m', 'pip', action, '--disable-pip-version-check', '--no-input'] + (['-y'] if action == 'uninstall' else []) + [n.strip() for n in names]
    try:
        # Its own group: builds start compilers, and a stop must reach them too
        proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=os.name == 'posix')
        try:
            said, _ = proc.communicate(timeout=900)
            said = said.decode('utf-8', 'replace').strip()
            if proc.returncode != 0 and 'No module named pip' in said:
                said = 'This Python there has no pip. Install packages with the tool that made it, in a cell.'
            importlib.invalidate_caches()
            out = json.dumps({'ok': proc.returncode == 0, 'output': said[-6000:]})
        except BaseException as e:
            try:
                os.killpg(proc.pid, signal.SIGKILL) if os.name == 'posix' else proc.kill()
            except OSError:
                pass
            proc.wait()
            if not isinstance(e, subprocess.TimeoutExpired):
                raise
            out = json.dumps({'ok': False, 'output': 'pip did not finish within 15 minutes, so it was stopped.'})
    except KeyboardInterrupt:
        out = json.dumps({'ok': False, 'output': 'Stopped.'})
    except Exception as e:
        out = json.dumps({'ok': False, 'output': 'pip could not be started: ' + type(e).__name__ + '.'})
'''


def pip(action, names):
    """Install or remove, in the kernel's own Python. Names come as a list, never as a command line."""
    if action not in ("install", "uninstall"):
        raise ValueError(action)
    return expression(PIP, action=action, names=[str(n) for n in names])


# Installed once per kernel life. Before and after each run it notes which object every
# name points to, by identity only: no references are kept, and no user code is called.
# What changed goes back in a message of Tundra's own, never as output.
WATCH = r'''
import json, time, re
ip = g['get_ipython']() if callable(g.get('get_ipython')) else None
if ip is None or not hasattr(ip, 'events') or not hasattr(ip, 'kernel'):
    out = json.dumps(False)
else:
    for event, fn in getattr(ip, '_tundra_watch', ()):
        try:
            ip.events.unregister(event, fn)
        except Exception:
            pass

    def make(ip):
        # depth: a cell that runs another (get_ipython().run_cell) is one run, reported once
        state = {'depth': 0}
        # IPython's own: its history (_, __, _5, _i5, _oh ...), dunders, the last shell exit code
        own = re.compile(r'_{1,3}|_i{1,3}|_i?\d+|_oh|_ih|_dh|_exit_code|__(?:name|doc|package|loader|spec|builtin|builtins|file)__').fullmatch

        def names():
            hidden = ip.user_ns_hidden
            seen = {}
            for k, v in list(ip.user_ns.items()):
                # IPython's own names are not the notebook's; the person's private ones are
                if not isinstance(k, str) or own(k) or (k in hidden and hidden[k] is v):
                    continue
                seen[k] = id(v)
            return seen

        def parent():
            return getattr(ip, 'parent_header', None) or ip.kernel.get_parent()

        def before(info=None):
            # A new request while one seems open means a run never ended: start over, not stay silent
            if state['depth'] and state.get('parent_id') != ((parent() or {}).get('header') or {}).get('msg_id'):
                state['depth'] = 0
            state['depth'] += 1
            if state['depth'] > 1:
                return
            try:
                state['names'] = names()
                state['parent'] = parent()
                state['parent_id'] = ((state['parent'] or {}).get('header') or {}).get('msg_id')
            except Exception:
                state.pop('names', None)

        def after(result=None):
            state['depth'] = max(0, state['depth'] - 1)
            if state['depth']:
                return
            try:
                if 'names' not in state:
                    return
                t = time.perf_counter()
                was, now = state.pop('names'), names()
                written = sorted(k for k, v in now.items() if was.get(k) != v)
                deleted = sorted(k for k in was if k not in now)
                failed = bool(result is not None and not getattr(result, 'success', True))
                content = {'written': written, 'deleted': deleted, 'failed': failed, 'ms': (time.perf_counter() - t) * 1000}
                ip.kernel.session.send(ip.kernel.iopub_socket, 'tundra_state', content, parent=state.pop('parent', None), ident=b'tundra_state')
            except Exception:
                pass

        return [('pre_run_cell', before), ('post_run_cell', after)]

    hooks = make(ip)
    for event, fn in hooks:
        ip.events.register(event, fn)

    # A thread a cell starts prints into that cell. ipykernel keeps the cell of each output in its own
    # context variables, which a new thread does not inherit, so without this a thread's print lands in
    # whichever cell runs at that moment. Only those variables are carried over; nothing else changes.
    import threading, sys, contextvars

    def carry_into_threads():
        if getattr(threading.Thread.start, '_tundra', False):
            return

        def carried():
            found = []
            for o in (sys.stdout, sys.stderr, getattr(ip, 'displayhook', None), getattr(ip, 'display_pub', None)):
                v = getattr(o, '_parent_header', None)
                if isinstance(v, contextvars.ContextVar):
                    try:
                        found.append((v, v.get()))
                    except LookupError:
                        pass
            return found

        start = threading.Thread.start

        def tundra_start(self, *args, **kwargs):
            try:
                values = carried()
                if values:
                    # The instance's own run, so a subclass's run is covered too
                    own = self.run

                    def run(*a, **k):
                        for v, value in values:
                            try:
                                v.set(value)
                            except Exception:
                                pass
                        return own(*a, **k)

                    self.run = run
            except Exception:
                pass
            return start(self, *args, **kwargs)

        tundra_start._tundra = True
        tundra_start.__wrapped__ = start
        threading.Thread.start = tundra_start

    # In a function, so what the new start needs stays alive and no name is left behind
    carry_into_threads()
    del carry_into_threads
    # On the shell, not among the notebook's names, so a reset keeps it and nothing shows in dir()
    ip._tundra_watch = hooks
    del hooks, make
    out = json.dumps(True)
'''


def watch():
    return expression(WATCH)
