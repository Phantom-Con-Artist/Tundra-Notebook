#!/usr/bin/env bash
# Takes the site's pictures in a home that is not yours, with a vault of real data science.
# Usage: npm run build && apps/website/scripts/shots.sh <work folder>     needs bwrap, uv, playwright
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; repo="$(cd "$here/../../.." && pwd)"
work="$(mkdir -p "$1" && cd "$1" && pwd)"; mkdir -p "$work/mira" "$work/out" "$work/bin"
uv="$(command -v uv)"; node="$(command -v node)"; me="$HOME"
if [ -n "${AGENT:-}" ]; then
  # A real agent needs its own sign-in, so it runs with your home; the notebook it sees is the demo's
  printf '#!/bin/bash\nif [ "$1" != --version ] && [ "$1" != models ]; then [ -n "$TUNDRA_MCP_URL" ] || exit 3; fi\nexport HOME=%q; unset XDG_CONFIG_HOME\nexec %q "$@"\n' "$me" "$(command -v agy)" > "$work/bin/agy"; chmod +x "$work/bin/agy"
fi
over=()
if [ -n "${AGENT:-}" ]; then
  # Only in here: the agent finds this checkout, and your own settings stay as they are
  printf '{"mcpServers":{"tundra-notebook":{"command":"node","args":["%s/apps/notebook/resources/mcp/stdio-proxy.mjs"]}}}' "$repo" > "$work/agy.json"
  over=(--ro-bind "$work/agy.json" "$me/.gemini/config/mcp_config.json")
fi
demo() { bwrap --dev-bind / / --tmpfs /home --bind "$me" "$me" "${over[@]}" --bind "$work/mira" /home/mira --setenv HOME /home/mira --setenv XDG_CONFIG_HOME /home/mira/.config --setenv UV_CACHE_DIR "$me/.cache/uv" --setenv PATH "$work/bin:$(dirname "$uv"):$(dirname "$node"):/usr/bin:/bin" --chdir "$repo" "$@"; }
py=/home/mira/.tundra-notebook/default-kernel/bin/python
if [ ! -e "$work/mira/.tundra-notebook/default-kernel" ]; then
  demo mkdir -p /home/mira/.tundra-notebook /home/mira/Research
  demo uv venv -q --python 3.14 /home/mira/.tundra-notebook/default-kernel
  demo uv pip install -q --python $py ipykernel numpy pandas matplotlib scikit-learn nbclient nbformat
  demo $py apps/website/scripts/demo-vault.py /home/mira/Research
  demo bash -c 'cd ~ && git config --global user.name Mira && git config --global user.email mira@example.com && git config --global init.defaultBranch main && cd Research && git init -q && printf "# Research\n" > README.md && git add README.md && git commit -qm "Start the research vault"'
  demo mkdir -p /home/mira/.gemini/config
  demo bash -c "echo '{\"mcpServers\":{\"tundra-notebook\":{\"command\":\"node\",\"args\":[\"$repo/apps/notebook/resources/mcp/stdio-proxy.mjs\"]}}}' > ~/.gemini/config/mcp_config.json"
fi
demo env SHOTS_OUT="$work/out" STALE_ONLY="${STALE_ONLY:-}" AGENT="${AGENT:-}" node apps/website/scripts/shots.mjs
