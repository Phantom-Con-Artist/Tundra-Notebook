/** Plain answers. Text only, so that the same words serve the page and the structured data. */
export interface Question { q: string; a: string[]; more?: { href: string; label: string } }
export const FAQ: Array<{ group: string; items: Question[] }> = [
  { group: 'What it is', items: [
    { q: 'What is Tundra?', a: ['Tundra is a desktop notebook for Python. You write code in cells, run them, and see results below, as in Jupyter. The difference is that Tundra keeps the exact code behind every run, so it can tell you when a result no longer matches the code above it.'], more: { href: '/docs/', label: 'Read the introduction' } },
    { q: 'How is it different from Jupyter?', a: ['In Jupyter, an output stays on screen after you change its code, and nothing tells you. In Tundra the ring beside the cell opens as soon as the code differs from what ran, the changed line shows what really ran, and every cell that used its values is marked as having old input.', 'The file format is the same. Tundra opens and saves ordinary .ipynb files, and the keys you know from Jupyter work.'] },
    { q: 'Does Tundra run cells by itself?', a: ['No. It marks what is out of date and waits. You can run just the stale cells, a cell with everything it needs, or a cell with everything that uses it.'] },
    { q: 'What counts as a change?', a: ['Only a change to what the code does. Comments, blank lines, quote style and spare parentheses do not make a cell stale.'], more: { href: '/docs/states/', label: 'How states work' } }
  ] },
  { group: 'Getting it', items: [
    { q: 'Which systems does it run on?', a: ['Tundra is developed and tested on Linux. It is built with Electron, so Windows and macOS may work, but they are not tested yet.'] },
    { q: 'Is there an installer?', a: ['There are portable zips for Linux and Windows, as a pre-release: unzip anywhere and run, with nothing else to install first. Or clone the repository and start it with npm, with Node.js 22 or newer, uv, Git, and a C++ compiler with Python for the terminal part.'], more: { href: '/docs/install/', label: 'Install Tundra' } },
    { q: 'What does it cost?', a: ['Nothing. Tundra is open source under the MIT License.'] },
    { q: 'Which Python does it use?', a: ['Its own, made with uv on the first start. You can give a notebook its own environment, or run it on another machine through a Jupyter server.'], more: { href: '/docs/environments/', label: 'Environments and packages' } }
  ] },
  { group: 'Your files', items: [
    { q: 'Can I open the notebooks I already have?', a: ['Yes. Tundra reads and writes nbformat 4 notebooks. Fields it does not know are kept as they are.'] },
    { q: 'How does Git work with notebooks?', a: ['Git tracks a plain Python file, name.nb.py, with your code and text. Outputs stay on your machine, so running a notebook never shows up as a change. Branches merge by cell, and no conflict marks reach your files.'], more: { href: '/docs/git/', label: 'Git for notebooks' } },
    { q: 'Can I get a deleted cell back?', a: ['Yes. Every run of a cell is kept, with checkpoints. You can compare two versions, roll back to the last good run, and put deleted cells back.'] },
    { q: 'Can I export?', a: ['Yes: to Python, HTML, PDF, Markdown, or a notebook without outputs.'] }
  ] },
  { group: 'Agents', items: [
    { q: 'Which AI agents can I use?', a: ['The chat works with six command-line agents: Claude Code, Codex, Antigravity, OpenCode, Muse and Grok. You use your own account with them. Tundra finds the ones you have installed, and you pick the model.'], more: { href: '/docs/agents/', label: 'Working with agents' } },
    { q: 'What can an agent do to my notebook?', a: ['In Edit mode it can read, change and run cells with 44 tools, and you see each step as it happens. In Ask mode it gets only the tools that read. Every change can be undone, and Git tools never delete, discard or restore.'] },
    { q: 'Do I need an agent to use Tundra?', a: ['No. Everything works without one.'] }
  ] },
  { group: 'Privacy', items: [
    { q: 'Does Tundra send my data anywhere?', a: ['Tundra itself has no account, no telemetry and no cloud. It downloads Python packages when you ask for them. An agent you connect sends what it reads to its own provider, under that provider’s terms.'], more: { href: '/privacy/', label: 'Privacy, in full' } },
    { q: 'Is it safe to open a notebook from someone else?', a: ['Opening a notebook never starts a Python that the file names. Its HTML is sanitised and its scripts stay in a sandbox. Running its code is still running code: read it first.'] },
    { q: 'Can it use a GPU or another machine?', a: ['Yes. Tundra connects to any Jupyter server, such as Kaggle with its GPUs. The server address is a key, so it is kept in memory only and never written to a file or a log.'], more: { href: '/docs/remote/', label: 'Run on another machine' } }
  ] }
]
