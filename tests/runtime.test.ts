import { spawnSync } from 'child_process'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { compactFor, CPU, points, RAM, roundUp } from '@renderer/lib/runtime'
import type { Sample } from '@renderer/stores/runtime-store'

const bridge = join(homedir(), '.tundra-notebook/bridge-env/bin/python')
const py = (code: string): string => execFileSync(bridge, ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(join(process.cwd(), 'resources/python'))})\n${code}`], { encoding: 'utf8', timeout: 20_000 }).trim()

describe.skipIf(!existsSync(bridge))('the meter', () => {
  it('counts the kernel and its children, and nothing else', () => {
    const [own, other, n] = py(`
import subprocess, time, os
from meter import Meter
spin = [sys.executable, "-c", "import time\\nend=time.time()+6\\nwhile time.time()<end: pass"]
stranger = subprocess.Popen(spin)
kernel = subprocess.Popen([sys.executable, "-c", "import subprocess,sys,time\\np=subprocess.Popen([sys.executable,'-c','while True: pass'])\\ntime.sleep(6)\\np.kill()"])
idle = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(6)"])
time.sleep(0.8)
a, b = Meter(kernel.pid), Meter(idle.pid)
a.sample(); b.sample(); time.sleep(1.2)
x, y = a.sample(), b.sample()
print(x["cpuPercent"], y["cpuPercent"], x["processes"])
for p in (stranger, idle): p.kill()
import psutil
for c in psutil.Process(kernel.pid).children(): c.kill()
kernel.kill()
`).split(' ').map(Number)
    expect(own).toBeGreaterThan(50)
    expect(other).toBeLessThan(10)
    expect(n).toBe(2)
  }, 25_000)
  it('reads GPU time and memory from the process, once for copied handles', () => {
    const d = mkdtempSync(join(tmpdir(), 'tundra-proc-'))
    mkdirSync(join(d, '7/fd'), { recursive: true })
    mkdirSync(join(d, '7/fdinfo'))
    const info = (ns: number) => `drm-driver:\tamdgpu\ndrm-client-id:\t4\ndrm-pdev:\t0000:03\ndrm-resident-vram:\t2048 KiB\ndrm-engine-gfx:\t${ns} ns\ndrm-engine-compute:\t0 ns\n`
    for (const fd of ['3', '4']) symlinkSync('/dev/dri/renderD128', join(d, `7/fd/${fd}`))
    symlinkSync('/dev/null', join(d, '7/fd/5'))
    for (const fd of ['3', '4']) writeFileSync(join(d, `7/fdinfo/${fd}`), info(0))
    const [busy, used] = py(`
import time
from meter import Meter
m = Meter.__new__(Meter)
m.proc, m.engines, m.engines_at = ${JSON.stringify(d)}, {}, None
m._drm([7]); time.sleep(0.2)
for fd in ("3", "4"):
    open(${JSON.stringify(d)} + "/7/fdinfo/" + fd, "w").write(${JSON.stringify(info(100_000_000))})
print(*m._drm([7]))
`).split(' ').map(Number)
    expect(used).toBe(2)
    expect(busy).toBeGreaterThan(30)
    expect(busy).toBeLessThan(60)
    rmSync(d, { recursive: true })
  })
})

describe('the plots', () => {
  const s = (at: number, cpuPercent: number, over = {}): Sample => ({ at, kernelPid: 1, cpuPercent, ramMb: 100, ...over })
  it('keeps the newest at the right and inside the box', () => {
    expect(points([s(0, 0), s(500, 50), s(1000, 100)], CPU, 100, 10, 1000, 1000)).toEqual([[0, 10], [50, 5], [100, 0]])
    expect(points([s(0, 0), s(1000, 100)], CPU, 100, 10, 500, 1000)).toHaveLength(1)
  })
  it('scales to more than one core, and to round numbers', () => {
    expect(CPU.top([s(0, 30)])).toBe(100)
    expect(CPU.top([s(0, 340)])).toBe(500)
    expect(RAM.top([s(0, 0, { ramMb: 900 })])).toBe(1000)
    expect([roundUp(0), roundUp(3), roundUp(26)]).toEqual([1, 5, 50])
  })
  it('shows a GPU only where there is one', () => {
    expect(compactFor(s(0, 0)).map((m) => m.id)).toEqual(['cpu', 'ram'])
    expect(compactFor(s(0, 0, { gpuName: 'AMD' })).map((m) => m.id)).toEqual(['cpu', 'ram', 'gpu'])
  })
})

describe('NVIDIA cards', () => {
  const python = join(homedir(), '.tundra-notebook/bridge-env/bin/python')
  // What two Tesla T4s on Kaggle really answered, 2026-12-01
  const SMI = (pid: string): string => `#!/bin/sh
case "$1" in
--query-gpu=*) printf 'Tesla T4, 15360\\nTesla T4, 15360\\n';;
--query-compute-apps=*) printf '${pid}, 438\\n${pid}, 2000\\n999999, 5000\\n';;
pmon) cat <<'X'
# gpu         pid   type     sm    mem    enc    dec    jpg    ofa    command 
# Idx           #    C/G      %      %      %      %      %      %    name 
    0        ${pid}     C     99     54      -      -      -      -    python3        
    1          -     -      -      -      -      -      -      -    -              
X
;;
esac
`
  it.skipIf(!existsSync(python))('are added up, in size as in use, and only for this notebook', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tundra-smi-'))
    const code = `import os, sys, json
sys.path.insert(0, "resources/python")
smi = os.path.join(sys.argv[1], "nvidia-smi")
open(smi, "w").write(sys.argv[2].replace("PID", str(os.getpid())))
os.chmod(smi, 0o755)
os.environ["PATH"] = sys.argv[1] + os.pathsep + os.environ["PATH"]
from meter import Meter
print(json.dumps(Meter(os.getpid()).sample()))`
    const r = spawnSync(python, ['-c', code, dir, SMI('PID')], { encoding: 'utf8' })
    rmSync(dir, { recursive: true, force: true })
    expect(r.status, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({ gpuName: 'Tesla T4 × 2', vramTotalMb: 30720, vramUsedMb: 2438, gpuUtilPercent: 49.5 })
  })
})
