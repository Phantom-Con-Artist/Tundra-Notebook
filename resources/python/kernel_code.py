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
            for i in range(torch.cuda.device_count()):
                held = torch.cuda.memory_allocated(i)
                vram += held
                if full:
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
SAMPLE = 2000000
CHUNK = 4000000
COLUMNS = 100
ROWS = 2000000

def rows_said(shape):
    return ' × '.join(str(int(n)) for n in shape) or 'one value'

def part_of(v, n):
    """
    Places picked at random along each side, with a generator of our own. A regular step
    would fall in with any pattern in the data. Only the picked values are copied.
    """
    if n <= FULL:
        return v, False
    sides = len(v.shape)
    share = (SAMPLE / n) ** (1.0 / sides)
    torch = loaded('torch')
    if torch and isinstance(v, torch.Tensor):
        gen = torch.Generator().manual_seed(0)
        at = [torch.randint(0, s, (max(1, int(s * share)),), generator=gen).to(v.device) for s in v.shape]
    else:
        gen = loaded('numpy').random.default_rng(0)
        at = [gen.integers(0, s, max(1, int(s * share))) for s in v.shape]
    return v[tuple(x.reshape([-1 if i == k else 1 for k in range(sides)]) for i, x in enumerate(at))], True

def some_rows(n):
    np = loaded('numpy')
    return np.unique(np.random.default_rng(0).integers(0, n, ROWS))

def pieces(v, n):
    if n <= CHUNK or not len(v.shape) or v.shape[0] < 2:
        yield v
        return
    per = max(1, int(v.shape[0] * CHUNK / n))
    for i in range(0, v.shape[0], per):
        yield v[i:i + per]

def measure(d, v, n, lib, floating, boolean):
    """Range, mean, and what is no number. `lib` is numpy, or torch on the device the tensor is on."""
    if not n:
        return
    part, sampled = part_of(v, n)
    size = 1
    for s in part.shape:
        size *= int(s)
    if boolean:
        yes = sum(int(p.sum()) for p in pieces(part, size))
        d['facts'].append(['True', '%d of %d' % (yes, size)])
    else:
        nan = inf = good = 0
        lo = hi = None
        total = squares = 0.0
        for p in pieces(part, size):
            if floating:
                bad = lib.isnan(p)
                nan += int(bad.sum())
                endless = lib.isinf(p)
                inf += int(endless.sum())
                p = p[~(bad | endless)]
                if not int(p.shape[0] if len(p.shape) else 1):
                    continue
            p = p.double() if hasattr(p, 'double') else p.astype('float64')
            count = int(p.numel() if hasattr(p, 'numel') else p.size)
            a, b = float(p.min()), float(p.max())
            lo = a if lo is None else min(lo, a)
            hi = b if hi is None else max(hi, b)
            total += float(p.sum())
            squares += float((p * p).sum())
            good += count
        if good:
            mean = total / good
            d['facts'] += [['Min', num(lo)], ['Max', num(hi)], ['Mean', num(mean)], ['Spread', num(max(0.0, squares / good - mean * mean) ** 0.5)]]
        if nan:
            d['warnings'].append('%d NaN' % nan)
        if inf:
            d['warnings'].append('%d infinite' % inf)
    if sampled:
        d['notes'].append('From a sample of %d of %d values.' % (size, n))

def array(d, v):
    np = loaded('numpy')
    d['facts'] += [['Shape', rows_said(v.shape)], ['Type', str(v.dtype)], ['Memory', human(int(v.nbytes))], ['Device', 'cpu']]
    if v.dtype.kind in 'biuf':
        measure(d, v, int(v.size), np, v.dtype.kind == 'f', v.dtype.kind == 'b')

def tensor(d, v):
    torch = loaded('torch')
    n = int(v.numel())
    d['facts'] += [['Shape', rows_said(v.shape)], ['Type', str(v.dtype).replace('torch.', '')], ['Memory', human(n * int(v.element_size()))], ['Device', str(v.device)]]
    if v.requires_grad:
        g = v.grad if v.is_leaf else None
        d['facts'].append(['Gradients', 'on, none yet' if g is None else 'on, size %s' % num(g.detach().float().norm())])
        if g is not None and not bool(torch.isfinite(g.detach()).all()):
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
    held = sum(int(p.numel()) * int(p.element_size()) for _, p in ps)
    trains = sum(int(p.numel()) for _, p in ps if p.requires_grad)
    where = sorted(set(str(p.device) for _, p in ps))
    d['facts'] += [['Parameters', str(count)], ['Trainable', str(trains)], ['Memory', human(held)], ['Device', ', '.join(where) or 'none'], ['Mode', 'training' if v.training else 'evaluating']]
    if len(where) > 1:
        d['warnings'].append('parts are on different devices: ' + ', '.join(where))
    budget, size, seen = FULL, 0.0, False
    with torch.no_grad():
        for name, p in ps:
            g = p.grad
            if budget < p.numel() or p.device.type == 'meta':
                d['notes'].append('Not every weight was looked at.')
                break
            budget -= int(p.numel())
            bad = int((~torch.isfinite(p.detach())).sum())
            if bad:
                nan = int(torch.isnan(p.detach()).sum())
                d['warnings'].append('%s has %d %s' % (name, bad, 'NaN' if nan == bad else 'NaN or infinite values'))
            if g is not None:
                seen = True
                size += float(g.detach().float().norm()) ** 2
    if seen or ps:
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
        d['notes'].append('Ranges are from a sample of %d of %d rows.' % (len(part), len(v)))
    d['columns'] = []
    for i in range(min(v.shape[1], COLUMNS)):
        s = part.iloc[:, i]
        c = {'name': str(v.columns[i])[:80], 'type': str(s.dtype)}
        try:
            missing = int(v.iloc[:, i].isna().sum())
            c['missing'] = missing
            c['missingPercent'] = round(100.0 * missing / len(v), 1) if len(v) else 0
            if pd.api.types.is_numeric_dtype(s.dtype) and not pd.api.types.is_bool_dtype(s.dtype) and missing < len(v):
                q = s.quantile([0, 0.25, 0.5, 0.75, 1])
                c.update(zip(('min', 'low', 'median', 'high', 'max'), (num(x) for x in q)))
            elif pd.api.types.is_datetime64_any_dtype(s.dtype) and missing < len(v):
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
            c['missing'] = int(v[s.name].null_count())
            c['missingPercent'] = round(100.0 * c['missing'] / v.height, 1) if v.height else 0
            if s.dtype.is_numeric() and c['missing'] < v.height:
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
    except BaseException as e:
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
