// Copies non-TypeScript assets (SQL migrations, etc.) from src/ to dist/ after `tsc`,
// keeping the same relative paths so runtime lookups work in both trees.
import { copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';

const ASSET_EXTENSIONS = new Set(['.sql']);

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      walk(path);
    } else if (ASSET_EXTENSIONS.has(extname(entry))) {
      const target = join('dist', relative('src', path));
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(path, target);
    }
  }
}

walk('src');
