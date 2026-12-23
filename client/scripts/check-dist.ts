/**
 * Run at the end of `npm run build` (so on CI too). The web door (nginx.conf.template, and server/src/http/app.ts) lets a browser keep any file under
 * /app/assets/ whose name carries a content hash (name-XXXXXXXX.ext) for a year, without asking again. That is only safe if:
 *   - every stylesheet, script and font of the build has such a name (a new version then has a new name), and
 *   - no file copied from public/ LOOKS hashed while it is not (it would be kept for a year under a name that never changes).
 * It also checks that index.html no longer links the old unhashed theme files (they used to sit in public/assets/css and public/vendor).
 *   npx tsx scripts/check-dist.ts [dist folder, default dist]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const dist = process.argv[2] ?? 'dist';
const HASHED = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
const MUST_BE_HASHED = /\.(css|js|mjs|woff2?|ttf|otf|eot)$/i;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const problems: string[] = [];
const fromPublic = new Set(files('public').map((f) => relative('public', f).split(sep).join('/')));

for (const file of files(join(dist, 'assets'))) {
  const rel = relative(dist, file).split(sep).join('/');
  if (fromPublic.has(rel)) {
    if (HASHED.test(rel)) problems.push(`${rel}: copied from public/ but named like a hashed file - it would be cached for a year; rename it`);
  } else if (MUST_BE_HASHED.test(rel) && !HASHED.test(rel)) {
    problems.push(`${rel}: a build file without a content hash under assets/ - it would be cached for a year under a name that does not change`);
  }
}

const index = readFileSync(join(dist, 'index.html'), 'utf8');
for (const old of ['/app/assets/css/', '/app/vendor/']) if (index.includes(old)) problems.push(`index.html still links ${old}... (unhashed theme files; import them from src/main.tsx instead)`);

if (problems.length) {
  console.error(`check-dist: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('check-dist: ok - every build file under assets/ is content-hashed');
