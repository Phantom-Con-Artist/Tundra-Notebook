<div align="center">

<img src="packages/brand/logo/icon.svg" width="112" alt="">

# Tundra Notebook

**The honest notebook.**

A desktop notebook for Python. It keeps the exact code behind every run, shows what flows from cell to cell, lives in Git as plain Python, and works with the AI agents you already have.

[![CI](https://github.com/Phantom-Con-Artist/Tundra-Notebook/actions/workflows/ci.yml/badge.svg)](https://github.com/Phantom-Con-Artist/Tundra-Notebook/actions/workflows/ci.yml)
[![Pre-release](https://img.shields.io/github/v/release/Phantom-Con-Artist/Tundra-Notebook?include_prereleases&label=pre-release)](https://github.com/Phantom-Con-Artist/Tundra-Notebook/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-0097aa)](LICENSE)
![Jupyter .ipynb](https://img.shields.io/badge/format-.ipynb-6e4fc1)
![Built with Electron](https://img.shields.io/badge/Electron-36-86781d)

[Why](#why) · [Features](#features) · [Start](#start) · [Agents](#for-ai-agents) · [Privacy](#privacy-and-safety) · [Contribute](#contribute)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/notebook-dark.png">
  <img src="docs/images/notebook-light.png" alt="A notebook where one cell was edited after it ran. Its ring is open and amber, the line shows the code that really ran, and the plot below is marked as having old input.">
</picture>

## Why

In an ordinary notebook, the output on screen may come from code that is no longer there. You edit a cell, forget to run it, and the plot below quietly lies.

Tundra closes a ring around the run number only while **output and code agree**. Edit the code and the ring opens, the line that changed shows what really ran, and every cell built on it is told its input is old.

It opens and saves ordinary `.ipynb` files.

## Features

### See what flows where

The Flow panel draws the notebook as you type: a band for each heading, what each cell does, and what it hands on. Big notebooks fold themselves. It only shows; nothing in it edits or runs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/flow-dark.png">
  <img src="docs/images/flow-light.png" alt="The Flow panel. Cells are cards in bands named after the notebook's headings, joined by lines that carry variable names.">
</picture>

### Git that fits notebooks

Git tracks `name.nb.py`: your code and text as plain Python. Output stays on your machine, so running a notebook never shows up as a change. Diff, blame and review work in any tool.

Merging works **by cell**. Edits to different cells combine by themselves. Where both sides changed the same lines you choose, and no conflict marks ever reach your files.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/merge-dark.png">
  <img src="docs/images/merge-light.png" alt="Merging a branch. One cell was changed on both sides, with its differences and buttons to take either side, both, or an edited text.">
</picture>

### Look inside your data

Open a variable to see columns, missing values and ranges of a table; shape, dtype, device, NaN counts and gradients of a tensor; parameters and bad weights of a model. Nothing is computed until you ask, and looking changes nothing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/variables-dark.png">
  <img src="docs/images/variables-light.png" alt="The Variables panel with a table open, listing its columns, types, missing values and ranges, beside a plot.">
</picture>

### And more

| | |
|---|---|
| **Run only what is needed** | Run a cell with everything it depends on, or everything that depends on it |
| **History of every cell** | Each run's code is kept. Compare two runs, roll back to the last good one, put deleted cells back |
| **Memory per run** | What a cell added in RAM and GPU memory, live meters, and a button to free what is unused |
| **Any Jupyter server** | Run on another machine, such as Kaggle with its GPUs |
| **Packages** | Built on [uv](https://docs.astral.sh/uv/); see which packages your cells really use |
| **Export** | Python, HTML, PDF, Markdown, or a clean notebook |
| **Familiar keys** | Command and edit modes as in Jupyter, a command palette, light and dark |

## Start

### Download (pre-release)

Portable zips: unzip anywhere and run. Nothing else needs installing first; each one carries [uv](https://github.com/astral-sh/uv), which sets up Python on the first start.

| System | Download |
|---|---|
| Linux, x64 | [Tundra-0.1.0-linux-x64-portable.zip](https://github.com/Phantom-Con-Artist/Tundra-Notebook/releases/download/v0.1.0/Tundra-0.1.0-linux-x64-portable.zip) |
| Windows 10/11, x64 | [Tundra-0.1.0-win-x64-portable.zip](https://github.com/Phantom-Con-Artist/Tundra-Notebook/releases/download/v0.1.0/Tundra-0.1.0-win-x64-portable.zip) |

On Linux, run `./tundra-notebook` in the unzipped folder; on Windows, `tundra-notebook.exe`. The [release page](https://github.com/Phantom-Con-Artist/Tundra-Notebook/releases/tag/v0.1.0) has the checksums and what to do if Ubuntu's sandbox rules or Windows SmartScreen stop it.

Tundra is developed and tested on **Linux**. The Windows build has not been run on real Windows yet: please tell us how it goes. There is no macOS build yet.

### From source

You need [Node.js](https://nodejs.org) 22 or newer, [uv](https://docs.astral.sh/uv/), and Git (2.38 or newer is best). Building the terminal part also needs a C++ compiler and Python.

```bash
git clone https://github.com/Phantom-Con-Artist/Tundra-Notebook.git
cd Tundra-Notebook
npm install
npm run dev
```

`npm run portable -w tundra-notebook` makes the two zips above in `apps/notebook/dist`.

On the first start Tundra makes its Python environments in `~/.tundra-notebook`. Your notebooks live in `~/Tundra`, or a folder you choose.

## For AI agents

Tundra has a built-in [MCP](https://modelcontextprotocol.io) server on your own machine. Agent CLIs it finds, such as Claude Code or Codex, can join from the Agents panel. Others connect with one button. You see every edit and run as it happens, and can roll any of it back.

Agents get 44 tools. Some of them:

| | |
|---|---|
| Read | the notebook with its states, one cell, outputs, variables, or the whole as plain Python |
| Change | one cell or many at once, all or nothing, and renames that follow scope |
| Run | one answer with status, output, plots as images, written files and the failing line |
| See | pictures of cells, the notebook or its flow, or the flow in words and Mermaid |
| Git | status, commit, branch, merge by cell, set aside; never delete, discard or restore |

In **Ask** mode, the tools that change or run anything are not offered at all.

## Privacy and safety

- Tundra itself has no account, no telemetry and no cloud. An agent you connect follows its own provider's terms.
- Notebooks are treated as untrusted: HTML is sanitized, scripts stay in a sandbox, and opening a file never starts a Python it names.
- Git runs no hooks, and no program that a repository names.
- The address of a remote server is a key. It stays in memory, and is never written to a file, a log or an agent's answer.

Found a hole? Please see [SECURITY.md](SECURITY.md).

## How it is built

```
Electron main   notebooks, kernels, Git, history, MCP server
   ├─ preload   a narrow, typed bridge
   ├─ renderer  React 19, CodeMirror 6, Zustand, plain CSS
   ├─ Python    bridge to Jupyter kernels, code analysis, meters
   └─ WASM      Arctic, the .ipynb ↔ .py conversion engine
```

| Folder | What is there |
|---|---|
| [`apps/notebook/src/main`](apps/notebook/src/main) | The app's own process and its services |
| [`apps/notebook/src/renderer`](apps/notebook/src/renderer) | The interface |
| [`apps/notebook/src/shared`](apps/notebook/src/shared) | Types and pure logic both sides use |
| [`apps/notebook/resources/python`](apps/notebook/resources/python) | The kernel bridge and the analyzer |
| [`apps/notebook/tests/journeys`](apps/notebook/tests/journeys) | Scripts that drive the real app |
| [`apps/website`](apps/website) | The website |
| [`apps/promo`](apps/promo) | The film on the website, made with Remotion |
| [`packages/brand`](packages/brand) | The mark, shared by both |
| [`docs/design`](docs/design) | The app's design, and the reasons for it |

```bash
npm run typecheck
npm test
npm run build
npm run site        # the website
```

## Contribute

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and please keep to the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) © 2026 Subhradeep Sarkar. Work by others is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Tundra is an independent project. It is not affiliated with Project Jupyter, Kaggle or any agent provider.
