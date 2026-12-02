"""Names each code cell reads and writes, as Tundra's analyzer sees them. Paths in, JSON out."""
import importlib.util
import json
import os
import sys
import warnings

warnings.simplefilter("ignore")
here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("analyzer", os.path.join(here, "..", "..", "resources", "python", "analyzer.py"))
analyzer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analyzer)

out = {}
for path in sys.argv[1:]:
    try:
        nb = json.load(open(path, encoding="utf-8"))
        meta = nb.get("metadata") if isinstance(nb.get("metadata"), dict) else {}
        spec = meta.get("kernelspec") if isinstance(meta.get("kernelspec"), dict) else {}
        info = meta.get("language_info") if isinstance(meta.get("language_info"), dict) else {}
        lang = spec.get("language") or info.get("name") or "python"
        if not isinstance(nb.get("cells"), list):
            continue
    except Exception:
        continue
    if str(lang).lower() != "python":
        continue
    cells = []
    for i, c in enumerate(nb.get("cells") or []):
        if c.get("cell_type") != "code":
            continue
        src = c.get("source")
        src = "".join(src) if isinstance(src, list) else str(src or "")
        if not src.strip():
            continue
        try:
            names = analyzer.names_of(src)
        except Exception:
            names = None
        cells.append({"id": f"c{i}", "names": names})
    out[path] = cells
json.dump(out, sys.stdout)
