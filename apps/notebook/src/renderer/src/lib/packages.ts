import type { PackageFacts, PackageMap } from '@shared/types'

export type Use = 'used' | 'needed' | 'idle'

export interface PackageRow extends PackageFacts {
  use: Use
  /** Cells that import it, from the top. */
  cells: string[]
  /** Packages in use that brought it in. */
  because: string[]
}

const norm = (n: string): string => n.replace(/[-_.]+/g, '-').toLowerCase()

/** Import names that differ from the package that provides them. */
export const KNOWN: Record<string, string> = {
  PIL: 'pillow', cv2: 'opencv-python', sklearn: 'scikit-learn', skimage: 'scikit-image', yaml: 'pyyaml', bs4: 'beautifulsoup4',
  dateutil: 'python-dateutil', dotenv: 'python-dotenv', Crypto: 'pycryptodome', serial: 'pyserial', usb: 'pyusb', git: 'gitpython',
  fitz: 'pymupdf', docx: 'python-docx', pptx: 'python-pptx', jwt: 'pyjwt', attr: 'attrs', OpenSSL: 'pyopenssl', zmq: 'pyzmq',
  IPython: 'ipython', mpl_toolkits: 'matplotlib', google: 'google-api-python-client', faiss: 'faiss-cpu', umap: 'umap-learn'
}
/** Widely used packages whose import name is their package name. */
const SAME = new Set(['numpy', 'pandas', 'matplotlib', 'scipy', 'seaborn', 'plotly', 'polars', 'requests', 'torch', 'tensorflow', 'jax', 'statsmodels', 'networkx', 'sympy', 'tqdm', 'xgboost', 'lightgbm', 'transformers', 'datasets', 'altair', 'bokeh', 'pyarrow', 'duckdb', 'httpx', 'aiohttp', 'flask', 'fastapi', 'sqlalchemy', 'pydantic', 'nltk', 'spacy', 'numba', 'dask', 'h5py', 'openpyxl', 'ipywidgets', 'rich'])

/** What to install for a missing import, and whether that is known rather than guessed. */
export function installName(module: string): { name: string; sure: boolean } {
  if (Object.hasOwn(KNOWN, module)) return { name: KNOWN[module], sure: true }
  return { name: module, sure: SAME.has(module) }
}

export function rowsFor(map: PackageMap, modules: Record<string, string[]>, order: string[]): PackageRow[] {
  const importers = new Map<string, string[]>()
  for (const id of order) for (const m of Object.hasOwn(modules, id) ? modules[id] : []) importers.set(m, [...(importers.get(m) ?? []), id])
  const byName = new Map(map.packages.map((p) => [norm(p.name), p]))
  const cellsOf = (p: PackageFacts): string[] => {
    const ids = new Set(p.modules.flatMap((m) => importers.get(m) ?? []))
    return order.filter((id) => ids.has(id))
  }
  const used = map.packages.filter((p) => cellsOf(p).length > 0)
  // Who brought it in: the packages in use, not the one just above
  const because = new Map<string, Set<string>>()
  for (const root of used) {
    const seen = new Set<string>([norm(root.name)])
    const queue = [...root.needs]
    while (queue.length) {
      const n = queue.pop()!
      if (seen.has(n)) continue
      seen.add(n)
      const p = byName.get(n)
      if (!p) continue
      ;(because.get(n) ?? because.set(n, new Set()).get(n)!).add(root.name)
      queue.push(...p.needs)
    }
  }
  return map.packages.map((p) => {
    const cells = cellsOf(p)
    const why = [...(because.get(norm(p.name)) ?? [])]
    return { ...p, cells, because: why, use: cells.length ? 'used' : why.length ? 'needed' : 'idle' }
  })
}
