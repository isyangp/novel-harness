import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface ArtifactGroupSpec {
  dir: string;
  extensions: Set<string>;
}

const FINGERPRINT_GROUPS: ArtifactGroupSpec[] = [
  { dir: 'packages/contracts/dist', extensions: new Set(['.js', '.mjs', '.cjs', '.json']) },
  { dir: 'packages/canon/dist', extensions: new Set(['.js', '.mjs', '.cjs', '.json']) },
  { dir: 'packages/kernel/dist', extensions: new Set(['.js', '.mjs', '.cjs', '.json']) },
  { dir: 'packages/crew/dist', extensions: new Set(['.js', '.mjs', '.cjs', '.json']) },
  { dir: 'apps/server/dist', extensions: new Set(['.js', '.mjs', '.cjs', '.json']) },
  {
    dir: 'apps/web/dist',
    extensions: new Set([
      '.html',
      '.js',
      '.mjs',
      '.cjs',
      '.css',
      '.svg',
      '.png',
      '.jpg',
      '.jpeg',
      '.webp',
      '.ico',
      '.woff',
      '.woff2',
      '.json',
    ]),
  },
];

function walkGroupFiles(
  absDir: string,
  rootDir: string,
  extensions: Set<string>,
  out: string[],
): void {
  if (!fs.existsSync(absDir)) return;
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    const full = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      walkGroupFiles(full, rootDir, extensions, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.d.ts') || entry.name.endsWith('.map')) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!extensions.has(ext)) continue;
    const relPosix = path.relative(rootDir, full).split(path.sep).join('/');
    out.push(relPosix);
  }
}

export function collectBuildFingerprintFiles(rootDir: string): {
  files: string[];
  missingGroups: string[];
} {
  const resolvedRoot = path.resolve(rootDir);
  const files: string[] = [];
  const missingGroups: string[] = [];

  for (const group of FINGERPRINT_GROUPS) {
    const absDir = path.join(resolvedRoot, group.dir);
    const groupFiles: string[] = [];
    walkGroupFiles(absDir, resolvedRoot, group.extensions, groupFiles);
    if (groupFiles.length === 0) {
      missingGroups.push(group.dir);
    } else {
      files.push(...groupFiles);
    }
  }

  files.sort();
  return { files, missingGroups };
}

export function computeBuildFingerprint(rootDir: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const { files, missingGroups } = collectBuildFingerprintFiles(resolvedRoot);
  const hash = crypto.createHash('sha256');

  for (const missing of missingGroups.sort()) {
    hash.update(missing);
    hash.update('\0__MISSING__\0');
  }

  for (const relPosix of files) {
    const full = path.join(resolvedRoot, ...relPosix.split('/'));
    hash.update(relPosix);
    hash.update('\0');
    hash.update(fs.readFileSync(full));
    hash.update('\0');
  }

  return hash.digest('hex').slice(0, 16);
}
