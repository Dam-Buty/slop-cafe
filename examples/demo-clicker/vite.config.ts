import { defineConfig } from 'vite';

/**
 * slop-cafe serves each build from `/play/:slug/b/:hash/`: `base: './'` keeps every asset path
 * relative, so the build works from any sub-path.
 *
 * With `npm run dev`, `/sdk.js` and `/api` are proxied to a slop-cafe backend: `SLOP_CAFE_URL`
 * (e.g. https://slop-cafe.lazone.at), or a local one on port 3000 by default.
 */
const backend = process.env.SLOP_CAFE_URL ?? 'http://localhost:3000';

export default defineConfig({
  base: './',
  server: {
    proxy: {
      '/sdk.js': { target: backend, changeOrigin: true },
      '/api': { target: backend, changeOrigin: true },
    },
  },
});
