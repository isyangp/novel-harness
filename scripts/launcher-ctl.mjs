#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WORKSPACE_DAG = [
  {
    name: 'packages/contracts',
    distDir: 'packages/contracts/dist',
    required: ['packages/contracts/dist/index.js', 'packages/contracts/dist/index.d.ts'],
    deps: [],
  },
  {
    name: 'packages/canon',
    distDir: 'packages/canon/dist',
    required: ['packages/canon/dist/index.js', 'packages/canon/dist/index.d.ts'],
    deps: ['packages/contracts'],
  },
  {
    name: 'packages/kernel',
    distDir: 'packages/kernel/dist',
    required: [
      'packages/kernel/dist/index.js',
      'packages/kernel/dist/buildFingerprint.js',
      'packages/kernel/dist/providers.js',
      'packages/kernel/dist/router.js',
    ],
    deps: ['packages/contracts', 'packages/canon'],
  },
  {
    name: 'packages/crew',
    distDir: 'packages/crew/dist',
    required: ['packages/crew/dist/index.js', 'packages/crew/dist/index.d.ts'],
    deps: ['packages/contracts', 'packages/canon', 'packages/kernel'],
  },
  {
    name: 'apps/server',
    distDir: 'apps/server/dist',
    required: ['apps/server/dist/index.js'],
    deps: ['packages/contracts', 'packages/canon', 'packages/kernel', 'packages/crew'],
  },
  {
    name: 'apps/web',
    distDir: 'apps/web/dist',
    required: ['apps/web/dist/index.html'],
    deps: ['packages/contracts'],
  },
];

async function loadComputeBuildFingerprint(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const localKernelPath = path.join(resolvedRoot, 'packages/kernel/dist/buildFingerprint.js');
  const fallbackKernelPath = fileURLToPath(
    new URL('../packages/kernel/dist/buildFingerprint.js', import.meta.url),
  );
  const targetPath = fs.existsSync(localKernelPath) ? localKernelPath : fallbackKernelPath;
  if (!fs.existsSync(targetPath)) {
    throw new Error(`缺少共享指纹模块：${targetPath}，请先执行 npm run build`);
  }
  const mod = await import(pathToFileURL(targetPath).href);
  if (typeof mod.computeBuildFingerprint !== 'function') {
    throw new Error(`共享指纹模块未导出 computeBuildFingerprint：${targetPath}`);
  }
  return mod.computeBuildFingerprint;
}

export async function computeBuildFingerprint(rootDir) {
  const fn = await loadComputeBuildFingerprint(rootDir);
  return fn(path.resolve(rootDir));
}

function collectFilesRecursive(dirPath, rootDir, out, options = {}) {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    if (options.skipDist && entry.name === 'dist') {
      continue;
    }
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(full, rootDir, out, options);
    } else if (entry.isFile()) {
      if (options.skipMap && entry.name.endsWith('.map')) continue;
      out.push({ full, rel: path.relative(rootDir, full).split(path.sep).join('/') });
    }
  }
}

export function checkNeedsBuild(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const rootPkg = path.join(resolvedRoot, 'package.json');
  const rootPkgMtime = fs.existsSync(rootPkg) ? fs.statSync(rootPkg).mtimeMs : -1;

  const distLatestByWs = new Map();

  for (const ws of WORKSPACE_DAG) {
    let oldestDistMtime = Infinity;
    let oldestDistRel = '';
    let newestDistMtime = -1;
    let newestDistRel = '';

    for (const rel of ws.required) {
      const full = path.join(resolvedRoot, ...rel.split('/'));
      if (!fs.existsSync(full)) {
        return { needsBuild: true, reason: `MISSING_DIST:${rel}` };
      }
      const stat = fs.statSync(full);
      if (stat.mtimeMs < oldestDistMtime) {
        oldestDistMtime = stat.mtimeMs;
        oldestDistRel = rel;
      }
      if (stat.mtimeMs > newestDistMtime) {
        newestDistMtime = stat.mtimeMs;
        newestDistRel = rel;
      }
    }

    const distFiles = [];
    collectFilesRecursive(
      path.join(resolvedRoot, ...ws.distDir.split('/')),
      resolvedRoot,
      distFiles,
      { skipMap: true },
    );
    for (const df of distFiles) {
      const stat = fs.statSync(df.full);
      if (stat.mtimeMs < oldestDistMtime) {
        oldestDistMtime = stat.mtimeMs;
        oldestDistRel = df.rel;
      }
      if (stat.mtimeMs > newestDistMtime) {
        newestDistMtime = stat.mtimeMs;
        newestDistRel = df.rel;
      }
    }

    distLatestByWs.set(ws.name, { mtimeMs: newestDistMtime, rel: newestDistRel });

    const inputFiles = [];
    if (rootPkgMtime >= 0) {
      inputFiles.push({ full: rootPkg, rel: 'package.json', mtimeMs: rootPkgMtime });
    }
    const wsRoot = path.join(resolvedRoot, ...ws.name.split('/'));
    const srcFiles = [];
    collectFilesRecursive(path.join(wsRoot, 'src'), resolvedRoot, srcFiles, { skipDist: true });
    for (const cfgName of ['package.json', 'tsconfig.json', 'index.html', 'vite.config.ts']) {
      const cfgPath = path.join(wsRoot, cfgName);
      if (fs.existsSync(cfgPath) && fs.statSync(cfgPath).isFile()) {
        srcFiles.push({
          full: cfgPath,
          rel: path.relative(resolvedRoot, cfgPath).split(path.sep).join('/'),
        });
      }
    }
    for (const sf of srcFiles) {
      inputFiles.push({ ...sf, mtimeMs: fs.statSync(sf.full).mtimeMs });
    }

    for (const depName of ws.deps) {
      const depLatest = distLatestByWs.get(depName);
      if (depLatest && depLatest.mtimeMs >= 0) {
        inputFiles.push({
          full: path.join(resolvedRoot, ...depLatest.rel.split('/')),
          rel: depLatest.rel,
          mtimeMs: depLatest.mtimeMs,
        });
      }
    }

    let newestInputMtime = -1;
    let newestInputRel = '';
    for (const inp of inputFiles) {
      if (inp.mtimeMs > newestInputMtime) {
        newestInputMtime = inp.mtimeMs;
        newestInputRel = inp.rel;
      }
    }

    if (newestInputMtime > oldestDistMtime) {
      return {
        needsBuild: true,
        reason: `STALE_DIST:${newestInputRel} > ${oldestDistRel}`,
      };
    }
  }

  return { needsBuild: false, reason: 'UP_TO_DATE' };
}

function fetchHealth(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: Number(port),
        path: '/api/health',
        timeout: timeoutMs,
        agent: false,
        headers: { Connection: 'close' },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode !== 200) {
            resolve({ kind: 'http_non_200', statusCode: res.statusCode, raw });
            return;
          }
          try {
            const json = JSON.parse(raw);
            resolve({ kind: 'ok', json });
          } catch {
            resolve({ kind: 'non_json', raw });
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });

    req.on('error', (err) => {
      const code = err && typeof err === 'object' ? err.code : undefined;
      if (code === 'ECONNREFUSED') {
        resolve({ kind: 'free' });
      } else {
        resolve({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });
  });
}

function canonicalPath(targetPath) {
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync(abs);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs));
    } catch {
      return abs;
    }
  }
}

export async function probePort(rootDir, port, dbPath) {
  const resolvedRoot = canonicalPath(rootDir);
  const resolvedDb = dbPath === ':memory:' ? ':memory:' : canonicalPath(dbPath);
  const expectedFingerprint = await computeBuildFingerprint(resolvedRoot);

  const probe = await fetchHealth(port, 1500);
  if (probe.kind === 'free') {
    return { state: 'free', pid: '', reason: 'port_free' };
  }

  if (probe.kind !== 'ok') {
    return { state: 'foreign_process', pid: '', reason: probe.kind };
  }

  const data = probe.json;
  if (!data || data.ok !== true || data.app !== 'storycrew-novel-harness') {
    return { state: 'foreign_process', pid: '', reason: 'not_storycrew_health' };
  }

  const remoteRoot = typeof data.rootDir === 'string' ? canonicalPath(data.rootDir) : '';
  if (remoteRoot !== resolvedRoot) {
    return {
      state: 'foreign_process',
      pid: String(data.pid ?? ''),
      reason: 'different_root_dir',
    };
  }

  const remoteDb =
    typeof data.dbPath === 'string' && data.dbPath !== ':memory:'
      ? canonicalPath(data.dbPath)
      : String(data.dbPath || '');
  if (remoteDb !== resolvedDb) {
    return {
      state: 'different_db',
      pid: String(data.pid ?? ''),
      reason: `db_mismatch:${remoteDb}!=${resolvedDb}`,
    };
  }

  const remoteFp = String(data.buildFingerprint || '');
  if (remoteFp === expectedFingerprint) {
    return {
      state: 'same_version',
      pid: String(data.pid ?? ''),
      reason: 'matched',
    };
  }

  return {
    state: 'stale_storycrew',
    pid: String(data.pid ?? ''),
    reason: `fingerprint_mismatch:${remoteFp}!=${expectedFingerprint}`,
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && typeof err === 'object' && err.code === 'EPERM';
  }
}

export async function waitReady(rootDir, port, childPid, expectedFingerprint, timeoutMs = 15000) {
  const resolvedRoot = canonicalPath(rootDir);
  const deadline = Date.now() + Number(timeoutMs);

  while (Date.now() < deadline) {
    if (!isPidAlive(Number(childPid))) {
      return { ready: false, code: 2, reason: 'child_exited' };
    }
    const probe = await fetchHealth(port, 1000);
    if (probe.kind === 'ok' && probe.json) {
      const data = probe.json;
      const remoteRoot = typeof data.rootDir === 'string' ? canonicalPath(data.rootDir) : '';
      if (
        data.ok === true &&
        data.app === 'storycrew-novel-harness' &&
        Number(data.pid) === Number(childPid) &&
        String(data.buildFingerprint || '') === expectedFingerprint &&
        remoteRoot === resolvedRoot
      ) {
        return { ready: true, code: 0, reason: 'ready' };
      }
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  return { ready: false, code: 1, reason: 'timeout' };
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (cmd === 'needs-build') {
    const rootDir = args[1] || process.cwd();
    const res = checkNeedsBuild(rootDir);
    console.log(res.reason);
    process.exit(res.needsBuild ? 10 : 0);
  }

  if (cmd === 'fingerprint') {
    const rootDir = args[1] || process.cwd();
    const fp = await computeBuildFingerprint(path.resolve(rootDir));
    console.log(fp);
    process.exit(0);
  }

  if (cmd === 'probe-port') {
    const rootDir = args[1] || process.cwd();
    const port = Number(args[2] || 3480);
    const dbPath = args[3] || path.resolve(rootDir, 'data/novel-harness.db');
    const kvMode = args.includes('--kv');
    const res = await probePort(rootDir, port, dbPath);
    if (kvMode) {
      console.log(`PROBE_STATE=${res.state}`);
      console.log(`PROBE_PID=${res.pid}`);
      console.log(`PROBE_REASON=${res.reason}`);
    } else {
      console.log(JSON.stringify(res));
    }
    process.exit(0);
  }

  if (cmd === 'wait-ready') {
    const rootDir = args[1] || process.cwd();
    const port = Number(args[2] || 3480);
    const childPid = Number(args[3]);
    const expectedFp = args[4] || '';
    const timeoutMs = Number(args[5] || 15000);
    const res = await waitReady(rootDir, port, childPid, expectedFp, timeoutMs);
    if (!res.ready) {
      console.error(res.reason);
    }
    process.exit(res.code);
  }

  console.error('Usage: launcher-ctl.mjs <needs-build|fingerprint|probe-port|wait-ready> ...');
  process.exit(1);
}

const isCli = (() => {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(path.resolve(fileURLToPath(import.meta.url)))
    );
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
})();
if (isCli) {
  void main();
}
