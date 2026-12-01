import { EventEmitter } from 'events'
import { execFile, spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, promises as fs } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, relative, sep, isAbsolute } from 'path'
import { promisify } from 'util'
import { app } from 'electron'
import type {
  GpuHardwareInfo,
  InstalledPackage,
  PythonEnvironment,
  UvBootstrapStatus
} from '@shared/types'

const execFileAsync = promisify(execFile)

/** uv would read a leading dash as one of its own options. */
function looksLikeOption(name: string): boolean {
  return name.trim().startsWith('-')
}

export class UvManager extends EventEmitter {
  private uvPath: string | null = null
  private runtimeDir: string
  private bridgeEnvDir: string
  private defaultKernelDir: string
  private notebookEnvsDir: string
  private status: UvBootstrapStatus = {
    ready: false,
    uvPath: null,
    stage: 'checking',
    message: 'Checking uv runtime...'
  }

  constructor() {
    super()
    this.runtimeDir = join(homedir(), '.tundra-notebook')
    this.bridgeEnvDir = join(this.runtimeDir, 'bridge-env')
    this.defaultKernelDir = join(this.runtimeDir, 'default-kernel')
    this.notebookEnvsDir = join(this.runtimeDir, 'envs')
  }

  getStatus(): UvBootstrapStatus {
    return this.status
  }

  private setStatus(partial: Partial<UvBootstrapStatus>): void {
    this.status = { ...this.status, ...partial }
    this.emit('status', this.status)
  }

  getPythonBin(venvDir: string): string {
    return process.platform === 'win32'
      ? join(venvDir, 'Scripts', 'python.exe')
      : join(venvDir, 'bin', 'python')
  }

  getBridgePythonPath(): string {
    return this.getPythonBin(this.bridgeEnvDir)
  }

  getDefaultKernelPythonPath(): string {
    return this.getPythonBin(this.defaultKernelDir)
  }

  getNotebookEnvDir(notebookKey: string): string {
    const safe = notebookKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
    return join(this.notebookEnvsDir, safe)
  }

  async findUv(): Promise<string | null> {
    if (this.uvPath && existsSync(this.uvPath)) return this.uvPath

    const exe = process.platform === 'win32' ? 'uv.exe' : 'uv'
    const candidates = [
      join(process.resourcesPath || '', 'bin', exe),
      join(app.getAppPath(), 'resources', 'bin', exe),
      join(homedir(), '.local', 'bin', exe),
      join(homedir(), '.cargo', 'bin', exe),
      `/usr/local/bin/${exe}`,
      `/opt/homebrew/bin/${exe}`,
      `/usr/bin/${exe}`
    ]

    for (const candidate of candidates) {
      if (candidate && existsSync(candidate)) {
        this.uvPath = candidate
        return candidate
      }
    }

    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which'
      const { stdout } = await execFileAsync(cmd, [exe])
      const found = stdout.trim().split('\n')[0]?.trim()
      if (found && existsSync(found)) {
        this.uvPath = found
        return found
      }
    } catch {
      // not on PATH
    }

    return null
  }

  private async getUvVersion(uv: string): Promise<string | undefined> {
    try {
      const { stdout } = await execFileAsync(uv, ['--version'], { timeout: 3000 })
      return stdout.trim()
    } catch {
      return undefined
    }
  }

  private runUv(args: string[]): Promise<{ stdout: string; stderr: string }> {
    if (!this.uvPath) throw new Error('uv binary not found')
    return execFileAsync(this.uvPath, args, {
      env: {
        ...process.env,
        UV_NO_PROGRESS: '1',
        UV_PYTHON_DOWNLOADS: 'automatic'
      },
      maxBuffer: 10 * 1024 * 1024
    })
  }

  async bootstrap(): Promise<UvBootstrapStatus> {
    try {
      this.setStatus({ stage: 'checking', message: 'Locating uv binary...' })
      const uv = await this.findUv()
      if (!uv) {
        this.setStatus({
          ready: false,
          uvPath: null,
          stage: 'error',
          message: 'uv not found. Bundle uv in resources/bin or install uv on PATH.'
        })
        return this.status
      }

      const uvVersion = await this.getUvVersion(uv)
      await fs.mkdir(this.runtimeDir, { recursive: true })
      await fs.mkdir(this.notebookEnvsDir, { recursive: true })

      // 1. Ensure bridge-env with jupyter_client + psutil
      const bridgePython = this.getBridgePythonPath()
      if (!existsSync(bridgePython)) {
        this.setStatus({
          uvPath: uv,
          uvVersion,
          stage: 'creating-env',
          message: 'Creating Tundra jupyter_client bridge environment...'
        })
        await this.runUv(['venv', this.bridgeEnvDir])
      }

      const hasJupyterClient = await this.checkModule(bridgePython, 'jupyter_client')
      const hasPsutil = await this.checkModule(bridgePython, 'psutil')
      if (!hasJupyterClient || !hasPsutil) {
        this.setStatus({
          uvPath: uv,
          uvVersion,
          stage: 'creating-env',
          message: 'Installing jupyter_client & psutil into Tundra bridge...'
        })
        await this.runUv([
          'pip',
          'install',
          '--python',
          bridgePython,
          'jupyter_client',
          'psutil'
        ])
      }

      // 2. Ensure default-kernel with ipykernel
      const kernelPython = this.getDefaultKernelPythonPath()
      if (!existsSync(kernelPython)) {
        this.setStatus({
          uvPath: uv,
          uvVersion,
          stage: 'creating-env',
          message: 'Creating default Python kernel environment...'
        })
        await this.runUv(['venv', this.defaultKernelDir])
      }

      const hasIpykernel = await this.checkModule(kernelPython, 'ipykernel')
      if (!hasIpykernel) {
        this.setStatus({
          uvPath: uv,
          uvVersion,
          stage: 'creating-env',
          message: 'Installing ipykernel into default Python environment...'
        })
        await this.runUv(['pip', 'install', '--python', kernelPython, 'ipykernel'])
      }

      this.setStatus({
        ready: true,
        uvPath: uv,
        uvVersion,
        stage: 'ready',
        message: `${uvVersion || 'uv'} & jupyter_client runtime ready`
      })
      return this.status
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.setStatus({
        ready: false,
        stage: 'error',
        message: `uv bootstrap failed: ${message}`
      })
      return this.status
    }
  }

  async createNotebookEnv(
    notebookKey: string,
    pythonVersion = '3.12'
  ): Promise<PythonEnvironment> {
    const uv = await this.findUv()
    if (!uv) throw new Error('uv binary not found')

    const envDir = this.getNotebookEnvDir(notebookKey)
    const pythonPath = this.getPythonBin(envDir)

    if (!existsSync(pythonPath)) {
      await this.runUv(['venv', envDir, '--python', pythonVersion])
    }
    if (!(await this.checkModule(pythonPath, 'ipykernel'))) {
      await this.runUv(['pip', 'install', '--python', pythonPath, 'ipykernel'])
    }

    const version = await this.getPythonVersion(pythonPath)
    return {
      id: `notebook-${notebookKey}`,
      name: `Notebook uv (${pythonVersion})`,
      pythonPath,
      kind: 'tundra-notebook-uv',
      version,
      hasIpykernel: true
    }
  }

  async checkModule(pythonPath: string, moduleName: string): Promise<boolean> {
    try {
      await execFileAsync(pythonPath, ['-c', `import ${moduleName}`], { timeout: 5000 })
      return true
    } catch {
      return false
    }
  }

  async getPythonVersion(pythonPath: string): Promise<string | undefined> {
    try {
      const { stdout } = await execFileAsync(pythonPath, ['--version'], { timeout: 3000 })
      return stdout.trim().replace(/^Python\s+/i, '')
    } catch {
      return undefined
    }
  }

  /** A path stored in a notebook counts only if it is really one of Tundra's own. */
  private async isManaged(envDir: string): Promise<boolean> {
    try {
      const rel = relative(await fs.realpath(this.notebookEnvsDir), await fs.realpath(envDir))
      return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
    } catch {
      return false
    }
  }

  /** Describe an environment from its files. Merely opening a folder must not run its Python. */
  private async readEnvironment(pythonPath: string): Promise<[string | undefined, boolean]> {
    const root = join(pythonPath, '..', '..')
    const config = await fs.readFile(join(root, 'pyvenv.cfg'), 'utf8').catch(() => '')
    const version = /^version(?:_info)?\s*=\s*([\d.]+)/m.exec(config)?.[1].replace(/\.$/, '')
    const libs = await fs.readdir(join(root, 'lib')).catch(() => [] as string[])
    const hasIpykernel =
      existsSync(join(root, 'Lib', 'site-packages', 'ipykernel')) ||
      libs.some((lib) => existsSync(join(root, 'lib', lib, 'site-packages', 'ipykernel')))
    return [version, hasIpykernel]
  }

  async discoverEnvironments(
    notebookDir?: string,
    managedEnvDir?: string
  ): Promise<PythonEnvironment[]> {
    const envs: PythonEnvironment[] = []
    const seen = new Set<string>()

    const addEnv = async (
      id: string,
      name: string,
      pythonPath: string,
      kind: PythonEnvironment['kind'],
      trusted = true
    ): Promise<void> => {
      if (!existsSync(pythonPath) || seen.has(pythonPath)) return
      seen.add(pythonPath)
      const [version, hasIpykernel] = trusted
        ? await Promise.all([
            this.getPythonVersion(pythonPath),
            this.checkModule(pythonPath, 'ipykernel')
          ])
        : await this.readEnvironment(pythonPath)
      envs.push({ id, name, pythonPath, kind, version, hasIpykernel })
    }

    if (managedEnvDir && (await this.isManaged(managedEnvDir))) {
      await addEnv(
        'tundra-notebook-uv',
        'Notebook Isolated (uv)',
        this.getPythonBin(managedEnvDir),
        'tundra-notebook-uv'
      )
    }

    await addEnv(
      'tundra-default',
      'Tundra Default (uv)',
      this.getDefaultKernelPythonPath(),
      'tundra-uv'
    )

    if (notebookDir) {
      await addEnv('local-venv', 'Local .venv', this.getPythonBin(join(notebookDir, '.venv')), 'venv', false)
      await addEnv('local-venv-alt', 'Local venv', this.getPythonBin(join(notebookDir, 'venv')), 'venv', false)
    }

    const condaRoots = [
      join(homedir(), 'miniconda3', 'envs'),
      join(homedir(), 'anaconda3', 'envs'),
      join(homedir(), 'miniforge3', 'envs')
    ]
    for (const root of condaRoots) {
      if (!existsSync(root)) continue
      try {
        const entries = await fs.readdir(root, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.isDirectory()) {
            await addEnv(
              `conda-${entry.name}`,
              `conda: ${entry.name}`,
              this.getPythonBin(join(root, entry.name)),
              'conda'
            )
          }
        }
      } catch {
        // ignore unreadable dir
      }
    }

    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which'
      const { stdout } = await execFileAsync(cmd, ['python3'])
      const sysPy = stdout.trim().split('\n')[0]?.trim()
      if (sysPy) {
        await addEnv('system-python', 'System Python', sysPy, 'system')
      }
    } catch {
      // ignore
    }

    return envs
  }

  async ensureIpykernel(pythonPath: string): Promise<boolean> {
    if (await this.checkModule(pythonPath, 'ipykernel')) return true
    if (!this.uvPath) await this.findUv()
    if (!this.uvPath) return false
    await this.runUv(['pip', 'install', '--python', pythonPath, 'ipykernel'])
    return true
  }

  async listInstalledPackages(pythonPath: string): Promise<InstalledPackage[]> {
    const uv = await this.findUv()
    if (!uv) throw new Error('uv binary not found')
    const { stdout } = await this.runUv(['pip', 'list', '--python', pythonPath, '--format', 'json'])
    const parsed = JSON.parse(stdout) as Array<{ name: string; version: string }>
    return parsed.map((p) => ({ name: p.name, version: p.version }))
  }

  async installPackages(
    pythonPath: string,
    packages: string[],
    onOutput?: (line: string) => void
  ): Promise<{ ok: boolean; output: string }> {
    if (packages.some(looksLikeOption)) return { ok: false, output: 'Not a package name.' }
    const uv = await this.findUv()
    if (!uv) {
      return { ok: false, output: 'uv binary not found.' }
    }
    if (packages.length === 0) {
      return { ok: false, output: 'No packages specified.' }
    }

    return new Promise((resolve) => {
      const child = spawn(uv, ['pip', 'install', '--python', pythonPath, ...packages], {
        env: { ...process.env, UV_NO_PROGRESS: '1' }
      })
      let output = ''
      const handleData = (chunk: Buffer): void => {
        const text = chunk.toString('utf-8')
        output += text
        onOutput?.(text)
      }
      child.stdout.on('data', handleData)
      child.stderr.on('data', handleData)
      child.on('close', (code) => {
        resolve({ ok: code === 0, output })
      })
    })
  }

  async uninstallPackages(
    pythonPath: string,
    packages: string[]
  ): Promise<{ ok: boolean; output: string }> {
    if (packages.some(looksLikeOption)) return { ok: false, output: 'Not a package name.' }
    const uv = await this.findUv()
    if (!uv) return { ok: false, output: 'uv binary not found.' }
    if (packages.length === 0) return { ok: false, output: 'No packages specified.' }
    try {
      const { stdout, stderr } = await this.runUv([
        'pip',
        'uninstall',
        '--python',
        pythonPath,
        ...packages
      ])
      return { ok: true, output: stdout + stderr }
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err) }
    }
  }

  async exportRequirements(pythonPath: string): Promise<string> {
    const uv = await this.findUv()
    if (!uv) throw new Error('uv binary not found')
    const { stdout } = await this.runUv(['pip', 'freeze', '--python', pythonPath])
    return stdout
  }

  async syncRequirements(
    pythonPath: string,
    requirementsText: string
  ): Promise<{ ok: boolean; output: string }> {
    const uv = await this.findUv()
    if (!uv) return { ok: false, output: 'uv binary not found.' }
    const reqPath = join(tmpdir(), `tundra-req-${randomUUID()}.txt`)
    await fs.writeFile(reqPath, requirementsText, { encoding: 'utf-8', mode: 0o600, flag: 'wx' })
    try {
      const { stdout, stderr } = await this.runUv([
        'pip',
        'install',
        '--python',
        pythonPath,
        '-r',
        reqPath
      ])
      return { ok: true, output: stdout + stderr }
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err) }
    } finally {
      await fs.unlink(reqPath).catch(() => {})
    }
  }

  async detectGpuHardware(): Promise<GpuHardwareInfo> {
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      return {
        vendor: 'apple',
        devices: [{ index: 0, name: 'Apple Silicon (MPS)' }]
      }
    }

    try {
      const { stdout } = await execFileAsync(
        'nvidia-smi',
        ['--query-gpu=index,name,memory.total', '--format=csv,noheader,nounits'],
        { timeout: 2000 }
      )
      const devices = stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [idx, name, mem] = line.split(',').map((s) => s.trim())
          return {
            index: Number(idx) || 0,
            name: name || 'NVIDIA GPU',
            vramTotalMb: Number(mem) || undefined
          }
        })
      if (devices.length > 0) {
        return { vendor: 'nvidia', devices }
      }
    } catch {
      // no nvidia-smi
    }

    try {
      const { stdout } = await execFileAsync('rocm-smi', ['--showproductname'], { timeout: 2000 })
      if (stdout.trim()) {
        return {
          vendor: 'amd',
          devices: [{ index: 0, name: 'AMD ROCm GPU' }]
        }
      }
    } catch {
      // no rocm-smi
    }

    return { vendor: 'none', devices: [] }
  }
}
