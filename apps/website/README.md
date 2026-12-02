# The website

Astro, React, Tailwind, GSAP, Lenis and Barba. What it is meant to be is in [direction.md](direction.md).

```bash
npm run site           # work on it
npm run site:build     # check and build into apps/website/dist
```

It is built for `https://phantom-con-artist.github.io/Tundra-Notebook/`. Set `SITE_URL` and `BASE_PATH` (for example `/`) to serve it elsewhere.

Pages are in `src/pages`, the documentation in `src/content/docs`, the questions in `src/data/faq.ts`, the ice in `src/scripts/ice.ts`.

## Pictures and film

Every picture is the real app, in a home that is nobody's, with public data really run:

```bash
npm i --no-save playwright && npm run build
apps/website/scripts/shots.sh <work folder>     # AGENT=1 also runs a real agent, with your account
```

It needs `bwrap` and `uv`. Put the pictures in `src/assets/shots`, the cut-outs for the film in `apps/promo/public/art`, and make the film with `npm run film` (it wants a GPU).
