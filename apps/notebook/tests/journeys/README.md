# Journeys

Each script drives the real built app, headless, with a throwaway home. They are not part of `vitest`.

    npm run build
    npm i --no-save playwright      # once
    node apps/notebook/tests/journeys/<name>.mjs  # prints PASS or FAIL, then page errors

`app.mjs` launches the app. `stub/claude` stands in for an agent, so no account is used; it must come first in PATH, which the scripts that need it do. Pictures land in `$TUNDRA_RUN/shots`, or `tundra-journeys` in the temporary folder.

`mcp-screenshots` always prints one refused image: its notebook holds one on purpose. `kaggle-live` needs `KAGGLE_URL_FILE`, a file with a live Kaggle "VS Code compatible URL". That address is a key: never commit it, and delete the file after.
