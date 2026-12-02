#!/usr/bin/env python3
"""
Tundra code analyzer: parses cell source and reports facts. Standard library
only, and it never executes the code it reads.

NDJSON on stdin:  {"id": 1, "source": "..."}
NDJSON on stdout: {"id": 1, "facts": {...} or null, "names": {...} or null}

With --export: one JSON notebook on stdin, one JSON script on stdout.
"""
import ast
import builtins
import hashlib
import io
import json
import re
import sys
import tokenize
import warnings

MAX_SOURCE = 1_000_000
IGNORED = {
    tokenize.COMMENT,
    tokenize.NL,
    tokenize.NEWLINE,
    tokenize.INDENT,
    tokenize.DEDENT,
    tokenize.ENDMARKER,
}


def digest(text):
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()[:32]


def output_suppressed(source):
    """IPython hides a cell's result when its last real token is a semicolon."""
    last = None
    for tok in tokenize.generate_tokens(io.StringIO(source).readline):
        if tok.type not in IGNORED:
            last = tok.string
    return last == ";"


def first_line(node):
    lines = [d.lineno for d in getattr(node, "decorator_list", [])]
    return min([node.lineno, *lines])


def analyze(source):
    if len(source) > MAX_SOURCE:
        return None
    flags = ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
    original = source
    try:
        tree = compile(source, "<cell>", "exec", flags)
        magics = {}
    except SyntaxError:
        # Magics and shell lines: Python for the rest, and each magic's own text still counts
        clean, notes = demagic(source)
        if clean is None:
            raise
        tree = compile(clean, "<cell>", "exec", flags)
        # A comment after a magic is harmless, like any other comment
        magics = {line: re.sub(r"\s+#[^'\"]*$", "", text.strip()) for line, text in notes}
        source = clean
    quiet = output_suppressed(source)
    lines = re.split("\r\n|\r|\n", original)
    statements = []
    body = tree.body
    for i, node in enumerate(body):
        start, end = first_line(node), node.end_lineno
        shares = (i > 0 and body[i - 1].end_lineno == start) or (
            i + 1 < len(body) and first_line(body[i + 1]) == end
        )
        text = ast.get_source_segment(source, node) if shares else "\n".join(lines[start - 1 : end])
        content = ast.dump(node) + "".join("\n" + magics[n] for n in range(start, end + 1) if n in magics)
        if quiet and i == len(body) - 1:
            content += ";"
        statements.append(
            {
                "hash": digest(content),
                "line": start,
                "endLine": end,
                "source": text or "",
                "wholeLines": not shares,
            }
        )
    # A cell magic's first line belongs to no statement: it is one of its own, so a change to it is marked
    for n in sorted(magics):
        if not any(st["line"] <= n <= st["endLine"] for st in statements):
            statements.append({"hash": digest(magics[n]), "line": n, "endLine": n, "source": lines[n - 1], "wholeLines": True})
    statements.sort(key=lambda st: st["line"])
    return {
        "semanticHash": digest("\n".join(s["hash"] for s in statements)),
        "statements": statements,
    }


# ------------------------------------------------------------------- Magics

DROP_CELL_MAGICS = {"time", "timeit", "capture", "prun"}
MAGIC = re.compile(r"^\s*(?:[%!?][^=]|[\w.*%]+\?{1,2}\s*$)")
ASSIGNED = re.compile(r"^(\s*[\w.,\s]+=\s*)[!%]\S")
PARSE_FLAGS = ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT


def parses(source):
    try:
        return compile(source, "<cell>", "exec", PARSE_FLAGS)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return None


class OpenText:
    """Whether the next line continues a string or a bracket. Reads each character once."""

    def __init__(self):
        self.depth = 0
        self.quote = None
        self.joined = False

    def open(self):
        return self.depth > 0 or self.quote is not None or self.joined

    def feed(self, line):
        i, n = 0, len(line)
        self.joined = False
        while i < n:
            c = line[i]
            if self.quote:
                if c == "\\":
                    i += 2
                    continue
                if line.startswith(self.quote, i):
                    i += len(self.quote)
                    self.quote = None
                    continue
                i += 1
                continue
            if c == "#":
                break
            if c in "\"'":
                self.quote = c * 3 if line.startswith(c * 3, i) else c
                i += len(self.quote)
                continue
            if c in "([{":
                self.depth += 1
            elif c in ")]}":
                self.depth = max(0, self.depth - 1)
            elif c == "\\" and i == n - 1:
                self.joined = True
            i += 1
        if self.quote and len(self.quote) == 1 and not line.endswith("\\"):
            # A plain string cannot cross a line
            self.quote = None


TIMEIT_FLAGS = r"(?:\s+-[a-zA-Z]+(?:\s*\d+)?)*"


def timed_reads(rest):
    """The expression whose reads a %time or %timeit line keeps, as Python, or None."""
    rest = rest.strip().rstrip(";").strip()
    for text in (rest, re.sub(r"\s+#[^'\"]*$", "", rest).rstrip(";").strip()):
        if parses("(" + text + ")") is not None:
            return "(" + text + ")"
        tree = parses(text)
        if tree is not None and len(tree.body) == 1 and isinstance(tree.body[0], (ast.Assign, ast.AugAssign, ast.AnnAssign, ast.Expr)) and tree.body[0].value is not None:
            value = ast.get_source_segment(text, tree.body[0].value)
            if value and parses("(" + value + ")") is not None:
                return "(" + value + ")"
    return None


def demagic(source, keep_reads=False):
    """
    Python with notebook magics replaced line for line, or None when the cell is
    not Python. Also returns [(line number, original text)] for replaced lines.
    keep_reads: what %time and %timeit lines read stays (for names); a script export keeps them out.
    """
    if parses(source) is not None:
        return source, []
    lines = re.split("\r\n|\r|\n", source)
    notes = []
    first = next((i for i, l in enumerate(lines) if l.strip()), None)
    if first is not None and lines[first].startswith("%%"):
        name = lines[first][2:].split(None, 1)[0] if lines[first][2:].strip() else ""
        if name not in DROP_CELL_MAGICS:
            return None, []
        notes.append((first + 1, lines[first]))
        header = lines[first]
        lines[first] = ""
        if keep_reads and name == "timeit":
            # %%timeit's own line may hold setup code; what it reads counts
            setup = re.sub(r"^\s*%%timeit" + TIMEIT_FLAGS, "", header).strip()
            if setup and parses(setup) is not None:
                lines[first] = setup
    # One pass: inside a string or an open bracket a line is text, not a magic
    state = OpenText()
    for i, line in enumerate(lines):
        if state.open():
            state.feed(line)
            continue
        assigned = ASSIGNED.match(line)
        if not assigned and not MAGIC.match(line):
            state.feed(line)
            continue
        indent = re.match(r"\s*", line).group()
        if assigned:
            replaced = assigned.group(1) + "None"
            # x = %time expr gives expr's value: its reads still count
            timed = re.match(r"\s*%(?:time|timeit" + TIMEIT_FLAGS + r")\s+(.+)$", line[len(assigned.group(1)) :])
            kept = timed_reads(timed.group(1)) if keep_reads and timed else None
            if kept and parses(assigned.group(1) + kept) is not None:
                replaced = assigned.group(1) + kept
        else:
            timed = re.match(r"\s*%time\s+(.+)$", line)
            replaced = indent + (timed.group(1) if timed else "pass")
            # %timeit runs its statement in a namespace of its own: only its reads count
            timeit = re.match(r"\s*%timeit" + TIMEIT_FLAGS + r"\s+(.+)$", line)
            kept = timed_reads(timeit.group(1)) if keep_reads and timeit else None
            if kept:
                replaced = indent + kept
        notes.append((i + 1, line))
        lines[i] = replaced
        state.feed(replaced)
    clean = "\n".join(lines)
    return (clean, notes) if parses(clean) is not None else (None, [])


# -------------------------------------------------------------------- Names

KERNEL_NAMES = {"In", "Out", "get_ipython", "display", "exit", "quit", "__name__", "__file__", "__doc__", "__package__", "__loader__", "__spec__", "__builtins__", "__builtin__"}
BUILTINS = set(dir(builtins)) | KERNEL_NAMES
# IPython's history: _, __, ___, _i, _ii, _iii, _5, _i5, _oh, _ih, _dh, and the last shell exit code
HISTORY = re.compile(r"_{1,3}|_i{1,3}|_i?\d+|_oh|_ih|_dh|_exit_code")


def kernels_own(name):
    return name in BUILTINS or HISTORY.fullmatch(name) is not None
MUTATORS = {
    "append", "extend", "insert", "add", "update", "pop", "popitem", "remove", "discard",
    "clear", "sort", "reverse", "setdefault", "fit", "fit_transform", "partial_fit",
}
OPAQUE_CALLS = {"exec", "eval", "globals", "__import__"}
# Calls that give a figure or axes; the names they bind are parts of one drawing
FIGURE_CALLS = {"subplots", "figure", "subplot", "gca", "gcf", "subplot_mosaic"}
# Modules that make figures: they are not part of a drawing themselves
DRAWING_MODULES = {"plt", "pyplot", "matplotlib", "mpl", "sns", "seaborn"}
# Methods of a figure or axes that give another part of the same drawing
PART_CALLS = {"add_subplot", "add_axes", "subfigures", "twinx", "twiny", "inset_axes"}
# Method calls that leave a drawing as it is
NOT_DRAWING = {"savefig", "show", "draw", "copy", "canvas"}
COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)


def import_names(node):
    for a in node.names:
        yield a.asname or (a.name if isinstance(node, ast.ImportFrom) else a.name.split(".")[0])


def bindings(nodes):
    """Names a function or class body binds for itself."""
    bound, outer, enclosing = set(), set(), set()

    def walk(node):
        if isinstance(node, ast.Global):
            outer.update(node.names)
        elif isinstance(node, ast.Nonlocal):
            # Whoever encloses this function owns it; it is neither ours nor the notebook's
            enclosing.update(node.names)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bound.add(node.name)
            return
        elif isinstance(node, ast.Lambda):
            return
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            bound.update(import_names(node))
        elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            bound.add(node.id)
        elif isinstance(node, ast.ExceptHandler) and node.name:
            bound.add(node.name)
        elif isinstance(node, (ast.MatchAs, ast.MatchStar)) and node.name:
            bound.add(node.name)
        elif isinstance(node, ast.MatchMapping) and node.rest:
            bound.add(node.rest)
        if isinstance(node, COMPREHENSIONS):
            # Its targets are its own; only a walrus leaks out
            for child in ast.walk(node):
                if isinstance(child, ast.NamedExpr):
                    bound.add(child.target.id)
            return
        for child in ast.iter_child_nodes(node):
            walk(child)

    for n in nodes:
        walk(n)
    return bound - outer - enclosing, outer


class Names:
    """What a cell takes from other cells, and what it leaves for them."""

    def __init__(self):
        self.reads, self.maybe_reads = set(), set()
        self.writes, self.maybe_writes = set(), set()
        self.mutations, self.opaque = set(), set()
        # Removed for certain by `del`, at the top of the cell
        self.deleted = set()
        # Names bound together to one drawing, and names whose methods are called (drawn on, if they are a drawing)
        self.figures, self.draws = [], set()
        # Rebound from itself in a way that builds on the last value: x += 1, x = x + 1
        self.accumulates = set()
        # The top-level function or class being read, and the globals each reads when called
        self.owner, self.functions = None, {}
        # Read when a function is called, which may be in another cell
        self.deferred = set()
        self.depth = 0

    def read(self, name, maybe, bound):
        if name in bound:
            return
        # A function reads the global when it is called, whichever cell made it last
        if self.depth:
            self.deferred.add(name)
            if self.owner:
                self.functions.setdefault(self.owner, set()).add(name)
        if name in self.writes:
            return
        (self.maybe_reads if maybe else self.reads).add(name)

    def write(self, name, maybe, bound):
        if name in bound:
            return
        if name not in self.writes:
            (self.maybe_writes if maybe else self.writes).add(name)
        if not maybe:
            self.deleted.discard(name)

    def mutate(self, node, bound):
        while isinstance(node, (ast.Attribute, ast.Subscript, ast.Starred)):
            node = node.value
        if isinstance(node, ast.Name) and node.id not in bound and node.id not in self.writes:
            self.mutations.add(node.id)

    def target(self, node, maybe, bound):
        if isinstance(node, ast.Name):
            self.write(node.id, maybe, bound)
        elif isinstance(node, (ast.Tuple, ast.List)):
            for e in node.elts:
                self.target(e, maybe, bound)
        elif isinstance(node, ast.Starred):
            self.target(node.value, maybe, bound)
        else:
            self.mutate(node, bound)
            self.visit(node, maybe, bound)

    def drawing(self, node, bound):
        """fig, ax = plt.subplots(); ax2 = fig.add_subplot(): parts of one drawing."""
        v = node.value
        if not (isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute)):
            return
        attr, base = v.func.attr, v.func.value
        if attr not in FIGURE_CALLS and attr not in PART_CALLS:
            return
        group = {n.id for t in node.targets for n in ast.walk(t) if isinstance(n, ast.Name)}
        if isinstance(base, ast.Name) and base.id not in DRAWING_MODULES and (attr in PART_CALLS or attr in FIGURE_CALLS):
            # fig.subplots(), fig.add_subplot(): parts of the drawing fig already is
            group.add(base.id)
        group -= bound
        if len(group) > 1 or attr in FIGURE_CALLS:
            self.figures.append(sorted(group))

    @staticmethod
    def binop_names(node):
        """Names an arithmetic expression builds on directly: x + 1, lst + [a], 2 * x."""
        if isinstance(node, ast.BinOp):
            return Names.binop_names(node.left) | Names.binop_names(node.right)
        return {node.id} if isinstance(node, ast.Name) else set()

    def visit_all(self, nodes, maybe, bound):
        for n in nodes:
            self.visit(n, maybe, bound)

    def function(self, node, maybe, bound):
        a = node.args
        self.visit_all([d for d in [*a.defaults, *a.kw_defaults] if d], maybe, bound)
        params = [*a.posonlyargs, *a.args, *a.kwonlyargs, *[x for x in (a.vararg, a.kwarg) if x]]
        self.visit_all([p.annotation for p in params if p.annotation], maybe, bound)
        body = [node.body] if isinstance(node, ast.Lambda) else node.body
        own, outer = bindings(body)
        own |= {p.arg for p in params}
        # The body runs later, or never
        self.depth += 1
        self.visit_all(body, True, (bound | own) - outer)
        self.depth -= 1

    def visit(self, node, maybe, bound):
        if isinstance(node, ast.Name):
            if isinstance(node.ctx, ast.Load):
                self.read(node.id, maybe, bound)
            elif isinstance(node.ctx, ast.Store):
                self.write(node.id, maybe, bound)
            elif node.id not in bound:
                # for x in ...: / del x: removing what this cell made, not reading another cell's
                if node.id in self.maybe_writes:
                    self.maybe_writes.discard(node.id)
                else:
                    self.read(node.id, maybe, bound)
                    self.mutations.add(node.id)
                self.writes.discard(node.id)
                if not maybe and not self.depth:
                    self.deleted.add(node.id)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            self.visit_all(node.decorator_list, maybe, bound)
            if node.returns:
                self.visit(node.returns, maybe, bound)
            self.write(node.name, maybe, bound)
            was, self.owner = self.owner, self.owner or (node.name if not self.depth else None)
            self.function(node, maybe, bound)
            self.owner = was
        elif isinstance(node, ast.Lambda):
            self.function(node, maybe, bound)
        elif isinstance(node, ast.ClassDef):
            self.visit_all([*node.decorator_list, *node.bases, *[k.value for k in node.keywords]], maybe, bound)
            own, outer = bindings(node.body)
            was, self.owner = self.owner, self.owner or (node.name if not self.depth else None)
            for n in node.body:
                # Methods do not see the class's own names
                inner = bound if isinstance(n, FUNCTIONS) else (bound | own) - outer
                self.visit(n, maybe, inner | ({n.name} if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) else set()))
            self.owner = was
            self.write(node.name, maybe, bound)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for name in import_names(node):
                if name == "*":
                    self.opaque.add("import *")
                else:
                    self.write(name, maybe, bound)
        elif isinstance(node, ast.Delete):
            for t in node.targets:
                # del d['k'], del obj.attr: a change to d and obj
                if not isinstance(t, ast.Name):
                    self.mutate(t, bound)
                self.visit(t, maybe, bound)
        elif isinstance(node, ast.Assign):
            self.drawing(node, bound)
            single = node.targets[0].id if len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) else None
            if single and isinstance(node.value, ast.BinOp) and not self.depth and single in self.binop_names(node.value):
                self.accumulates.add(single)
            was = self.owner
            if single and isinstance(node.value, ast.Lambda) and not self.depth:
                self.owner = self.owner or single
            self.visit(node.value, maybe, bound)
            self.owner = was
            for t in node.targets:
                self.target(t, maybe, bound)
        elif isinstance(node, ast.AnnAssign):
            self.visit(node.annotation, maybe, bound)
            if node.value:
                self.visit(node.value, maybe, bound)
                self.target(node.target, maybe, bound)
        elif isinstance(node, ast.AugAssign):
            if isinstance(node.target, ast.Name) and not self.depth and node.target.id not in bound:
                self.accumulates.add(node.target.id)
            self.visit(node.value, maybe, bound)
            if isinstance(node.target, ast.Name):
                self.read(node.target.id, maybe, bound)
            self.target(node.target, maybe, bound)
        elif isinstance(node, ast.NamedExpr):
            self.visit(node.value, maybe, bound)
            self.write(node.target.id, maybe, bound)
        elif isinstance(node, (ast.For, ast.AsyncFor)):
            self.visit(node.iter, maybe, bound)
            self.target(node.target, True, bound)
            # Names set by the loop are its own while it runs
            inner = bound | bindings([node.target])[0]
            self.visit_all(node.body, True, inner)
            self.visit_all(node.orelse, True, bound)
        elif isinstance(node, (ast.If, ast.While)):
            self.visit(node.test, maybe, bound)
            self.visit_all([*node.body, *node.orelse], True, bound)
        elif isinstance(node, (ast.Try, getattr(ast, "TryStar", ast.Try))):
            self.visit_all(node.body, True, bound)
            for h in node.handlers:
                if h.type:
                    self.visit(h.type, True, bound)
                self.visit_all(h.body, True, bound | ({h.name} if h.name else set()))
            self.visit_all([*node.orelse, *node.finalbody], True, bound)
        elif isinstance(node, (ast.With, ast.AsyncWith)):
            for item in node.items:
                self.visit(item.context_expr, maybe, bound)
                if item.optional_vars:
                    self.target(item.optional_vars, maybe, bound)
            self.visit_all(node.body, maybe, bound)
        elif isinstance(node, ast.Match):
            self.visit(node.subject, maybe, bound)
            for case in node.cases:
                own = bindings([case.pattern])[0]
                for n in own:
                    self.write(n, True, bound)
                self.visit(case.pattern, True, bound | own)
                if case.guard:
                    self.visit(case.guard, True, bound | own)
                self.visit_all(case.body, True, bound | own)
        elif isinstance(node, COMPREHENSIONS):
            own = set(bound)
            for i, g in enumerate(node.generators):
                self.visit(g.iter, maybe or i > 0, own)
                own |= bindings([g.target])[0]
                self.visit_all(g.ifs, True, own)
            parts = [node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt]
            self.visit_all(parts, True, own)
        elif isinstance(node, ast.BoolOp):
            self.visit(node.values[0], maybe, bound)
            self.visit_all(node.values[1:], True, bound)
        elif isinstance(node, ast.IfExp):
            self.visit(node.test, maybe, bound)
            self.visit_all([node.body, node.orelse], True, bound)
        elif isinstance(node, ast.Call):
            f = node.func
            if isinstance(f, ast.Name) and f.id in OPAQUE_CALLS and f.id not in bound:
                self.opaque.add(f.id + "()")
            in_place = any(
                k.arg == "inplace" and isinstance(k.value, ast.Constant) and k.value.value is True
                for k in node.keywords
            )
            if isinstance(f, ast.Attribute) and (f.attr in MUTATORS or in_place):
                self.mutate(f.value, bound)
            if not self.depth:
                # axes[0].plot(), ax.spines['top'].set_visible(): drawing on what they belong to
                base = f.value if isinstance(f, ast.Attribute) else None
                while isinstance(base, (ast.Attribute, ast.Subscript)):
                    base = base.value
                if isinstance(base, ast.Name) and base.id not in bound and not f.attr.startswith("get_") and f.attr not in NOT_DRAWING:
                    self.draws.add(base.id)
                # sns.histplot(..., ax=ax), df.plot(ax=ax)
                for k in node.keywords:
                    if k.arg == "ax" and isinstance(k.value, ast.Name) and k.value.id not in bound:
                        self.draws.add(k.value.id)
            self.visit(f, maybe, bound)
            self.visit_all([*node.args, *[k.value for k in node.keywords]], maybe, bound)
        else:
            self.visit_all(ast.iter_child_nodes(node), maybe, bound)

    def result(self):
        maybe_reads = self.maybe_reads - self.reads - self.writes
        maybe_writes = self.maybe_writes - self.writes
        used = self.reads | maybe_reads
        return {
            "reads": sorted(self.reads),
            "maybeReads": sorted(maybe_reads),
            "writes": sorted(self.writes),
            "maybeWrites": sorted(maybe_writes),
            "mutations": sorted(self.mutations - self.writes),
            "deferred": sorted(n for n in self.deferred if not kernels_own(n)),
            "builtins": sorted(n for n in used if kernels_own(n)),
            "deletes": sorted(self.deleted - self.writes - self.maybe_writes),
            "figures": [g for g in self.figures if g],
            "draws": sorted(self.draws),
            "accumulates": sorted(self.accumulates),
            "functions": {k: sorted(n for n in v if not kernels_own(n)) for k, v in self.functions.items()},
            "opaque": sorted(self.opaque),
        }


def names_of(source):
    if len(source) > MAX_SOURCE:
        return None
    clean, notes = demagic(source, keep_reads=True)
    if clean is None:
        return None
    n = Names()
    tree = parses(clean)
    for node in tree.body:
        n.visit(node, False, set())
    for _, text in notes:
        m = re.match(r"\s*%(run|load_ext|store|pylab|load)\b", text)
        if m:
            n.opaque.add("%" + m.group(1))
    cell_magic = notes[0][1].strip() if notes and notes[0][1].lstrip().startswith("%%") else ""
    cell_magic = re.sub(r"\s+#.*$", "", cell_magic)
    timeit = cell_magic.startswith("%%timeit")
    if timeit:
        # Runs in a namespace of its own: nothing it assigns or imports stays
        local = n.writes | n.maybe_writes
        n.writes.clear()
        n.maybe_writes.clear()
        n.deleted.clear()
        n.accumulates.clear()
        n.mutations -= local
        n.draws -= local
    elif cell_magic.startswith("%%capture"):
        args = [a for a in cell_magic.split()[1:] if not a.startswith("-")]
        if args and args[-1].isidentifier():
            n.write(args[-1], False, set())
    imports = set() if timeit else imported(tree)
    return {**n.result(), "modules": sorted(modules_of(tree)), "imports": sorted(imports), "role": role_of(tree, notes)}


# ------------------------------------------------------------ What a cell does

SAVES = {"to_csv", "to_parquet", "to_json", "to_excel", "to_pickle", "to_sql", "to_feather", "to_hdf", "savefig", "save", "savez", "savetxt", "save_pretrained", "save_model", "dump", "write_text", "write_bytes", "imwrite", "write_csv", "write_parquet", "write_html", "write_image"}
LOADS = {"load", "loadtxt", "genfromtxt", "imread", "from_csv", "from_parquet", "urlopen", "urlretrieve", "read_text", "read_bytes"}
MODELS = {"fit", "fit_predict", "fit_resample", "train", "backward", "predict", "predict_proba", "cross_val_score", "cross_validate", "evaluate", "score", "from_pretrained"}
PLOTS = {"plot", "hist", "boxplot", "scatter", "imshow", "heatmap", "show", "display"}
PLOTTERS = {"plt", "sns", "px", "go", "alt"}
WEB = {"requests", "httpx"}
SETTINGS = {"set_option", "use", "filterwarnings", "simplefilter", "set_theme", "set_style", "seed", "basicConfig", "update", "set_seed", "manual_seed"}
DEFS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)


def imported(tree):
    """Names that are only ever an import here."""
    names, other = set(), set()
    queue = list(tree.body)
    while queue:
        node = queue.pop()
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            names.update(import_names(node))
        elif isinstance(node, DEFS):
            other.add(node.name)
        elif isinstance(node, ast.Name):
            if isinstance(node.ctx, ast.Store):
                other.add(node.id)
        elif isinstance(node, COMPREHENSIONS):
            # Its targets are its own; only a walrus leaks out
            other.update(n.target.id for n in ast.walk(node) if isinstance(n, ast.NamedExpr))
        elif not isinstance(node, ast.Lambda):
            if isinstance(node, (ast.MatchAs, ast.MatchStar)) and node.name:
                other.add(node.name)
            elif isinstance(node, ast.MatchMapping) and node.rest:
                other.add(node.rest)
            queue.extend(ast.iter_child_nodes(node))
    return names - other - {"*"}


def calls_in(nodes):
    """Calls that happen when the cell runs, not inside what it only defines."""
    queue = list(nodes)
    while queue:
        node = queue.pop()
        if isinstance(node, (*DEFS, ast.Lambda)):
            continue
        if isinstance(node, ast.Call):
            yield node
        queue.extend(ast.iter_child_nodes(node))


def opens_to_write(call):
    mode = next((k.value for k in call.keywords if k.arg == "mode"), call.args[1] if len(call.args) > 1 else None)
    return isinstance(mode, ast.Constant) and isinstance(mode.value, str) and any(c in mode.value for c in "wax")


def only(node, kinds):
    """The statement, or everything a loop or branch holds, is of these kinds."""
    if isinstance(node, kinds):
        return True
    return isinstance(node, (ast.For, ast.AsyncFor, ast.If, ast.With, ast.AsyncWith)) and all(only(n, kinds) for n in [*node.body, *getattr(node, "orelse", [])])


def role_of(tree, notes):
    """One word for what a cell is mainly there to do. A guess from its calls, for drawing only."""
    body = [n for n in tree.body if not isinstance(n, (ast.Import, ast.ImportFrom, ast.Pass)) and not (isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant) and isinstance(n.value.value, str))]
    brought = bool(notes) or any(isinstance(n, (ast.Import, ast.ImportFrom)) for n in tree.body)
    if not body:
        return "setup" if brought else "work"
    calls = [(c, c.func.attr if isinstance(c.func, ast.Attribute) else c.func.id if isinstance(c.func, ast.Name) else "") for c in calls_in(body)]
    if brought and all(isinstance(n, ast.Expr) and isinstance(n.value, ast.Call) and isinstance(n.value.func, ast.Attribute) and n.value.func.attr in SETTINGS for n in body):
        return "setup"
    if any(isinstance(n, DEFS) for n in body) and all(isinstance(n, DEFS) or (isinstance(n, (ast.Assign, ast.AnnAssign)) and isinstance(n.value, (ast.Constant, type(None)))) for n in body):
        return "define"
    plots = [c for c, name in calls if name != "savefig" and (name in PLOTS or root_name(c.func) in PLOTTERS)]
    if any(name in MODELS for _, name in calls):
        return "model"
    if any((name in SAVES and not (name == "savefig" and plots)) or (name == "open" and opens_to_write(c)) for c, name in calls):
        return "save"
    if any(name in LOADS or name.startswith(("read_", "load_", "fetch_")) or name == "open" or (root_name(c.func) in WEB and name in ("get", "post")) for c, name in calls):
        return "load"
    if plots:
        return "show"
    if all(only(n, ast.Assert) for n in body):
        return "check"
    if all(only(n, ast.Expr) for n in body):
        return "show"
    return "work"


# ------------------------------------------------------------------- Export

# After one of these, where an import stands can matter, so later ones stay put
ORDER_MATTERS = re.compile(r"sys\.(path|modules)|os\.(environ|chdir|putenv)|importlib|matplotlib\.use|set_start_method|warnings\.|logging\.")
LOCAL_IMAGE = re.compile(r"!\[[^\]]*\]\((?:data|attachment):")


class Edit:
    """Text changes by position, applied from the end so earlier ones stay valid."""

    def __init__(self, source):
        self.lines = source.split("\n")
        self.starts = [0]
        for line in self.lines:
            self.starts.append(self.starts[-1] + len(line) + 1)
        self.source = source
        self.changes = []

    def at(self, line, col_bytes):
        text = self.lines[line - 1]
        return self.starts[line - 1] + len(text.encode("utf-8", "surrogatepass")[:col_bytes].decode("utf-8", "surrogatepass"))

    def span(self, node):
        return self.at(node.lineno, node.col_offset), self.at(node.end_lineno, node.end_col_offset)

    def replace(self, start, end, text):
        self.changes.append((start, end, text))

    def drop_lines(self, first, last):
        self.replace(self.starts[first - 1], min(self.starts[last], len(self.source)), "")

    def result(self):
        out = self.source
        for start, end, text in sorted(self.changes, reverse=True):
            out = out[:start] + text + out[end:]
        return out


def comment(text):
    # Every character Python ends a line at, or the rest of it would be code
    return "\n".join(("# " + l).rstrip() for l in re.split("\r\n|\r|\n|\f|\v|\x1c|\x1d|\x1e|\x85|\u2028|\u2029", text))


def prose(source):
    import textwrap

    out = []
    for line in source.strip().split("\n"):
        if LOCAL_IMAGE.search(line):
            continue
        line = re.sub(r"^#{1,6}\s+", "", line.rstrip())
        out.extend(textwrap.wrap(line, 86, break_long_words=False, break_on_hyphens=False) or [""])
    while out and not out[-1]:
        out.pop()
    return comment("\n".join(out)) if out else ""


def in_docstring(text):
    """Names and headings come from files, so they must not be able to end the string they are in."""
    text = "".join(c if c.isprintable() else " " for c in text)
    return text.replace("\\", "\\\\").replace('"', "'")


def root_name(node):
    while isinstance(node, (ast.Attribute, ast.Subscript, ast.Call)):
        node = node.func if isinstance(node, ast.Call) else node.value
    return node.id if isinstance(node, ast.Name) else None


def import_key(node):
    level = "." * (getattr(node, "level", 0) or 0)
    if isinstance(node, ast.ImportFrom):
        names = ", ".join(a.name + (f" as {a.asname}" if a.asname else "") for a in node.names)
        return f"from {level}{node.module or ''} import {names}"
    return "import " + ", ".join(a.name + (f" as {a.asname}" if a.asname else "") for a in node.names)


def modules_of(tree):
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.update(a.name.split(".")[0] for a in node.names)
        elif isinstance(node, ast.ImportFrom) and not node.level and node.module:
            found.add(node.module.split(".")[0])
    return found


def pinned(modules, folder):
    """Direct dependencies at the versions installed here, and what could not be pinned."""
    import importlib.metadata as md
    import os

    stdlib = set(sys.stdlib_module_names) | {"__future__"}
    wanted = sorted(m for m in modules if m not in stdlib)
    if not wanted:
        return [], []
    known = md.packages_distributions()
    pins, notes = set(), []
    for m in wanted:
        if folder and (os.path.exists(os.path.join(folder, m + ".py")) or os.path.isdir(os.path.join(folder, m))):
            notes.append(f"Needs the local module {m}, which stays beside the notebook.")
            continue
        dists = known.get(m)
        if not dists:
            notes.append(f"{m} is not installed here, so no version is pinned.")
            continue
        for d in sorted(set(dists))[:1]:
            version = md.version(d)
            if "+" in version:
                notes.append(f"{d} {version} is a special build; the script asks for {version.split('+')[0]}.")
            pins.add(f"{d}=={version.split('+')[0]}")
    return sorted(pins, key=str.lower), notes


def export_script(req):
    cells = req["cells"]
    notes = []
    parsed = []
    for c in cells:
        tree = clean = None
        magics = []
        if c["type"] == "code" and c["source"].strip():
            clean, magics = demagic(c["source"].replace("\r\n", "\n").replace("\r", "\n"))
            tree = parses(clean) if clean is not None else None
        parsed.append((c, clean, tree, magics))
    trees = [t for _, _, t, _ in parsed if t]

    # Which names more than one statement binds: an import of one of these must not move
    binders = {}
    for t in trees:
        for node in t.body:
            n = Names()
            n.visit(node, False, set())
            r = n.result()
            for name in r["writes"] + r["maybeWrites"] + r["mutations"]:
                key = import_key(node) if isinstance(node, (ast.Import, ast.ImportFrom)) else id(node)
                binders.setdefault(name, set()).add(key)
    pyplot = set()
    used_names = set()
    for t in trees:
        for node in ast.walk(t):
            if isinstance(node, ast.Import):
                pyplot.update(a.asname for a in node.names if a.name == "matplotlib.pyplot" and a.asname)
            elif isinstance(node, ast.ImportFrom) and node.module == "matplotlib":
                pyplot.update(a.asname or a.name for a in node.names if a.name == "pyplot")
            elif isinstance(node, ast.Name):
                used_names.add(node.id)

    hoisted, future, blocks = {}, {}, []
    frozen = False
    shows = False
    pending = ""
    for c, clean, tree, magics in parsed:
        where = f"Cell {c['number']}" if c.get("number") else "A cell"
        if c["type"] == "markdown":
            text = prose(c["source"])
            if text:
                if pending:
                    blocks.append((pending, False, False))
                pending = text
            continue
        if c["type"] != "code" or not c["source"].strip():
            continue
        head = [comment(c["note"])] if c.get("note") else []
        if tree is None:
            notes.append(f"{where} is not Python and is kept as a comment.")
            body, starts, ends = "# Not exported, because it is not Python:\n" + comment(c["source"].rstrip()), False, False
        else:
            e = Edit(clean)
            magic_lines = {line: text for line, text in magics}
            for line, text in magics:
                stripped = text.strip()
                if re.match(r"%%(time|timeit|capture|prun)\b", stripped) or re.match(r"%(matplotlib|config|autoreload|time)\b", stripped):
                    if e.lines[line - 1].strip() in ("pass", ""):
                        # An indented one may be all its block has
                        if not text[:1].isspace():
                            e.drop_lines(line, line)
                    continue
                notes.append(f"{where}: {stripped[:60]} has no equivalent in a script.")
                start = e.starts[line - 1] + len(e.lines[line - 1])
                if e.lines[line - 1] == "pass":
                    e.replace(e.starts[line - 1], start, f"# not exported: {stripped}")
                    continue
                stripped = " ".join(stripped.splitlines())
                e.replace(start, start, f"  # not exported: {stripped}")
            body_nodes = tree.body
            for i, node in enumerate(body_nodes):
                is_import = isinstance(node, (ast.Import, ast.ImportFrom))
                alone = not (
                    (i > 0 and body_nodes[i - 1].end_lineno == node.lineno)
                    or (i + 1 < len(body_nodes) and body_nodes[i + 1].lineno == node.end_lineno)
                )
                if is_import and alone:
                    key = import_key(node)
                    names = list(import_names(node))
                    if isinstance(node, ast.ImportFrom) and node.module == "__future__":
                        future[key] = None
                        e.drop_lines(node.lineno, node.end_lineno)
                        continue
                    single = all(len(binders.get(n, ())) <= 1 for n in names)
                    if not frozen and "*" not in names and single:
                        tail = clean.split("\n")[node.end_lineno - 1][len(clean.split("\n")[node.end_lineno - 1].encode()[: node.end_col_offset].decode()):].strip()
                        hoisted.setdefault(key, tail)
                        e.drop_lines(node.lineno, node.end_lineno)
                        continue
                if not is_import and ORDER_MATTERS.search(ast.get_source_segment(clean, node) or ""):
                    frozen = True
            if any(re.match(r"\s*(!|%pip|%conda|%cd|%env|%run)", t) for t in magic_lines.values()):
                frozen = True
            in_cell = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}
            plots = pyplot & in_cell
            last = body_nodes[-1] if body_nodes else None
            quiet = output_suppressed(clean)
            if isinstance(last, ast.Expr) and not quiet and last.lineno not in magic_lines:
                v = last.value
                calls_print = isinstance(v, ast.Call) and isinstance(v.func, ast.Name) and v.func.id in ("print", "display")
                draws = isinstance(v, ast.Call) and (root_name(v) in pyplot or (pyplot and isinstance(v.func, ast.Attribute) and v.func.attr in ("plot", "hist", "boxplot")))
                if draws and not plots:
                    plots = {sorted(pyplot)[0]}
                if not calls_print and not draws and not isinstance(v, (ast.Await, ast.Yield, ast.YieldFrom)):
                    start, end = e.span(v)
                    shown = e.source[start:end]
                    # A bare tuple would become several arguments
                    e.replace(start, end, f"_show(({shown}))" if isinstance(v, (ast.Tuple, ast.GeneratorExp)) else f"_show({shown})")
                    shows = True
            body = re.sub(r"\n{3,}", "\n\n", e.result()).strip("\n")
            if plots and not re.search(r"\b(%s)\.show\(" % "|".join(map(re.escape, sorted(plots))), clean) and body.strip():
                body += f"\n{sorted(plots)[0]}.show()"
            if not body.strip():
                # Only imports: its heading still introduces what follows, and its mark goes with it
                pending = "\n".join(p for p in [pending, *head] if p)
                continue
            rest = parses(body)
            defs = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
            starts = bool(rest and rest.body and isinstance(rest.body[0], defs))
            ends = bool(rest and rest.body and isinstance(rest.body[-1], defs))
        parts = [p for p in [pending, *head, body] if p]
        pending = ""
        blocks.append(("\n".join(parts), starts, ends))
    if pending:
        blocks.append((pending, False, False))

    for t in trees:
        if any(isinstance(n, (ast.Await, ast.AsyncFor, ast.AsyncWith)) for node in t.body if not isinstance(node, (ast.AsyncFunctionDef, ast.FunctionDef, ast.ClassDef)) for n in ast.walk(node)):
            notes.append("Uses top-level await, which plain Python does not allow.")
            break
    if "get_ipython" in used_names:
        notes.append("Calls get_ipython(), which only exists in a notebook.")

    modules = set().union(*[modules_of(t) for t in trees]) if trees else set()
    pins, pin_notes = pinned(modules, req.get("folder"))
    notes.extend(pin_notes)
    local = [n for n in req.get("notes", [])]
    notes = local + notes

    stdlib = set(sys.stdlib_module_names)
    def group(key):
        module = re.match(r"(?:from|import)\s+([\w.]+)", key).group(1).split(".")[0]
        return 0 if module in stdlib else 1
    imports = []
    for g in (0, 1):
        lines = sorted((k + (f"  {t}" if t.startswith("#") else "") for k, t in hoisted.items() if group(k) == g), key=str.lower)
        if lines:
            imports.append("\n".join(lines))

    py = f"=={sys.version_info[0]}.{sys.version_info[1]}.*"
    meta = [f'# requires-python = "{py}"']
    if pins:
        meta += ["# dependencies = [", *[f'#   "{p}",' for p in pins], "# ]"]
    else:
        meta += ["# dependencies = []"]
    header = "\n".join(["# /// script", *meta, "# ///"])
    title = in_docstring(req.get("title") or req["name"])
    doc = f'"""{title}\n\nExported from {in_docstring(req["name"])} by Tundra.\n'
    if notes:
        import textwrap
        doc += "\nBefore relying on this script:\n"
        for n in notes:
            doc += "\n".join(textwrap.wrap(in_docstring(n), 84, initial_indent="- ", subsequent_indent="  ")) + "\n"
    doc += '"""'
    helpers = []
    if shows:
        helpers.append("def _show(value):\n    \"\"\"What a notebook does with the last value of a cell.\"\"\"\n    if value is not None:\n        print(value)")
    if "display" in used_names and "display" not in binders:
        helpers.append("def display(*values):\n    for value in values:\n        print(value)")

    out = header + "\n" + doc
    if future:
        out += "\n\n" + "\n".join(future)
    if imports:
        out += "\n\n" + "\n\n".join(imports)
    for h in helpers:
        out += "\n\n\n" + h
    after_def = bool(helpers)
    for text, starts, ends in blocks:
        out += ("\n\n\n" if starts or after_def else "\n\n") + text
        after_def = ends
    out += "\n"

    try:
        compile(out, req["name"], "exec")
    except ValueError:
        notes.append("Holds characters that cannot be saved as text.")
    except SyntaxError as err:
        if not any("await" in n for n in notes):
            notes.append(f"Python cannot read line {err.lineno} of the script: {err.msg}.")
    return {"script": out, "notes": notes, "pins": pins}


# ------------------------------------------------------------------- Rename

class Rename:
    """Every place one notebook name is written or read, by scope rather than by text."""

    def __init__(self, source, skip_lines, old):
        self.lines = source.split("\n")
        self.skip = skip_lines
        self.old = old
        self.edits = []
        self.problems = []
        self.cached = None

    def add(self, line, col_bytes, length, text=None):
        if line in self.skip:
            self.problems.append(f"line {line} is a notebook magic")
            return
        col = len(self.lines[line - 1].encode("utf-8")[:col_bytes].decode("utf-8"))
        if self.lines[line - 1][col : col + length] != self.old:
            self.problems.append(f"line {line} could not be located exactly")
            return
        self.edits.append((line, col, length, text))

    def near(self, node, after):
        """The name inside a statement that does not give its position. Tokens, so comments and text never count."""
        previous = None
        for tok in self.tokens():
            line, col = tok.start
            inside = (line, col) >= (node.lineno, len(self.lines[node.lineno - 1].encode()[: node.col_offset].decode()))
            if line > (node.end_lineno or node.lineno):
                break
            if inside and tok.type == tokenize.NAME:
                if tok.string == self.old and (after is None or previous == after):
                    return self.add(line, len(self.lines[line - 1][:col].encode()), len(self.old))
                previous = tok.string
        self.problems.append(f"line {node.lineno} could not be located exactly")

    def tokens(self):
        if self.cached is None:
            try:
                self.cached = list(tokenize.generate_tokens(io.StringIO("\n".join(self.lines)).readline))
            except (tokenize.TokenError, SyntaxError):
                self.cached = []
        return self.cached

    def walk(self, node, shadowed=False, in_class=False):
        old = self.old
        if any(getattr(p, "name", None) == old for p in getattr(node, "type_params", None) or []):
            # Its own meaning through the signature and the body; only its name and decorators are outside
            for d in getattr(node, "decorator_list", []):
                self.walk(d, shadowed)
            if getattr(node, "name", None) == old:
                self.problems.append(f"line {node.lineno} uses it as a type parameter too")
            return
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            if not isinstance(node, ast.Lambda):
                for d in node.decorator_list:
                    self.walk(d, shadowed)
                if node.returns:
                    self.walk(node.returns, shadowed)
                if node.name == old and not shadowed and not in_class:
                    self.near(node, "def")
            a = node.args
            params = [*a.posonlyargs, *a.args, *a.kwonlyargs, *[x for x in (a.vararg, a.kwarg) if x]]
            for d in [*a.defaults, *[k for k in a.kw_defaults if k], *[p.annotation for p in params if p.annotation]]:
                self.walk(d, shadowed)
            body = [node.body] if isinstance(node, ast.Lambda) else node.body
            own, outer = bindings(body)
            inner = shadowed
            if old in outer:
                inner = False
            elif old in own or any(p.arg == old for p in params):
                inner = True
            for n in body:
                self.walk(n, inner)
            return
        if isinstance(node, ast.ClassDef):
            for n in [*node.decorator_list, *node.bases, *[k.value for k in node.keywords]]:
                self.walk(n, shadowed)
            if node.name == old and not shadowed and not in_class:
                self.near(node, "class")
            own, _ = bindings(node.body)
            if old in own and not shadowed:
                self.problems.append(f"class {node.name} has its own {old}, left alone")
            for n in node.body:
                method = isinstance(n, FUNCTIONS)
                self.walk(n, shadowed or (old in own and not method), in_class=True)
            return
        if isinstance(node, COMPREHENSIONS):
            inner = shadowed
            for i, g in enumerate(node.generators):
                self.walk(g.iter, shadowed if i == 0 else inner)
                if old in bindings([g.target])[0]:
                    inner = True
                self.walk(g.target, inner)
                for c in g.ifs:
                    self.walk(c, inner)
            for part in [node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt]:
                self.walk(part, inner)
            return
        if shadowed and not isinstance(node, ast.Global):
            for child in ast.iter_child_nodes(node):
                self.walk(child, True)
            return
        if isinstance(node, ast.Name) and node.id == old:
            self.add(node.lineno, node.col_offset, len(old.encode()))
        elif isinstance(node, (ast.Global, ast.Nonlocal)) and old in node.names:
            if isinstance(node, ast.Global):
                self.near(node, None)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for al in node.names:
                if al.asname == old:
                    line = self.lines[al.end_lineno - 1]
                    self.add(al.end_lineno, al.end_col_offset - len(old.encode()), len(old))
                elif al.asname is None and al.name == old:
                    self.add(al.lineno, al.col_offset, len(old), "import")
                elif al.asname is None and al.name.split(".")[0] == old and isinstance(node, ast.Import):
                    self.problems.append(f"line {al.lineno} imports {al.name}, which cannot be renamed without changing how it is used")
        elif isinstance(node, ast.ExceptHandler) and node.name == old:
            self.near(node, "as")
        elif (isinstance(node, (ast.MatchAs, ast.MatchStar)) and node.name == old) or (isinstance(node, ast.MatchMapping) and node.rest == old):
            self.problems.append(f"line {node.lineno} binds it in a match pattern")
        elif isinstance(node, ast.JoinedStr) and sys.version_info < (3, 12):
            if any(isinstance(n, ast.Name) and n.id == old for n in ast.walk(node)):
                self.problems.append(f"line {node.lineno} uses it inside an f-string")
                return
        for child in ast.iter_child_nodes(node):
            self.walk(child, False)

    def result(self, new):
        lines = list(self.lines)
        for line, col, length, kind in sorted(set(self.edits), reverse=True):
            text = f"{self.old} as {new}" if kind == "import" else new
            lines[line - 1] = lines[line - 1][:col] + text + lines[line - 1][col + length :]
        return "\n".join(lines)


def rename(req):
    import keyword

    old, new = req["old"], req["new"]
    problems, notes, changed = [], [], []
    for label, name in (("old", old), ("new", new)):
        if not name.isidentifier() or keyword.iskeyword(name) or not name.isascii():
            return {"cells": [], "problems": [f"{name!r} is not a name that can be used here."], "notes": []}
    if old == new:
        return {"cells": [], "problems": ["Both names are the same."], "notes": []}
    if new in BUILTINS:
        problems.append(f"{new} is a built-in name.")
    for c in req["cells"]:
        source = c["source"].replace("\r\n", "\n").replace("\r", "\n")
        uses_new = re.search(r"\b" + re.escape(new) + r"\b", source)
        uses_old = re.search(r"\b" + re.escape(old) + r"\b", source)
        if not uses_old and not uses_new:
            continue
        clean, magics = demagic(source)
        tree = parses(clean) if clean is not None else None
        if tree is None:
            if uses_old:
                problems.append(f"cell {c['number']} is not Python, or does not parse, and mentions {old}.")
            continue
        if uses_new:
            taken = any(
                (isinstance(n, ast.Name) and n.id == new)
                or (isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.name == new)
                or (isinstance(n, ast.arg) and n.arg == new)
                or (isinstance(n, ast.alias) and (n.asname or n.name.split(".")[0]) == new)
                or (isinstance(n, (ast.Global, ast.Nonlocal)) and new in n.names)
                or (isinstance(n, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar)) and n.name == new)
                or (isinstance(n, ast.MatchMapping) and n.rest == new)
                or any(getattr(p, "name", None) == new for p in getattr(n, "type_params", None) or [])
                for n in ast.walk(tree)
            )
            if taken:
                problems.append(f"cell {c['number']} already uses {new}.")
        if not uses_old:
            continue
        r = Rename(clean, {line for line, _ in magics}, old)
        for node in tree.body:
            r.walk(node)
        problems += [f"cell {c['number']}, {p}." for p in r.problems]
        for line, original in magics:
            if re.search(r"\b" + re.escape(old) + r"\b", original):
                problems.append(f"cell {c['number']}, line {line} is a notebook magic that mentions {old}.")
        text = sum(
            len(re.findall(r"\b" + re.escape(old) + r"\b", n.value))
            for n in ast.walk(tree)
            if isinstance(n, ast.Constant) and isinstance(n.value, str)
        )
        if text:
            notes.append(f"cell {c['number']} also has {old} inside text, left alone.")
        if r.edits:
            out = r.result(new)
            # Magic lines go back as they were
            final = out.split("\n")
            for line, original in magics:
                final[line - 1] = original
            if parses(out) is None:
                problems.append(f"cell {c['number']} would not parse afterwards.")
                continue
            changed.append({"id": c["id"], "source": "\n".join(final), "count": len(set(r.edits))})
    return {"cells": changed, "problems": sorted(set(problems)), "notes": notes}


def packages(req):
    """What is installed here, what each package provides, and what it needs."""
    # Loaded by path: with -I, this file's folder is not on the import path
    import importlib.util
    import os

    spec = importlib.util.spec_from_file_location("kernel_code", os.path.join(os.path.dirname(os.path.abspath(__file__)), "kernel_code.py"))
    code = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(code)
    scope = {}
    exec(code.PACKAGES, scope)
    return scope["packages"](req)


def syntax_error(source):
    """Where code stops being Python, or None. Cells in other languages have no such place."""
    if parses(source) is not None:
        return None
    first = next((l for l in source.split("\n") if l.strip()), "")
    if first.startswith("%%") and demagic(source)[0] is None:
        name = first[2:].split()[0] if first[2:].split() else ""
        if name not in DROP_CELL_MAGICS:
            return None
    if demagic(source)[0] is not None:
        return None
    try:
        compile(source, "<cell>", "exec", PARSE_FLAGS)
    except SyntaxError as e:
        return {"line": e.lineno or 1, "message": e.msg or "invalid syntax"}
    except (ValueError, RecursionError, MemoryError) as e:
        return {"line": 1, "message": str(e) or type(e).__name__}
    return None


def main():
    warnings.simplefilter("ignore")
    for raw in sys.stdin:
        try:
            req = json.loads(raw)
        except ValueError:
            continue
        try:
            facts = analyze(req["source"])
        except Exception:
            # Magics, half-typed code, or input the parser refuses
            facts = None
        try:
            names = names_of(req["source"])
        except Exception:
            names = None
        try:
            syntax = syntax_error(req["source"]) if names is None else None
        except Exception:
            syntax = None
        sys.stdout.write(json.dumps({"id": req.get("id"), "facts": facts, "names": names, "syntax": syntax}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    if "--packages" in sys.argv:
        warnings.simplefilter("ignore")
        json.dump(packages(json.load(sys.stdin)), sys.stdout)
    elif "--rename" in sys.argv:
        warnings.simplefilter("ignore")
        json.dump(rename(json.load(sys.stdin)), sys.stdout)
    elif "--export" in sys.argv:
        warnings.simplefilter("ignore")
        json.dump(export_script(json.load(sys.stdin)), sys.stdout)
    else:
        main()
