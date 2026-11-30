import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { computeBuildFingerprint } from '@novel-harness/kernel';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const LAUNCHER_SCRIPT = path.join(REPO_ROOT, '启动私享剧场.command');
const CTL_SCRIPT = path.join(REPO_ROOT, 'scripts/launcher-ctl.mjs');

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    try {
      await fn();
    } catch {
      // Ignore cleanup errors
    }
  }
});

function createSpacedTempDir(label = 'nh launcher space test'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${label} `));
  cleanupFns.push(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function createFakeOpenScript(dir: string): { scriptPath: string; logFile: string } {
  const scriptPath = path.join(dir, 'mock open tool.sh');
  const logFile = path.join(dir, 'opened urls.log');
  fs.writeFileSync(
    scriptPath,
    `#!/bin/bash\nprintf '%s\\n' "$1" >> "${logFile}"\n`,
    { mode: 0o755 },
  );
  return { scriptPath, logFile };
}

function readOpenedUrls(logFile: string): string[] {
  if (!fs.existsSync(logFile)) return [];
  return fs
    .readFileSync(logFile, 'utf8')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'EPERM');
  }
}

async function waitUntil(
  cond: () => Promise<boolean> | boolean,
  timeoutMs = 10_000,
  stepMs = 100,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

async function fetchJson(port: number, urlPath: string): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        agent: false,
        headers: { Connection: 'close' },
        timeout: 1500,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            resolve({ status: res.statusCode ?? 0, data: JSON.parse(text) });
          } catch {
            resolve({ status: res.statusCode ?? 0, data: text });
          }
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}

function runCommandAsync(
  cmd: string,
  args: string[],
  env: Record<string, string | undefined>,
  cwd = REPO_ROOT,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`runCommandAsync timed out: ${cmd} ${args.join(' ')}\nstdout=${stdout}\nstderr=${stderr}`));
    }, 20_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

function spawnDetachedTracked(
  cmd: string,
  args: string[],
  env: Record<string, string | undefined>,
  cwd = REPO_ROOT,
): { child: ChildProcess; stdout: () => string; stderr: () => string } {
  let out = '';
  let err = '';
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (d) => {
    out += d.toString('utf8');
  });
  child.stderr?.on('data', (d) => {
    err += d.toString('utf8');
  });
  cleanupFns.push(async () => {
    if (child.exitCode === null && child.pid) {
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch {
        // ignore
      }
      await waitUntil(() => child.exitCode !== null, 5000, 80).catch(() => {
        if (child.pid) {
          try {
            process.kill(child.pid, 'SIGKILL');
          } catch {
            // ignore
          }
        }
      });
    }
  });
  return {
    child,
    stdout: () => out,
    stderr: () => err,
  };
}

function setupIsolatedRepoCopy(tmpRoot: string): void {
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(tmpRoot, 'package.json'));
  fs.copyFileSync(LAUNCHER_SCRIPT, path.join(tmpRoot, '启动私享剧场.command'));
  fs.chmodSync(path.join(tmpRoot, '启动私享剧场.command'), 0o755);

  fs.mkdirSync(path.join(tmpRoot, 'scripts'), { recursive: true });
  fs.copyFileSync(CTL_SCRIPT, path.join(tmpRoot, 'scripts/launcher-ctl.mjs'));
  fs.chmodSync(path.join(tmpRoot, 'scripts/launcher-ctl.mjs'), 0o755);

  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(tmpRoot, 'node_modules'));
  fs.mkdirSync(path.join(tmpRoot, '.runtime'), { recursive: true });
  fs.symlinkSync(path.join(REPO_ROOT, '.runtime/node'), path.join(tmpRoot, '.runtime/node'));

  const workspaces = [
    'packages/contracts',
    'packages/canon',
    'packages/kernel',
    'packages/crew',
    'apps/server',
    'apps/web',
  ];

  const baseTime = new Date(Date.now() - 20_000);
  const srcTime = new Date(Date.now() - 20_000);
  const distTime = new Date(Date.now() - 10_000);

  for (const ws of workspaces) {
    const srcWs = path.join(REPO_ROOT, ws);
    const dstWs = path.join(tmpRoot, ws);
    fs.mkdirSync(path.join(dstWs, 'src'), { recursive: true });
    fs.copyFileSync(path.join(srcWs, 'package.json'), path.join(dstWs, 'package.json'));
    if (fs.existsSync(path.join(srcWs, 'tsconfig.json'))) {
      const dstTsconfig = path.join(dstWs, 'tsconfig.json');
      fs.copyFileSync(path.join(srcWs, 'tsconfig.json'), dstTsconfig);
      fs.utimesSync(dstTsconfig, srcTime, srcTime);
    }
    const stubSrc = path.join(dstWs, 'src/stub.ts');
    fs.writeFileSync(stubSrc, '// stub source\n');
    fs.utimesSync(stubSrc, srcTime, srcTime);
    fs.utimesSync(path.join(dstWs, 'package.json'), srcTime, srcTime);

    fs.cpSync(path.join(srcWs, 'dist'), path.join(dstWs, 'dist'), { recursive: true });
    const touchDistRecursive = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) touchDistRecursive(full);
        else fs.utimesSync(full, distTime, distTime);
      }
    };
    touchDistRecursive(path.join(dstWs, 'dist'));
  }
  fs.utimesSync(path.join(tmpRoot, 'package.json'), baseTime, baseTime);
}

describe('L2 v3.0 启动交付脚本与全产物指纹隔离回归（绝不触碰真实书库与 3480 端口）', () => {
  it('1. 服务端与 launcher-ctl 共用全产物指纹算法，且子目录产物变动必变', async () => {
    const nodeBin = path.join(REPO_ROOT, '.runtime/node/bin/node');
    const cliFp = await runCommandAsync(nodeBin, [CTL_SCRIPT, 'fingerprint', REPO_ROOT], {});
    expect(cliFp.status).toBe(0);
    const expectedRepoFp = computeBuildFingerprint(REPO_ROOT);
    expect(cliFp.stdout.trim()).toBe(expectedRepoFp);
    expect(expectedRepoFp).toMatch(/^[0-9a-f]{16}$/);

    // 在带空格临时隔离目录下验证：单独改 crew/dist/harness、canon/dist/store、web/dist/assets 均改变指纹
    const tmpRoot = createSpacedTempDir('nh fp copy');
    setupIsolatedRepoCopy(tmpRoot);
    const fp0 = computeBuildFingerprint(tmpRoot);
    expect(fp0).toBe(expectedRepoFp);

    const crewHarnessFile = path.join(tmpRoot, 'packages/crew/dist/harness/contextAssembler.js');
    fs.appendFileSync(crewHarnessFile, '\n// harness touch 1\n');
    const fp1 = computeBuildFingerprint(tmpRoot);
    expect(fp1).not.toBe(fp0);

    const canonStoreFile = path.join(tmpRoot, 'packages/canon/dist/store.js');
    fs.appendFileSync(canonStoreFile, '\n// canon store touch 2\n');
    const fp2 = computeBuildFingerprint(tmpRoot);
    expect(fp2).not.toBe(fp1);

    const webAssetFile = path.join(tmpRoot, 'apps/web/dist/assets/extra-chunk.js');
    fs.mkdirSync(path.dirname(webAssetFile), { recursive: true });
    fs.writeFileSync(webAssetFile, 'console.log("updated web asset");\n');
    const fp3 = computeBuildFingerprint(tmpRoot);
    expect(fp3).not.toBe(fp2);
  });

  it('2. 源码更新走 Bash 3.2 自动重建分支（含第 55 行花括号修复与空格路径）实跑通过', async () => {
    const tmpRoot = createSpacedTempDir('nh auto rebuild');
    setupIsolatedRepoCopy(tmpRoot);

    const nodeBin = path.join(REPO_ROOT, '.runtime/node/bin/node');
    // 确认初始状态 UP_TO_DATE
    const initialCheck = await runCommandAsync(nodeBin, [path.join(tmpRoot, 'scripts/launcher-ctl.mjs'), 'needs-build', tmpRoot], {});
    expect(initialCheck.stdout.trim()).toBe('UP_TO_DATE');
    expect(initialCheck.status).toBe(0);

    // 令源码比 dist 新，触发 exit 10
    const touchedSrc = path.join(tmpRoot, 'packages/crew/src/stub.ts');
    const future = new Date(Date.now() + 5000);
    fs.writeFileSync(touchedSrc, '// updated source\n');
    fs.utimesSync(touchedSrc, future, future);

    const staleCheck = await runCommandAsync(nodeBin, [path.join(tmpRoot, 'scripts/launcher-ctl.mjs'), 'needs-build', tmpRoot], {});
    expect(staleCheck.status).toBe(10);
    expect(staleCheck.stdout).toContain('STALE_DIST:');

    // 构造构建脚本：刷新 crew 与下游 dist 并打重建标记
    const rebuildMarker = path.join(tmpRoot, 'rebuilt.marker');
    const buildHelper = path.join(tmpRoot, 'mock rebuild.mjs');
    fs.writeFileSync(
      buildHelper,
      `import fs from 'node:fs';
import path from 'node:path';
const root = ${JSON.stringify(tmpRoot)};
const now = new Date(Date.now() + 10_000);
fs.appendFileSync(path.join(root, 'packages/crew/dist/harness/contextAssembler.js'), '\\n// rebuilt\\n');
for (const dir of ['packages/crew/dist', 'apps/server/dist']) {
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else fs.utimesSync(f, now, now);
    }
  };
  walk(path.join(root, dir));
}
fs.writeFileSync(${JSON.stringify(rebuildMarker)}, 'ok');
`,
    );

    const port = await getFreePort();
    const tmpDb = path.join(tmpRoot, 'isolated db.sqlite');
    const runtimeDir = path.join(tmpRoot, 'runtime pids');
    const { scriptPath: openCmd, logFile } = createFakeOpenScript(tmpRoot);

    const oldFp = computeBuildFingerprint(tmpRoot);
    const proc = spawnDetachedTracked(
      '/bin/bash',
      [path.join(tmpRoot, '启动私享剧场.command')],
      {
        PORT: String(port),
        NOVEL_HARNESS_DB: tmpDb,
        NOVEL_HARNESS_RUNTIME_DIR: runtimeDir,
        NOVEL_HARNESS_OPEN_CMD: openCmd,
        NOVEL_HARNESS_BUILD_CMD: `"${nodeBin}" "${buildHelper}"`,
        // 故意不设 SKIP_BUILD 也不设 FORCE_BUILD，实测第 55 行自动重建路径
      },
      tmpRoot,
    );

    await waitUntil(() => {
      if (proc.child.exitCode !== null) {
        throw new Error(
          `proc exited early (${proc.child.exitCode}): stdout=${proc.stdout()} stderr=${proc.stderr()}`,
        );
      }
      return readOpenedUrls(logFile).length >= 1;
    }, 15_000);
    expect(proc.stderr()).not.toContain('unbound variable');
    expect(proc.stdout()).toContain('检测到源码更新或构建产物缺失（STALE_DIST:');
    expect(proc.stdout()).toContain('构建产物已刷新');
    expect(fs.existsSync(rebuildMarker)).toBe(true);
    expect(readOpenedUrls(logFile)).toEqual([`http://127.0.0.1:${port}`]);

    const newFp = computeBuildFingerprint(tmpRoot);
    expect(newFp).not.toBe(oldFp);

    const health = await fetchJson(port, '/api/health');
    expect(health.status).toBe(200);
    expect(health.data.buildFingerprint).toBe(newFp);
    expect(fs.realpathSync(health.data.dbPath)).toBe(fs.realpathSync(path.resolve(tmpDb)));

    // 发送 SIGTERM 验证干净清理进程与 PID 文件
    proc.child.kill('SIGTERM');
    await waitUntil(() => proc.child.exitCode !== null, 6000);
    expect(fs.existsSync(path.join(runtimeDir, `server-${port}.pid`))).toBe(false);
  });

  it('3. 构建失败时可靠报错退出，绝不启动过期旧版也不打开浏览器', async () => {
    const tmpDir = createSpacedTempDir('nh build fail');
    const port = await getFreePort();
    const { scriptPath: openCmd, logFile } = createFakeOpenScript(tmpDir);

    const res = await runCommandAsync('/bin/bash', [LAUNCHER_SCRIPT], {
      PORT: String(port),
      NOVEL_HARNESS_DB: path.join(tmpDir, 'fail.db'),
      NOVEL_HARNESS_RUNTIME_DIR: path.join(tmpDir, 'runtime'),
      NOVEL_HARNESS_OPEN_CMD: openCmd,
      NOVEL_HARNESS_FORCE_BUILD: '1',
      NOVEL_HARNESS_BUILD_CMD: 'echo "simulated tsc compile error" >&2; exit 2',
    });

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('simulated tsc compile error');
    expect(res.stderr).toContain('构建失败');
    expect(readOpenedUrls(logFile)).toEqual([]);

    // 确认端口未被拉起服务
    const nodeBin = path.join(REPO_ROOT, '.runtime/node/bin/node');
    const probe = await runCommandAsync(nodeBin, [CTL_SCRIPT, 'probe-port', REPO_ROOT, String(port), path.join(tmpDir, 'fail.db')], {});
    expect(JSON.parse(probe.stdout).state).toBe('free');
  });

  it('4. 真实仓库启动脚本（含空格路径）冷启动 + 同版本重复启动复用 + SIGTERM 优雅退出', async () => {
    const tmpDir = createSpacedTempDir('nh real launch');
    const port = await getFreePort();
    const tmpDb = path.join(tmpDir, 'story test.db');
    const runtimeDir = path.join(tmpDir, 'pid dir');
    const { scriptPath: openCmd, logFile } = createFakeOpenScript(tmpDir);

    const proc1 = spawnDetachedTracked('/bin/bash', [LAUNCHER_SCRIPT], {
      PORT: String(port),
      NOVEL_HARNESS_DB: tmpDb,
      NOVEL_HARNESS_RUNTIME_DIR: runtimeDir,
      NOVEL_HARNESS_OPEN_CMD: openCmd,
      NOVEL_HARNESS_SKIP_BUILD: '1',
    });

    await waitUntil(() => readOpenedUrls(logFile).length >= 1, 12_000);
    expect(readOpenedUrls(logFile)).toEqual([`http://127.0.0.1:${port}`]);

    const h1 = await fetchJson(port, '/api/health');
    expect(h1.status).toBe(200);
    expect(h1.data.buildFingerprint).toBe(computeBuildFingerprint(REPO_ROOT));
    expect(fs.realpathSync(h1.data.dbPath)).toBe(fs.realpathSync(path.resolve(tmpDb)));
    const serverPid = Number(h1.data.pid);
    expect(serverPid).toBeGreaterThan(1);

    const pidFile = path.join(runtimeDir, `server-${port}.pid`);
    expect(fs.existsSync(pidFile)).toBe(true);
    expect(Number(fs.readFileSync(pidFile, 'utf8').trim())).toBe(serverPid);

    // 同版本同库同端口重复启动 -> 复用原进程并再次打开同一 URL
    const proc2 = await runCommandAsync('/bin/bash', [LAUNCHER_SCRIPT], {
      PORT: String(port),
      NOVEL_HARNESS_DB: tmpDb,
      NOVEL_HARNESS_RUNTIME_DIR: runtimeDir,
      NOVEL_HARNESS_OPEN_CMD: openCmd,
      NOVEL_HARNESS_SKIP_BUILD: '1',
    });
    expect(proc2.status).toBe(0);
    expect(proc2.stdout).toContain('直接打开');
    expect(readOpenedUrls(logFile)).toEqual([
      `http://127.0.0.1:${port}`,
      `http://127.0.0.1:${port}`,
    ]);

    const h2 = await fetchJson(port, '/api/health');
    expect(h2.data.pid).toBe(serverPid);

    // SIGTERM 清理
    proc1.child.kill('SIGTERM');
    await waitUntil(() => proc1.child.exitCode !== null && !isPidAlive(serverPid), 6000);
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it('5. 不同数据库的本目录实例明确拒绝且绝不终止用户正在运行的书库', async () => {
    const tmpDir = createSpacedTempDir('nh diff db');
    const port = await getFreePort();
    const dbA = path.join(tmpDir, 'user book A.db');
    const dbB = path.join(tmpDir, 'other book B.db');
    const { scriptPath: openCmd, logFile } = createFakeOpenScript(tmpDir);

    const nodeBin = path.join(REPO_ROOT, '.runtime/node/bin/node');
    const serverA = spawnDetachedTracked(nodeBin, [path.join(REPO_ROOT, 'apps/server/dist/index.js')], {
      PORT: String(port),
      NOVEL_HARNESS_DB: dbA,
    });

    await waitUntil(async () => {
      try {
        const h = await fetchJson(port, '/api/health');
        return h.status === 200 && h.data.ok === true;
      } catch {
        return false;
      }
    }, 10_000);

    const hBefore = await fetchJson(port, '/api/health');
    const pidA = Number(hBefore.data.pid);

    // 尝试同端口启动不同数据库 B -> 必须明确拒绝且不得杀掉 pidA
    const launchB = await runCommandAsync('/bin/bash', [LAUNCHER_SCRIPT], {
      PORT: String(port),
      NOVEL_HARNESS_DB: dbB,
      NOVEL_HARNESS_RUNTIME_DIR: path.join(tmpDir, 'runtime'),
      NOVEL_HARNESS_OPEN_CMD: openCmd,
      NOVEL_HARNESS_SKIP_BUILD: '1',
    });

    expect(launchB.status).not.toBe(0);
    expect(launchB.stderr).toContain('其他书库实例');
    expect(launchB.stderr).toContain('拒绝终止');
    expect(readOpenedUrls(logFile)).toEqual([]);

    // 确认用户原书库 A 进程依旧存活且可服务
    expect(isPidAlive(pidA)).toBe(true);
    const hAfter = await fetchJson(port, '/api/health');
    expect(hAfter.status).toBe(200);
    expect(hAfter.data.pid).toBe(pidA);
    expect(hAfter.data.dbPath).toBe(path.resolve(dbA));
    expect(serverA.child.exitCode).toBeNull();
  });

  it('6. 同库旧产物（crew/dist/harness 单独变动）-> 安全识别、优雅停旧并启动新版', async () => {
    const tmpRoot = createSpacedTempDir('nh stale restart');
    setupIsolatedRepoCopy(tmpRoot);

    const port = await getFreePort();
    const tmpDb = path.join(tmpRoot, 'shared book.db');
    const runtimeDir = path.join(tmpRoot, 'runtime');
    const { scriptPath: openCmd, logFile } = createFakeOpenScript(tmpRoot);
    const nodeBin = path.join(REPO_ROOT, '.runtime/node/bin/node');

    // 先直接拉起隔离目录的旧实例
    const oldFp = computeBuildFingerprint(tmpRoot);
    const oldServer = spawnDetachedTracked(
      nodeBin,
      [path.join(tmpRoot, 'apps/server/dist/index.js')],
      { PORT: String(port), NOVEL_HARNESS_DB: tmpDb },
      tmpRoot,
    );

    await waitUntil(async () => {
      if (oldServer.child.exitCode !== null) {
        throw new Error(`oldServer exited early (${oldServer.child.exitCode}): ${oldServer.stderr()}`);
      }
      try {
        const h = await fetchJson(port, '/api/health');
        return h.status === 200 && h.data.buildFingerprint === oldFp;
      } catch {
        return false;
      }
    }, 10_000);
    const oldHealth = await fetchJson(port, '/api/health');
    const oldPid = Number(oldHealth.data.pid);

    // 模拟仅修改 crew/dist/harness 子模块 JS（验证全产物指纹会识别并触发安全重启）
    fs.appendFileSync(
      path.join(tmpRoot, 'packages/crew/dist/harness/contextAssembler.js'),
      '\n// updated harness module\n',
    );
    const newFp = computeBuildFingerprint(tmpRoot);
    expect(newFp).not.toBe(oldFp);

    const newProc = spawnDetachedTracked(
      '/bin/bash',
      [path.join(tmpRoot, '启动私享剧场.command')],
      {
        PORT: String(port),
        NOVEL_HARNESS_DB: tmpDb,
        NOVEL_HARNESS_RUNTIME_DIR: runtimeDir,
        NOVEL_HARNESS_OPEN_CMD: openCmd,
        NOVEL_HARNESS_SKIP_BUILD: '1',
      },
      tmpRoot,
    );

    await waitUntil(() => {
      if (newProc.child.exitCode !== null) {
        throw new Error(
          `newProc exited early (${newProc.child.exitCode}): stdout=${newProc.stdout()} stderr=${newProc.stderr()}`,
        );
      }
      return readOpenedUrls(logFile).length >= 1;
    }, 15_000);
    expect(isPidAlive(oldPid)).toBe(false);
    expect(oldServer.child.exitCode).not.toBeNull();

    const newHealth = await fetchJson(port, '/api/health');
    expect(newHealth.status).toBe(200);
    expect(newHealth.data.buildFingerprint).toBe(newFp);
    expect(Number(newHealth.data.pid)).not.toBe(oldPid);
    expect(newProc.stdout()).toContain('正在优雅停止后重启最新版');

    newProc.child.kill('SIGTERM');
    await waitUntil(() => newProc.child.exitCode !== null, 6000);
  });

  it('7. 无关端口占用不误杀、伪造旧 PID 不误杀无关进程，且保留默认书库路径', async () => {
    const tmpDir = createSpacedTempDir('nh safety');
    const { scriptPath: openCmd, logFile } = createFakeOpenScript(tmpDir);

    // 7a. 端口被无关 HTTP 服务占用 -> 拒绝冒充打开、不杀无关服务
    const foreignPort = await getFreePort();
    const foreignServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('foreign-service-ok');
    });
    await new Promise<void>((resolve) => foreignServer.listen(foreignPort, '127.0.0.1', resolve));
    cleanupFns.push(
      () =>
        new Promise<void>((resolve) => {
          foreignServer.closeAllConnections?.();
          foreignServer.close(() => resolve());
        }),
    );

    const foreignAttempt = await runCommandAsync('/bin/bash', [LAUNCHER_SCRIPT], {
      PORT: String(foreignPort),
      NOVEL_HARNESS_DB: path.join(tmpDir, 'x.db'),
      NOVEL_HARNESS_RUNTIME_DIR: path.join(tmpDir, 'runtime'),
      NOVEL_HARNESS_OPEN_CMD: openCmd,
      NOVEL_HARNESS_SKIP_BUILD: '1',
    });
    expect(foreignAttempt.status).not.toBe(0);
    expect(foreignAttempt.stderr).toContain('已被其他程序占用');
    expect(readOpenedUrls(logFile)).toEqual([]);

    const checkForeign = await fetchJson(foreignPort, '/');
    expect(checkForeign.status).toBe(200);
    expect(checkForeign.data).toBe('foreign-service-ok');

    // 7b. 伪造同 rootDir/同 dbPath/旧指纹 但 pid 指向无关 sleep 进程 -> ps 校验拦截绝不误杀
    const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
    cleanupFns.push(() => {
      if (sleeper.pid && isPidAlive(sleeper.pid)) {
        try {
          process.kill(sleeper.pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }
    });
    const fakeDb = path.join(tmpDir, 'fake imposter.db');
    const imposterPort = await getFreePort();
    const imposterServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          app: 'storycrew-novel-harness',
          pid: sleeper.pid,
          rootDir: REPO_ROOT,
          dbPath: path.resolve(fakeDb),
          buildFingerprint: '0000000000000000',
        }),
      );
    });
    await new Promise<void>((resolve) => imposterServer.listen(imposterPort, '127.0.0.1', resolve));
    cleanupFns.push(
      () =>
        new Promise<void>((resolve) => {
          imposterServer.closeAllConnections?.();
          imposterServer.close(() => resolve());
        }),
    );

    const imposterAttempt = await runCommandAsync('/bin/bash', [LAUNCHER_SCRIPT], {
      PORT: String(imposterPort),
      NOVEL_HARNESS_DB: fakeDb,
      NOVEL_HARNESS_RUNTIME_DIR: path.join(tmpDir, 'runtime'),
      NOVEL_HARNESS_OPEN_CMD: openCmd,
      NOVEL_HARNESS_SKIP_BUILD: '1',
    });
    expect(imposterAttempt.status).not.toBe(0);
    expect(imposterAttempt.stderr).toContain('命令校验未通过');
    expect(isPidAlive(sleeper.pid!)).toBe(true);
    expect(readOpenedUrls(logFile)).toEqual([]);

    // 7c. 确认默认书库路径保留为 $SCRIPT_DIR/data/novel-harness.db
    const scriptText = fs.readFileSync(LAUNCHER_SCRIPT, 'utf8');
    expect(scriptText).toContain('DEFAULT_DB="${SCRIPT_DIR}/data/novel-harness.db"');
    expect(scriptText).toContain('NOVEL_HARNESS_DB="${NOVEL_HARNESS_DB:-${DEFAULT_DB}}"');
  });
});
