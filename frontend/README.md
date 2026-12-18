# TireSwap Frontend

React + Vite app for the TireSwap UI.

## Getting Started

```bash
npm install
npm run dev
```

Then open the URL printed by Vite.

## Environment Variables

Create a `.env.local` file in `frontend/` with:

```bash
VITE_API_BASE_URL=http://localhost:8080
VITE_API_TOKEN=replace-me
```

`.env.example` provides a starter template.

`VITE_API_TOKEN` is a public client token created against the backend database (`cd backend && cargo run -- --create-token web`). Vite inlines it into the bundle at build time, so set it in the environment for production builds too (`VITE_API_TOKEN=... npm run build`); without it the app sends no `Authorization` header and `/api/*` requests return 401.

### Static data mode (GitHub Pages)

- `VITE_DATA_MODE` - `api` calls the Rust backend; `static` reads the precomputed JSON bundle from `public/data/` (see the root README). Defaults to `api` when `VITE_API_BASE_URL` is set, otherwise `static`.
- `VITE_BASE_PATH` - URL base for the build, e.g. `/tireswap/` for a GitHub Pages project site. Defaults to `/`.

In static mode no token or backend is needed: search runs against `data/locations.json` in the browser and results are fetched from `data/r/<id>.json`. Generate the bundle with `make static-data` from the repository root. `npm run build` also copies `index.html` to `404.html` so deep links such as `/results` work on GitHub Pages.

## Scripts

- `npm run dev` - start the dev server
- `npm run typecheck` - run TypeScript checks
- `npm run build` - production build
- `npm run preview` - preview the production build
- `npm run lint` - run ESLint
- `npm run format` - run Prettier
