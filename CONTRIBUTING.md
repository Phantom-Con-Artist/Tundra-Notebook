# Contributing to Tundra

Thank you for helping. Small, focused changes are the easiest to review.

## Before you start

- **A bug?** Open an issue with the steps, what you expected and what happened. A small notebook that shows it helps most. Remove private data and keys first.
- **A new feature?** Open an issue before you write it. Tundra stays small on purpose, and some things are left out deliberately.
- **A security problem?** Do not open an issue. See [SECURITY.md](SECURITY.md).

## Set up

```bash
npm install
npm run dev
```

Restart `npm run dev` after changes to the main process, the preload or Python files.

## Check your change

```bash
npm run typecheck
npm test
npm run build
```

Some tests are skipped when they lack what they need. Those on tensors and tables want a Python with `numpy pandas polars torch jax ipykernel`, named in `TUNDRA_ML_PYTHON`.

Changes to the interface should also be seen in the real app. [apps/notebook/tests/journeys](apps/notebook/tests/journeys) holds scripts that drive it without touching your own files. They need Playwright:

```bash
npm i --no-save playwright
npm run build
node apps/notebook/tests/journeys/mcp-runs.mjs
```

## What we hold to

1. **Never lie about output.** A ring may close only when output and code agree. When something is not known, say so.
2. **Never lose work.** Anything replaced can be brought back. A file someone else wrote is never overwritten in silence.
3. **Notebooks and repositories are untrusted.** No program they name is run.
4. **A test for every bug.** It fails before the fix and passes after.
5. **Plain words.** "cell 11", never an index or an id. Short sentences.
6. **Color is for state, syntax and your own content.** [docs/design/design.md](docs/design/design.md) is binding.
7. **Agents never get more than the person sees.** New tools say whether they only read.

## Pull requests

- One subject for each pull request.
- Say what changed, why, and what you did not check.
- Add pictures for interface changes, light and dark.
- By contributing you agree that your work is licensed under the [MIT License](LICENSE).
