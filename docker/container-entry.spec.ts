import { existsSync, readFileSync } from 'fs';
import { join, posix } from 'path';

/**
 * The app image (`Dockerfile`) starts whichever service `SERVICE_NAME` names,
 * by running a compiled entry file under `dist/`. These checks tie that path to
 * where `nest build` actually writes each service, so the containers in
 * `docker-compose.yml` do not exit at start-up with "Cannot find module".
 */

const repoRoot = join(__dirname, '..');
const read = (file: string): string => readFileSync(join(repoRoot, file), 'utf8');

/** The `node <path>` the Dockerfile's CMD runs, with `${SERVICE_NAME}` left in. */
function entryTemplate(): string {
  const cmd = read('Dockerfile')
    .split('\n')
    .find((line) => line.startsWith('CMD '));
  const match = cmd?.match(/exec node (\S+?\.js)/);
  if (!match) throw new Error('no "exec node <file>.js" found in the Dockerfile CMD');
  return match[1];
}

/** Every SERVICE_NAME that docker-compose.yml starts the app image with. */
function composeServiceNames(): string[] {
  return [...read('docker-compose.yml').matchAll(/^\s+SERVICE_NAME:\s*(\S+)\s*$/gm)].map(
    (m) => m[1],
  );
}

/**
 * Where `nest build <name>` puts the compiled `services/<name>/src/main.ts`: the
 * project's tsconfig outDir, with the source path kept under it, since the
 * services import `libs/` and so the compiled root is the repository root.
 */
function builtEntry(name: string): string {
  const tsconfig = JSON.parse(read(`services/${name}/tsconfig.app.json`)) as {
    compilerOptions: { outDir: string };
  };
  const outDir = posix.normalize(posix.join('services', name, tsconfig.compilerOptions.outDir));
  return posix.join(outDir, 'services', name, 'src', 'main.js');
}

describe('container entry point', () => {
  const names = composeServiceNames();
  const template = entryTemplate();
  const entryFor = (name: string): string => template.split('${SERVICE_NAME}').join(name);

  it('docker-compose.yml starts all eight services from the app image', () => {
    expect([...names].sort()).toEqual([
      'coordinator',
      'gateway',
      'inventory',
      'ledger',
      'notifier',
      'payments',
      'reconciler',
      'supplier',
    ]);
  });

  it.each(names)('the Dockerfile CMD runs the file nest build writes for %s', (name) => {
    expect(existsSync(join(repoRoot, 'services', name, 'src', 'main.ts'))).toBe(true);
    expect(entryFor(name)).toBe(builtEntry(name));
  });

  // CI runs `npm run build` before `npm test`, so there this also checks the
  // real build output. Without a build (a fresh clone) it is skipped.
  const built = names.length > 0 && existsSync(join(repoRoot, 'dist', 'services'));
  (built ? it.each(names) : it.skip.each(names))('the built entry file exists for %s', (name) => {
    expect(existsSync(join(repoRoot, entryFor(name)))).toBe(true);
  });
});
