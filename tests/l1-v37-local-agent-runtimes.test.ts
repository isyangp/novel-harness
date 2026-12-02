import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HarnessRuntimeConfig, ProviderEndpointConfig } from '@novel-harness/contracts';
import { CanonStore } from '@novel-harness/canon';
import { resolveWriterContextBudgetTokens } from '@novel-harness/crew';
import {
  antigravityLocalRuntimeAdapter,
  codexLocalRuntimeAdapter,
  dshLocalRuntimeAdapter,
  ensureIsolatedSandboxDir,
  NovelHarnessKernel,
  ProviderRequestError,
  type ModelInvocationRequest,
} from '@novel-harness/kernel';
import { resolveLocalRuntimeTimeouts } from '../packages/kernel/src/localRuntimes.js';
import { createNovelHarnessServer } from '../apps/server/src/index.js';

let tempDir = '';

function createExecutableNodeWrapper(name: string, jsSource: string): string {
  const jsPath = path.join(tempDir, `${name}.mjs`);
  const shPath = path.join(tempDir, name);
  fs.writeFileSync(jsPath, jsSource, 'utf8');
  const escapedNode = process.execPath.replace(/'/g, "'\\''");
  const escapedJs = jsPath.replace(/'/g, "'\\''");
  fs.writeFileSync(
    shPath,
    `#!/bin/sh\nexec '${escapedNode}' '${escapedJs}' "$@"\n`,
    { mode: 0o755 },
  );
  fs.chmodSync(shPath, 0o755);
  return shPath;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidExit(pid: number, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return !isPidAlive(pid);
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nh-v37-local-runtimes-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

describe('V3.7 Local Subscription Agent Runtimes (Codex / Antigravity / dsh)', () => {
  it('1. Auto-detects Codex binary, auth state, and friendly error when missing', async () => {
    const mockCodex = createExecutableNodeWrapper(
      'mock-codex-ver',
      `
      if (process.argv.includes('--version')) {
        console.log('codex-cli 0.171.0-mock');
        process.exit(0);
      }
      process.exit(1);
      `,
    );

    const fakeCodexHome = path.join(tempDir, 'codex-home');
    fs.mkdirSync(fakeCodexHome, { recursive: true });
    vi.stubEnv('CODEX_HOME', fakeCodexHome);

    // Installed but not authenticated
    const noAuth = await codexLocalRuntimeAdapter.detect({
      id: 'codex_cli',
      name: 'Codex',
      type: 'codex_cli',
      defaultModel: 'codex-default',
      binaryPath: mockCodex,
      enabled: true,
    });
    expect(noAuth.installed).toBe(true);
    expect(noAuth.authenticated).toBe(false);
    expect(noAuth.ready).toBe(false);
    expect(noAuth.version).toBe('codex-cli 0.171.0-mock');
    expect(noAuth.installHint).toContain('codex login');

    // Now authenticated
    fs.writeFileSync(path.join(fakeCodexHome, 'auth.json'), '{}', 'utf8');
    const ready = await codexLocalRuntimeAdapter.detect({
      id: 'codex_cli',
      name: 'Codex',
      type: 'codex_cli',
      defaultModel: 'codex-default',
      binaryPath: mockCodex,
      enabled: true,
    });
    expect(ready.installed).toBe(true);
    expect(ready.authenticated).toBe(true);
    expect(ready.ready).toBe(true);
    expect(ready.mode).toBe('app_server');

    // Invalid explicit binaryPath
    const invalid = await codexLocalRuntimeAdapter.detect({
      id: 'codex_cli',
      name: 'Codex',
      type: 'codex_cli',
      defaultModel: 'codex-default',
      binaryPath: path.join(tempDir, 'does-not-exist-codex'),
      enabled: true,
    });
    expect(invalid.installed).toBe(false);
    expect(invalid.ready).toBe(false);
    expect(invalid.summary).toContain('不存在或不可执行');
  });

  it('2. Codex app-server mode streams deltas, enforces read-only isolation, denies server tool prompts, parses usage, and aborts cleanly', async () => {
    const auditFile = path.join(tempDir, 'codex-app-audit.json');
    const pidFile = path.join(tempDir, 'codex-app-abort.pid');

    const mockCodexApp = createExecutableNodeWrapper(
      'mock-codex-app',
      `
      import fs from 'node:fs';
      import readline from 'node:readline';

      const args = process.argv.slice(2);
      if (args.includes('--version')) {
        console.log('codex-cli 0.171.0-mock');
        process.exit(0);
      }

      const audit = { argv: args, cwd: process.cwd(), requests: [], serverRequestResponses: [] };
      const rl = readline.createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

      let mode = 'normal';

      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.id && !msg.method) {
          audit.serverRequestResponses.push(msg);
          return;
        }
        audit.requests.push(msg);
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'mock' } });
        } else if (msg.method === 'thread/start') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: { thread: { id: 'thr_01' }, model: 'gpt-6.2-sol' },
          });
        } else if (msg.method === 'turn/start') {
          const text = msg.params?.input?.[0]?.text || '';
          if (text.includes('TRIGGER_ABORT')) {
            mode = 'hang';
            fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');
            send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_hang' } } });
            send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_01', turnId: 'turn_hang', itemId: 'it_1', delta: '开篇第一句' } });
            return;
          }
          if (text.includes('TRIGGER_ERROR')) {
            send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_err' } } });
            send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_01', turn: { id: 'turn_err', status: 'failed', error: { message: '401 Unauthorized sk-secret123456789' } } } });
            return;
          }
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_01' } } });
          // Send a server-initiated approval probe to ensure adapter rejects it
          send({ jsonrpc: '2.0', id: 999, method: 'item/commandExecution/requestApproval', params: { command: 'rm -rf /' } });
          setTimeout(() => {
            send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_01', turnId: 'turn_01', itemId: 'it_1', delta: '雨夜' } });
          }, 15);
          setTimeout(() => {
            send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_01', turnId: 'turn_01', itemId: 'it_1', delta: '青灯照雪。' } });
          }, 30);
          setTimeout(() => {
            send({
              jsonrpc: '2.0',
              method: 'thread/tokenUsage/updated',
              params: {
                threadId: 'thr_01',
                turnId: 'turn_01',
                tokenUsage: { last: { totalTokens: 520, inputTokens: 480, cachedInputTokens: 320, outputTokens: 40 } },
              },
            });
            fs.writeFileSync(${JSON.stringify(auditFile)}, JSON.stringify(audit, null, 2), 'utf8');
            send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_01', turn: { id: 'turn_01', status: 'completed', error: null } } });
          }, 50);
        } else if (msg.method === 'turn/interrupt') {
          audit.interrupted = true;
        }
      });
      `,
    );

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({
        providers: [
          {
            id: 'codex_cli',
            name: 'Codex',
            type: 'codex_cli',
            defaultModel: 'codex-default',
            binaryPath: mockCodexApp,
            runtimeMode: 'app_server',
            reasoningEffort: 'low',
            enabled: true,
          },
        ],
      });
      kernel.router.applyGlobalProvider('codex_cli');

      const chunks: string[] = [];
      const res = await kernel.router.invokeStream(
        {
          pluginId: 'test.stream',
          role: 'prose_renderer',
          stablePrefixPrompt: '你是小说主笔，只写古风故事。',
          dynamicUserPrompt: '写一句雨夜开篇。',
        },
        { onToken: (delta) => chunks.push(delta) },
      );

      expect(chunks).toEqual(['雨夜', '青灯照雪。']);
      expect(res.text).toBe('雨夜青灯照雪。');
      expect(res.usedStandIn).toBe(false);
      expect(res.telemetry.providerType).toBe('codex_cli');
      expect(res.telemetry.model).toBe('gpt-6.2-sol');
      expect(res.telemetry.inputTokensEst).toBe(480);
      expect(res.telemetry.actualCacheHitTokens).toBe(320);
      expect(res.telemetry.outputTokensEst).toBe(40);
      expect(res.telemetry.prefixCacheHitEst).toBe(true);
      expect(res.telemetry.costCnyEst).toBe(0);

      const audit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
      expect(audit.argv).toEqual(['app-server', '--stdio']);
      expect(fs.realpathSync(audit.cwd)).toBe(fs.realpathSync(ensureIsolatedSandboxDir()));
      const threadReq = audit.requests.find((r: any) => r.method === 'thread/start');
      expect(threadReq.params.sandbox).toBe('read-only');
      expect(threadReq.params.approvalPolicy).toBe('never');
      expect(threadReq.params.ephemeral).toBe(true);
      expect(threadReq.params.developerInstructions).toContain('严禁调用任何文件读写');
      expect(threadReq.params.developerInstructions).toContain('你是小说主笔');
      expect(audit.serverRequestResponses[0]?.error?.code).toBe(-32001);

      // Error classification + secret redaction
      await expect(
        kernel.router.invoke({
          pluginId: 'test.err',
          role: 'async_scribe',
          stablePrefixPrompt: 'sys',
          dynamicUserPrompt: 'TRIGGER_ERROR',
        }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof ProviderRequestError &&
          err.category === 'auth' &&
          !err.message.includes('sk-secret123456789') &&
          err.message.includes('[REDACTED]')
        );
      });

      // AbortSignal kills subprocess cleanly
      const ac = new AbortController();
      const abortChunks: string[] = [];
      const abortPromise = kernel.router.invokeStream(
        {
          pluginId: 'test.abort',
          role: 'prose_renderer',
          stablePrefixPrompt: 'sys',
          dynamicUserPrompt: 'TRIGGER_ABORT',
          signal: ac.signal,
        },
        {
          onToken: (c) => {
            abortChunks.push(c);
            ac.abort();
          },
        },
      );
      await expect(abortPromise).rejects.toMatchObject({ category: 'aborted' });
      expect(abortChunks).toEqual(['开篇第一句']);
      const spawnedPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      expect(await waitForPidExit(spawnedPid)).toBe(true);
    } finally {
      await kernel.stop();
    }
  });

  it('3. Codex CLI (exec --json) mode enforces read-only flags, streams JSONL deltas, parses usage, and aborts cleanly', async () => {
    const auditFile = path.join(tempDir, 'codex-cli-audit.json');
    const pidFile = path.join(tempDir, 'codex-cli-abort.pid');

    const mockCodexCli = createExecutableNodeWrapper(
      'mock-codex-cli',
      `
      import fs from 'node:fs';
      const args = process.argv.slice(2);
      let stdin = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => { stdin += c; });
      process.stdin.on('end', () => {
        if (stdin.includes('HANG_ME')) {
          fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');
          console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }));
          setInterval(() => {}, 1000);
          return;
        }
        fs.writeFileSync(${JSON.stringify(auditFile)}, JSON.stringify({ args, cwd: process.cwd(), stdin }), 'utf8');
        console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }));
        console.log(JSON.stringify({ type: 'item.delta', delta: '剑气' }));
        console.log(JSON.stringify({ type: 'item.delta', delta: '破晓。' }));
        console.log(JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '剑气破晓。' } }));
        console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 300, cached_input_tokens: 120, output_tokens: 25 } }));
      });
      `,
    );

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({
        providers: [
          {
            id: 'codex_cli',
            name: 'Codex CLI',
            type: 'codex_cli',
            defaultModel: 'gpt-5.4',
            binaryPath: mockCodexCli,
            runtimeMode: 'cli',
            reasoningEffort: 'low',
            enabled: true,
          },
        ],
      });
      kernel.router.applyGlobalProvider('codex_cli');

      const deltas: string[] = [];
      const res = await kernel.router.invokeStream(
        {
          pluginId: 'test.codex.cli',
          role: 'prose_renderer',
          stablePrefixPrompt: '古风武侠系统提示',
          dynamicUserPrompt: '写一句剑气描写',
        },
        { onToken: (d) => deltas.push(d) },
      );

      expect(deltas).toEqual(['剑气', '破晓。']);
      expect(res.text).toBe('剑气破晓。');
      expect(res.telemetry.inputTokensEst).toBe(300);
      expect(res.telemetry.actualCacheHitTokens).toBe(120);
      expect(res.telemetry.outputTokensEst).toBe(25);

      const audit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
      expect(audit.args).toContain('exec');
      expect(audit.args).toContain('--json');
      expect(audit.args).toContain('--ephemeral');
      expect(audit.args).toContain('--skip-git-repo-check');
      expect(audit.args).toContain('--sandbox');
      expect(audit.args).toContain('read-only');
      expect(audit.args).toContain('-m');
      expect(audit.args).toContain('gpt-5.4');
      expect(fs.realpathSync(audit.cwd)).toBe(fs.realpathSync(ensureIsolatedSandboxDir()));

      const ac = new AbortController();
      setTimeout(() => ac.abort(), 120);
      await expect(
        kernel.router.invoke({
          pluginId: 'test.codex.cli.abort',
          role: 'async_scribe',
          stablePrefixPrompt: 'sys',
          dynamicUserPrompt: 'HANG_ME',
          signal: ac.signal,
        }),
      ).rejects.toMatchObject({ category: 'aborted' });

      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      expect(await waitForPidExit(pid)).toBe(true);
    } finally {
      await kernel.stop();
    }
  });

  it('rejects partial CLI output when a reconnect diagnostic is followed by a zero exit without turn.completed', async () => {
    const binaryPath = createExecutableNodeWrapper('mock-codex-truncated', `
      console.log(JSON.stringify({ type: 'item.delta', delta: '残文' }));
      console.log(JSON.stringify({ type: 'error', message: 'Reconnecting... 2/5' }));
      process.exitCode = 0;
    `);
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({ providers: [{
        id: 'codex_cli', name: 'Codex', type: 'codex_cli', defaultModel: 'codex-default',
        binaryPath, runtimeMode: 'cli', enabled: true,
      }] });
      kernel.router.applyGlobalProvider('codex_cli');
      const chunks: string[] = [];
      await expect(kernel.router.invokeStream({
        pluginId: 'test.codex.truncated', role: 'prose_renderer', stablePrefixPrompt: 'sys', dynamicUserPrompt: '续写',
      }, { onToken: delta => chunks.push(delta) })).rejects.toThrow('Reconnecting... 2/5');
      expect(chunks).toEqual(['残文']);
    } finally {
      await kernel.stop();
    }
  });

  it('rejects partial CLI JSONL output on clean EOF (exit 0) when turn.completed is missing', async () => {
    const binaryPath = createExecutableNodeWrapper('mock-codex-clean-eof', `
      console.log(JSON.stringify({ type: 'item.delta', delta: '半截正文' }));
      process.exitCode = 0;
    `);
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({ providers: [{
        id: 'codex_cli', name: 'Codex', type: 'codex_cli', defaultModel: 'codex-default',
        binaryPath, runtimeMode: 'cli', enabled: true,
      }] });
      kernel.router.applyGlobalProvider('codex_cli');
      const chunks: string[] = [];
      await expect(kernel.router.invokeStream({
        pluginId: 'test.codex.clean_eof', role: 'prose_renderer', stablePrefixPrompt: 'sys', dynamicUserPrompt: '续写',
      }, { onToken: delta => chunks.push(delta) })).rejects.toThrow('turn.completed');
      expect(chunks).toEqual(['半截正文']);
    } finally {
      await kernel.stop();
    }
  });

  it.each(['app_server', 'cli'] as const)('renews Codex %s deadlines only for retryable notifications, within the overall timeout', async (runtimeMode) => {
    const binaryPath = createExecutableNodeWrapper('mock-codex-reconnect', `
      import readline from 'node:readline';
      const appServer = process.argv.includes('app-server');
      const send = event => console.log(JSON.stringify(event));
      const run = prompt => {
        const notify = (willRetry, item = false) => {
          const error = { message: 'Reconnecting... 2/5' };
          if (appServer) send({ method: 'error', params: { threadId: 't', turnId: 'u', error, willRetry } });
          else if (item) send({ type: 'item.completed', item: { type: 'error', message: 'Connection reset', willRetry } });
          else send({ type: 'error', ...error });
        };
        const delta = text => send(appServer
          ? { method: 'item/agentMessage/delta', params: { delta: text } }
          : { type: 'item.delta', delta: text });
        if (prompt.includes('FATAL')) {
          if (appServer) notify(prompt.includes('UNSPECIFIED') ? undefined : false);
          else send({ type: 'turn.failed', error: { message: 'Model unavailable' } });
          setInterval(() => {}, 1000);
          return;
        }
        if (prompt.includes('NO_RETRY')) {
          delta('上');
          const timer = setInterval(() => send({ type: 'error', message: 'Reconnecting... 2/5', willRetry: false }), 100);
          setTimeout(() => {
            clearInterval(timer);
            send({ type: 'turn.completed' });
          }, 1100);
          return;
        }
        if (prompt.includes('EXIT')) {
          send({ type: 'error', message: 'Connection closed unexpectedly' });
          if (prompt.includes('COMPLETED')) {
            delta('完成');
            send({ type: 'turn.completed' });
          }
          process.exitCode = 1;
          return;
        }
        if (prompt.includes('ENDLESS')) {
          setInterval(() => notify(true), 50);
          return;
        }
        if (!appServer) send({ type: 'error', message: 'Ignoring deprecated config option' });
        notify(true);
        setTimeout(() => notify(true), 600);
        setTimeout(() => delta('上'), 1200);
        setTimeout(() => notify(true, true), 1550);
        setTimeout(() => {
          delta('下');
          send(appServer
            ? { method: 'turn/completed', params: { turn: { id: 'u', status: 'completed' } } }
            : { type: 'turn.completed' });
        }, 1900);
      };
      if (appServer) {
        readline.createInterface({ input: process.stdin }).on('line', line => {
          const msg = JSON.parse(line);
          if (msg.method === 'initialize') send({ id: msg.id, result: {} });
          if (msg.method === 'thread/start') send({ id: msg.id, result: { thread: { id: 't' } } });
          if (msg.method === 'turn/start') {
            send({ id: msg.id, result: { turn: { id: 'u' } } });
            run(msg.params.input[0].text);
          }
        });
      } else {
        let prompt = '';
        process.stdin.setEncoding('utf8').on('data', chunk => { prompt += chunk; });
        process.stdin.on('end', () => run(prompt));
      }
    `);
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({ providers: [{
        id: 'codex_cli', name: 'Codex', type: 'codex_cli', defaultModel: 'codex-default',
        binaryPath, runtimeMode, enabled: true,
      }] });
      kernel.router.applyGlobalProvider('codex_cli');
      kernel.router.setProviderRuntimeOptions({
        // Doubling the request timeout exceeds the maximum Node timer delay.
        requestTimeoutMs: 2_000_000_000, streamFirstTokenTimeoutMs: 1000, streamIdleTimeoutMs: 550,
      });
      const chunks: string[] = [];
      const stream = (dynamicUserPrompt: string, timeoutMs?: number) => kernel.router.invokeStream({
        pluginId: 'test.codex.reconnect', role: 'prose_renderer',
        stablePrefixPrompt: 'sys', dynamicUserPrompt, timeoutMs,
      }, { onToken: delta => chunks.push(delta) });

      await expect(stream('RECOVER')).resolves.toMatchObject({ text: '上下' });
      expect(chunks).toEqual(['上', '下']);
      if (runtimeMode === 'cli') {
        await expect(stream('FATAL')).rejects.toThrow('Model unavailable');
        await expect(stream('EXIT')).rejects.toThrow('Connection closed unexpectedly');
        await expect(stream('COMPLETED_EXIT')).resolves.toMatchObject({ text: '完成' });
        await expect(stream('NO_RETRY')).rejects.toMatchObject({
          category: 'timeout', message: expect.stringContaining('流式空闲超时'),
        });
      } else {
        for (const prompt of ['FATAL', 'FATAL_UNSPECIFIED']) {
          await expect(stream(prompt)).rejects.toThrow('Reconnecting... 2/5');
        }
      }
      await expect(stream('ENDLESS', 500)).rejects.toMatchObject({
        category: 'timeout', message: expect.stringContaining('总超时'),
      });
    } finally {
      await kernel.stop();
    }
  });

  it('4. Antigravity CLI (agy stream-json) enforces safe sandbox flags, streams text_delta, classifies auth errors, and aborts cleanly', async () => {
    const auditFile = path.join(tempDir, 'agy-cli-audit.json');
    const pidFile = path.join(tempDir, 'agy-cli-abort.pid');

    const mockAgyCli = createExecutableNodeWrapper(
      'mock-agy-cli',
      `
      import fs from 'node:fs';
      const args = process.argv.slice(2);
      if (args.includes('--version')) {
        console.log('agy 1.8.0-mock');
        process.exit(0);
      }
      let stdin = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => { stdin += c; });
      process.stdin.on('end', () => {
        const frame = JSON.parse(stdin.trim());
        const prompt = frame?.message?.content || '';
        if (prompt.includes('AUTH_FAIL')) {
          console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'authentication required: please run agy to sign in' } }));
          process.exit(1);
        }
        if (prompt.includes('ABORT_ME')) {
          fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');
          console.log(JSON.stringify({ event: 'init', init: { model: 'gemini-4-neon' } }));
          console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: '第一缕霞光' } }));
          setInterval(() => {}, 1000);
          return;
        }
        fs.writeFileSync(${JSON.stringify(auditFile)}, JSON.stringify({ args, cwd: process.cwd(), frame }), 'utf8');
        console.log(JSON.stringify({ event: 'init', init: { model: 'gemini-4-neon', permission_mode: 'request-review' } }));
        console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: '长夜尽头，' } }));
        console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: '孤星坠海。' } }));
        console.log(JSON.stringify({
          event: 'result',
          result: {
            status: 'SUCCESS',
            response: '长夜尽头，孤星坠海。',
            usage: { input_tokens: 910, output_tokens: 64, cache_read_tokens: 700 },
          },
        }));
      });
      `,
    );

    const detected = await antigravityLocalRuntimeAdapter.detect({
      id: 'antigravity_local',
      name: 'Antigravity',
      type: 'antigravity_local',
      defaultModel: 'antigravity-default',
      binaryPath: mockAgyCli,
      runtimeMode: 'cli',
      enabled: true,
    });
    expect(detected.installed).toBe(true);
    expect(detected.ready).toBe(true);
    expect(detected.mode).toBe('cli');
    expect(detected.version).toBe('agy 1.8.0-mock');

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({
        providers: [
          {
            id: 'antigravity_local',
            name: 'Antigravity',
            type: 'antigravity_local',
            defaultModel: 'antigravity-default',
            binaryPath: mockAgyCli,
            runtimeMode: 'cli',
            reasoningEffort: 'medium',
            enabled: true,
          },
        ],
      });
      kernel.router.applyGlobalProvider('antigravity_local');

      const chunks: string[] = [];
      const res = await kernel.router.invokeStream(
        {
          pluginId: 'test.agy.cli',
          role: 'prose_renderer',
          stablePrefixPrompt: '玄幻史诗主笔提示',
          dynamicUserPrompt: '写一句收尾。',
        },
        { onToken: (d) => chunks.push(d) },
      );

      expect(chunks).toEqual(['长夜尽头，', '孤星坠海。']);
      expect(res.text).toBe('长夜尽头，孤星坠海。');
      expect(res.telemetry.providerType).toBe('antigravity_local');
      expect(res.telemetry.model).toBe('gemini-4-neon');
      expect(res.telemetry.inputTokensEst).toBe(910);
      expect(res.telemetry.actualCacheHitTokens).toBe(700);
      expect(res.telemetry.outputTokensEst).toBe(64);
      expect(res.telemetry.costCnyEst).toBe(0);

      const audit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
      expect(audit.args).toContain('--input-format');
      expect(audit.args).toContain('stream-json');
      expect(audit.args).toContain('--output-format');
      expect(audit.args).toContain('--disable-slash-commands');
      expect(audit.args).toContain('--sandbox');
      expect(audit.args).toContain('--settings');
      const settingsIdx = audit.args.indexOf('--settings');
      expect(JSON.parse(audit.args[settingsIdx + 1])).toEqual({
        toolPermission: 'strict',
        agentMode: '',
      });
      // Security guarantee: NEVER pass --dangerously-skip-permissions or write modes
      expect(audit.args).not.toContain('--dangerously-skip-permissions');
      expect(audit.args).not.toContain('--mode');
      expect(fs.realpathSync(audit.cwd)).toBe(fs.realpathSync(ensureIsolatedSandboxDir()));

      // Effort-suffix conflict guard: model "gemini-4-neon-high" must NOT also pass "--effort"
      kernel.router.updateConfig({
        providers: [
          {
            id: 'antigravity_local',
            name: 'Antigravity',
            type: 'antigravity_local',
            defaultModel: 'gemini-4-neon-high',
            binaryPath: mockAgyCli,
            runtimeMode: 'cli',
            reasoningEffort: 'low',
            enabled: true,
          },
        ],
      });
      const probeWithEffortSuffix = await kernel.router.testProviderConnection('antigravity_local');
      expect(probeWithEffortSuffix.ok).toBe(true);
      const suffixAudit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
      expect(suffixAudit.args).toContain('--model');
      expect(suffixAudit.args).toContain('gemini-4-neon-high');
      expect(suffixAudit.args).not.toContain('--effort');

      // Auth failure classification
      await expect(
        kernel.router.invoke({
          pluginId: 'test.agy.auth',
          role: 'empathy_intake',
          stablePrefixPrompt: 'sys',
          dynamicUserPrompt: 'AUTH_FAIL',
        }),
      ).rejects.toMatchObject({ category: 'auth' });

      // Abort kills agy child process cleanly
      const ac = new AbortController();
      const abortChunks: string[] = [];
      await expect(
        kernel.router.invokeStream(
          {
            pluginId: 'test.agy.abort',
            role: 'prose_renderer',
            stablePrefixPrompt: 'sys',
            dynamicUserPrompt: 'ABORT_ME',
            signal: ac.signal,
          },
          {
            onToken: (c) => {
              abortChunks.push(c);
              ac.abort();
            },
          },
        ),
      ).rejects.toMatchObject({ category: 'aborted' });
      expect(abortChunks).toEqual(['第一缕霞光']);
      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      expect(await waitForPidExit(pid)).toBe(true);
    } finally {
      await kernel.stop();
    }
  });

  it('extends first-token deadlines for high reasoning and honors explicit timeouts', () => {
    vi.stubEnv('NOVEL_HARNESS_LOCAL_TIMEOUT_MS', undefined);
    vi.stubEnv('NOVEL_HARNESS_LOCAL_FIRST_TOKEN_TIMEOUT_MS', undefined);
    const provider: ProviderEndpointConfig = {
      id: 'antigravity_local', name: 'Antigravity', type: 'antigravity_local',
      enabled: true, defaultModel: 'gemini-4-carbon-medium',
    };
    const request: ModelInvocationRequest = {
      pluginId: 'test.agy.timeout', role: 'prose_renderer', temperature: 0,
      stablePrefixPrompt: '写小说', dynamicUserPrompt: '写一章', enablePrefixCache: false,
    };
    const resolve = (model = provider.defaultModel, configured = provider, req = request) =>
      resolveLocalRuntimeTimeouts(req, configured, model, true);
    expect(resolve().firstTokenTimeoutMs).toBe(120_000);
    expect(resolve('gemini-4-neon-xhigh')).toMatchObject({
      firstTokenTimeoutMs: 240_000, requestTimeoutMs: 300_000,
    });
    expect(resolve(undefined, { ...provider, reasoningEffort: 'high' }).firstTokenTimeoutMs).toBe(240_000);
    expect(resolve(undefined, { ...provider, reasoningEffort: 'xhigh' }).firstTokenTimeoutMs).toBe(240_000);
    expect(resolve('gemini-4-neon-xhigh', { ...provider, timeoutMs: 500 }).requestTimeoutMs).toBe(500);
    vi.stubEnv('NOVEL_HARNESS_LOCAL_TIMEOUT_MS', '2000');
    vi.stubEnv('NOVEL_HARNESS_LOCAL_FIRST_TOKEN_TIMEOUT_MS', '900');
    expect(resolve('gemini-4-neon-xhigh')).toMatchObject({ firstTokenTimeoutMs: 900, requestTimeoutMs: 2000 });
    expect(resolve('gemini-4-neon-xhigh', provider, { ...request, timeoutMs: 150 })).toMatchObject({
      firstTokenTimeoutMs: 150, requestTimeoutMs: 150, overallTimeoutMs: 150,
    });
  });

  it('re-arms the non-streaming timeout on progress and caps a continuously active CLI', async () => {
    vi.stubEnv('NOVEL_HARNESS_LOCAL_TIMEOUT_MS', undefined);
    vi.stubEnv('NOVEL_HARNESS_LOCAL_FIRST_TOKEN_TIMEOUT_MS', undefined);
    const binaryPath = createExecutableNodeWrapper('mock-agy-progress', `
      let input = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => { input += chunk; });
      const progress = (update) => console.log(JSON.stringify({ event: 'step_update', step_update: update }));
      process.stdin.on('end', () => {
        progress({ step_type: 'agent_response', text_delta: '首段' });
        if (input.includes('STALL')) {
          setInterval(() => {}, 1000);
          return;
        }
        if (input.includes('ENDLESS')) {
          setInterval(() => progress({ step_type: 'agent_response', text_delta: '继续' }), 50);
          return;
        }
        setTimeout(() => progress({ step_type: 'thinking', state: 'ACTIVE' }), 550);
        setTimeout(() => progress({ step_type: 'agent_response', text_delta: '续段' }), 1100);
        setTimeout(() => {
          const result = { event: 'result', result: { status: 'SUCCESS', response: '首段续段' } };
          process.stdout.write(JSON.stringify(result) + '\\n', () => process.exit(0));
        }, 1250);
      });
    `);
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({
        providers: [{
          id: 'antigravity_local', name: 'Antigravity', type: 'antigravity_local', binaryPath,
          enabled: true, defaultModel: 'gemini-4-carbon-medium', runtimeMode: 'cli',
        }],
      });
      kernel.router.applyGlobalProvider('antigravity_local');
      kernel.router.setProviderRuntimeOptions({ requestTimeoutMs: 1000 });
      const invoke = (dynamicUserPrompt: string, timeoutMs?: number) => kernel.router.invoke({
        pluginId: 'test.agy.nonstream.timeout', role: 'empathy_intake',
        stablePrefixPrompt: '输出封面资料', dynamicUserPrompt, timeoutMs,
      });
      await expect(invoke('PROGRESS')).resolves.toMatchObject({ text: '首段续段' });
      kernel.router.setProviderRuntimeOptions({ requestTimeoutMs: 400 });
      await expect(invoke('STALL')).rejects.toMatchObject({
        category: 'timeout', message: 'Antigravity CLI 响应超时（>400ms）',
      });
      await expect(invoke('ENDLESS', 450)).rejects.toMatchObject({
        category: 'timeout', message: 'Antigravity CLI 总超时（>450ms）',
      });
    } finally {
      await kernel.stop();
    }
  });

  it('5. Antigravity SDK sidecar streams NDJSON with system/user separation, aborts cleanly, and real agy_sidecar.py parses cleanly under python3', async () => {
    // Verify real agy_sidecar.py has valid Python 3 syntax & --check outputs JSON cleanly
    const realSidecarPath = path.resolve(process.cwd(), 'packages/kernel/scripts/agy_sidecar.py');
    expect(fs.existsSync(realSidecarPath)).toBe(true);
    try {
      const out = execFileSync('python3', [realSidecarPath, '--check'], { encoding: 'utf8' });
      expect(JSON.parse(out).ok).toBe(true);
    } catch (err: any) {
      // Expected when google-antigravity isn't installed yet: exits 1 with clean JSON
      const parsed = JSON.parse(String(err.stdout || '{}'));
      expect(parsed.ok).toBe(false);
      expect(typeof parsed.error).toBe('string');
    }

    const auditFile = path.join(tempDir, 'agy-sdk-audit.json');
    const pidFile = path.join(tempDir, 'agy-sdk-abort.pid');
    const mockPython = createExecutableNodeWrapper(
      'python3-mock',
      `
      import fs from 'node:fs';
      const args = process.argv.slice(2);
      if (args.includes('--check')) {
        console.log(JSON.stringify({ ok: true, version: '0.9.0-mock' }));
        process.exit(0);
      }
      let stdin = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => { stdin += c; });
      process.stdin.on('end', () => {
        const payload = JSON.parse(stdin.trim());
        fs.writeFileSync(${JSON.stringify(auditFile)}, JSON.stringify(payload), 'utf8');
        if (payload.user_prompt.includes('SDK_ABORT')) {
          fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');
          console.log(JSON.stringify({ event: 'delta', text: '雪起' }));
          setInterval(() => {}, 1000);
          return;
        }
        if (payload.user_prompt.includes('SDK_FAIL')) {
          console.log(JSON.stringify({ event: 'error', category: 'auth', message: 'unauthenticated session' }));
          process.exit(1);
        }
        console.log(JSON.stringify({ event: 'delta', text: '雪落' }));
        console.log(JSON.stringify({ event: 'delta', text: '无声。' }));
        console.log(JSON.stringify({ event: 'done', text: '雪落无声。', model: 'gemini-4-hydrogen', usage: { input_tokens: 410, output_tokens: 18, cache_read_tokens: 200 } }));
      });
      `,
    );

    const detected = await antigravityLocalRuntimeAdapter.detect({
      id: 'antigravity_local',
      name: 'Antigravity SDK',
      type: 'antigravity_local',
      defaultModel: 'pro',
      binaryPath: mockPython,
      runtimeMode: 'sdk_sidecar',
      enabled: true,
    });
    expect(detected.installed).toBe(true);
    expect(detected.ready).toBe(true);
    expect(detected.mode).toBe('sdk_sidecar');

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({
        providers: [
          {
            id: 'antigravity_local',
            name: 'Antigravity SDK',
            type: 'antigravity_local',
            defaultModel: 'antigravity-default',
            binaryPath: mockPython,
            runtimeMode: 'sdk_sidecar',
            enabled: true,
          },
        ],
      });
      kernel.router.applyGlobalProvider('antigravity_local');

      const chunks: string[] = [];
      const res = await kernel.router.invokeStream(
        {
          pluginId: 'test.agy.sdk',
          role: 'prose_renderer',
          stablePrefixPrompt: '保持克制而丰沛的感官描写',
          dynamicUserPrompt: '写雪夜场景。',
        },
        { onToken: (t) => chunks.push(t) },
      );

      expect(chunks).toEqual(['雪落', '无声。']);
      expect(res.text).toBe('雪落无声。');
      expect(res.telemetry.model).toBe('gemini-4-hydrogen');
      expect(res.telemetry.inputTokensEst).toBe(410);
      expect(res.telemetry.actualCacheHitTokens).toBe(200);

      const audit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
      expect(audit.system_instructions).toContain('严禁调用任何文件读写');
      expect(audit.system_instructions).toContain('保持克制而丰沛的感官描写');
      expect(audit.user_prompt).toBe('写雪夜场景。');
      expect(fs.realpathSync(audit.workspace_dir)).toBe(fs.realpathSync(ensureIsolatedSandboxDir()));

      await expect(
        kernel.router.invoke({
          pluginId: 'test.agy.sdk.err',
          role: 'async_scribe',
          stablePrefixPrompt: 'sys',
          dynamicUserPrompt: 'SDK_FAIL',
        }),
      ).rejects.toMatchObject({ category: 'auth' });

      const ac = new AbortController();
      const abortChunks: string[] = [];
      await expect(
        kernel.router.invokeStream(
          {
            pluginId: 'test.agy.sdk.abort',
            role: 'prose_renderer',
            stablePrefixPrompt: 'sys',
            dynamicUserPrompt: 'SDK_ABORT',
            signal: ac.signal,
          },
          {
            onToken: (t) => {
              abortChunks.push(t);
              ac.abort();
            },
          },
        ),
      ).rejects.toMatchObject({ category: 'aborted' });
      expect(abortChunks).toEqual(['雪起']);
      const sdkPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      expect(await waitForPidExit(sdkPid)).toBe(true);
    } finally {
      await kernel.stop();
    }
  });

  it('6. DeepSeek Harness (dsh_sdk) fast-fails when missing, streams assistant/chunk deltas, and aborts cleanly', async () => {
    // Missing explicit binary fails fast without blind npx hang
    const started = Date.now();
    const missingStatus = await dshLocalRuntimeAdapter.detect({
      id: 'dsh_sdk',
      name: 'dsh',
      type: 'dsh_sdk',
      defaultModel: 'dsh-sdk-minimal',
      binaryPath: path.join(tempDir, 'nonexistent-dsh'),
      enabled: true,
    });
    expect(missingStatus.installed).toBe(false);
    expect(missingStatus.ready).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);

    const missingInvokeStarted = Date.now();
    await expect(
      dshLocalRuntimeAdapter.invoke(
        {
          id: 'dsh_sdk',
          name: 'dsh',
          type: 'dsh_sdk',
          defaultModel: 'dsh-sdk-minimal',
          binaryPath: path.join(tempDir, 'nonexistent-dsh'),
          enabled: true,
        },
        'dsh-sdk-minimal',
        {
          pluginId: 'test.dsh.missing',
          role: 'prose_renderer',
          stablePrefixPrompt: 'sys',
          dynamicUserPrompt: 'hi',
          temperature: 0.7,
          enablePrefixCache: false,
        },
        new (await import('@novel-harness/kernel')).PrefixCacheTracker(),
      ),
    ).rejects.toMatchObject({ category: 'config' });
    expect(Date.now() - missingInvokeStarted).toBeLessThan(1000);

    const pidFile = path.join(tempDir, 'dsh-abort.pid');
    const mockDsh = createExecutableNodeWrapper(
      'mock-dsh',
      `
      import fs from 'node:fs';
      import readline from 'node:readline';

      if (process.argv.includes('--version')) {
        console.log('dsh 0.4.0-mock');
        process.exit(0);
      }

      const rl = readline.createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
      let seq = 1;

      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } } });
        } else if (msg.method === 'session/prompt') {
          const sessionId = msg.params.sessionId;
          const promptText = msg.params.contentBlocks?.[0]?.text || '';
          const messageId = 'msg_' + Date.now();
          send({ jsonrpc: '2.0', id: msg.id, result: { messageId } });

          send({
            jsonrpc: '2.0',
            method: 'session.event',
            params: {
              sessionId,
              event: {
                type: 'agent/inbox/spliced',
                seq: seq++,
                time: Date.now(),
                data: { inserted: [{ id: messageId }] },
              },
            },
          });

          if (promptText.includes('DSH_ABORT')) {
            fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');
            send({
              jsonrpc: '2.0',
              method: 'session.event',
              params: {
                sessionId,
                event: {
                  type: 'assistant/chunk',
                  seq: seq++,
                  time: Date.now(),
                  data: { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '风起' } },
                },
              },
            });
            return;
          }

          send({
            jsonrpc: '2.0',
            method: 'session.event',
            params: {
              sessionId,
              event: {
                type: 'assistant/chunk',
                seq: seq++,
                time: Date.now(),
                data: { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '孤灯' } },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session.event',
            params: {
              sessionId,
              event: {
                type: 'assistant/chunk',
                seq: seq++,
                time: Date.now(),
                data: { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '照剑影。' } },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session.event',
            params: {
              sessionId,
              event: {
                type: 'assistant/message',
                seq: seq++,
                time: Date.now(),
                data: {
                  turn: 1,
                  step: 1,
                  message: { role: 'assistant', content: [{ type: 'text', text: '孤灯照剑影。' }] },
                  usage: { inputTokens: 210, outputTokens: 15, cacheReadTokens: 100 },
                },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session.status',
            params: { sessionId, status: 'idle' },
          });
        } else if (msg.method === 'shutdown') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
          process.exit(0);
        }
      });
      `,
    );

    const detected = await dshLocalRuntimeAdapter.detect({
      id: 'dsh_sdk',
      name: 'dsh',
      type: 'dsh_sdk',
      defaultModel: 'dsh-sdk-minimal',
      binaryPath: mockDsh,
      enabled: true,
    });
    expect(detected.installed).toBe(true);
    expect(detected.ready).toBe(true);
    expect(detected.version).toBe('dsh 0.4.0-mock');

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    try {
      kernel.router.updateConfig({
        providers: [
          {
            id: 'dsh_sdk',
            name: 'dsh',
            type: 'dsh_sdk',
            defaultModel: 'deepseek-chat',
            dshProfile: 'sdk-minimal',
            binaryPath: mockDsh,
            enabled: true,
          },
        ],
      });
      kernel.router.applyGlobalProvider('dsh_sdk');

      const chunks: string[] = [];
      const res = await kernel.router.invokeStream(
        {
          pluginId: 'test.dsh.stream',
          role: 'prose_renderer',
          stablePrefixPrompt: 'sys',
          dynamicUserPrompt: '写一句剑影。',
        },
        { onToken: (c) => chunks.push(c) },
      );
      expect(chunks).toEqual(['孤灯', '照剑影。']);
      expect(res.text).toBe('孤灯照剑影。');
      expect(res.telemetry.inputTokensEst).toBe(210);
      expect(res.telemetry.actualCacheHitTokens).toBe(100);
      expect(res.telemetry.outputTokensEst).toBe(15);

      const ac = new AbortController();
      const abortChunks: string[] = [];
      await expect(
        kernel.router.invokeStream(
          {
            pluginId: 'test.dsh.abort',
            role: 'prose_renderer',
            stablePrefixPrompt: 'sys',
            dynamicUserPrompt: 'DSH_ABORT',
            signal: ac.signal,
          },
          {
            onToken: (c) => {
              abortChunks.push(c);
              ac.abort();
            },
          },
        ),
      ).rejects.toMatchObject({ category: 'aborted' });
      expect(abortChunks).toEqual(['风起']);
      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      expect(await waitForPidExit(pid)).toBe(true);
    } finally {
      await kernel.stop();
    }
  });

  it('7. Context budget allocates 65536 for Antigravity/Gemini/Codex/dsh routes while keeping unknown local conservative', () => {
    vi.stubEnv('NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS', undefined);
    expect(resolveWriterContextBudgetTokens('antigravity-default', 'antigravity_local')).toBe(65536);
    expect(resolveWriterContextBudgetTokens('pro', 'antigravity_local')).toBe(65536);
    expect(resolveWriterContextBudgetTokens('flash', 'antigravity_local')).toBe(65536);
    expect(resolveWriterContextBudgetTokens('gemini-4-neon')).toBe(65536);
    expect(resolveWriterContextBudgetTokens('codex-default', 'codex_cli')).toBe(65536);
    expect(resolveWriterContextBudgetTokens('dsh-sdk-minimal', 'dsh_sdk')).toBe(65536);
    expect(resolveWriterContextBudgetTokens('unknown-local')).toBe(16384);
    expect(resolveWriterContextBudgetTokens('standin')).toBe(16384);
    expect(resolveWriterContextBudgetTokens('local/tiny', 'codex_cli')).toBe(16384);
  });

  it('8. Supports mixed-backend role routing and invalidates LookAhead fingerprint on local runtime changes', async () => {
    const mockAgy = createExecutableNodeWrapper(
      'mix-agy',
      `
      if (process.argv.includes('--version')) { console.log('agy 1.0'); process.exit(0); }
      process.stdin.resume();
      process.stdin.on('end', () => {
        console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: '来自 Antigravity 主笔的正文。' } }));
        console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '来自 Antigravity 主笔的正文。' } }));
      });
      `,
    );
    const mockCodex = createExecutableNodeWrapper(
      'mix-codex',
      `
      if (process.argv.includes('--version')) { console.log('codex 0.171'); process.exit(0); }
      process.stdin.resume();
      process.stdin.on('end', () => {
        console.log(JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '{"summary":"来自 Codex 后台秘书"}' } }));
        console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } }));
      });
      `,
    );

    const server = await createNovelHarnessServer({ dbPath: ':memory:', listen: false });
    try {
      const cfgRes = await server.dispatch('PUT', '/api/runtime/config', {
        activeMode: 'antigravity_local',
        providers: [
          {
            id: 'antigravity_local',
            name: 'Antigravity',
            type: 'antigravity_local',
            defaultModel: 'pro',
            binaryPath: mockAgy,
            runtimeMode: 'cli',
            reasoningEffort: 'medium',
            enabled: true,
          },
          {
            id: 'codex_cli',
            name: 'Codex',
            type: 'codex_cli',
            defaultModel: 'codex-default',
            binaryPath: mockCodex,
            runtimeMode: 'cli',
            reasoningEffort: 'low',
            enabled: true,
          },
        ],
        roleRoutes: {
          prose_renderer: {
            role: 'prose_renderer',
            providerId: 'antigravity_local',
            model: 'pro',
            temperature: 0.9,
            enablePrefixCache: true,
          },
          async_scribe: {
            role: 'async_scribe',
            providerId: 'codex_cli',
            model: 'codex-default',
            temperature: 0.2,
            enablePrefixCache: true,
          },
        },
      });
      expect(cfgRes.status).toBe(200);

      // Verify mixed execution
      const proseRes = await server.kernel.router.invokeStream({
        pluginId: 'test.mix.prose',
        role: 'prose_renderer',
        stablePrefixPrompt: 'sys',
        dynamicUserPrompt: '写正文',
      });
      expect(proseRes.telemetry.providerType).toBe('antigravity_local');
      expect(proseRes.text).toContain('Antigravity');

      const scribeRes = await server.kernel.router.invoke({
        pluginId: 'test.mix.scribe',
        role: 'async_scribe',
        stablePrefixPrompt: 'sys',
        dynamicUserPrompt: '提取摘要',
        jsonMode: true,
      });
      expect(scribeRes.telemetry.providerType).toBe('codex_cli');
      expect(scribeRes.text).toContain('Codex');

      // Fingerprint changes on reasoningEffort / binaryPath / runtimeMode / model edits
      const fp1 = server.kernel.router.getLookAheadGenerationFingerprint();
      await server.dispatch('PUT', '/api/runtime/config', {
        providers: [
          {
            id: 'antigravity_local',
            name: 'Antigravity',
            type: 'antigravity_local',
            defaultModel: 'pro',
            binaryPath: mockAgy,
            runtimeMode: 'cli',
            reasoningEffort: 'high',
            enabled: true,
          },
        ],
      });
      const fp2 = server.kernel.router.getLookAheadGenerationFingerprint();
      expect(fp2).not.toBe(fp1);

      // Server detection & test-provider endpoints
      const detectRes = await server.dispatch<{ runtimes: Array<{ providerId: string; ready: boolean }> }>(
        'GET',
        '/api/runtime/local-runtimes',
      );
      expect(detectRes.status).toBe(200);
      expect(detectRes.data.runtimes.map((r) => r.providerId)).toEqual(
        expect.arrayContaining(['antigravity_local', 'codex_cli', 'dsh_sdk']),
      );
      expect(detectRes.data.runtimes.find((r) => r.providerId === 'antigravity_local')?.ready).toBe(true);

      const testAgyRes = await server.dispatch<{ ok: boolean; type: string }>(
        'POST',
        '/api/runtime/test-provider',
        { providerId: 'antigravity_local' },
      );
      expect(testAgyRes.status).toBe(200);
      expect(testAgyRes.data.ok).toBe(true);
      expect(testAgyRes.data.type).toBe('antigravity_local');
    } finally {
      await server.close();
    }
  });

  it('9. Seamlessly loads legacy SQLite runtime_config without new local subscription providers', async () => {
    const dbFile = path.join(tempDir, 'legacy-v36.db');
    const legacyStore = new CanonStore(dbFile);
    const legacyConfig = {
      activeMode: 'openai_compat',
      pipelineVersion: 'v3',
      activeProfile: 'webnovel-flow',
      providers: [
        {
          id: 'standin',
          name: 'Standin',
          type: 'standin',
          defaultModel: 'standin-director-v1',
          enabled: true,
        },
        {
          id: 'deepseek',
          name: 'DeepSeek',
          type: 'openai_compat',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-legacy-saved-key-9999',
          defaultModel: 'deepseek-chat',
          enabled: true,
        },
        {
          id: 'dsh_sdk',
          name: 'DeepSeek Harness',
          type: 'dsh_sdk',
          dshProfile: 'sdk-minimal',
          defaultModel: 'dsh-sdk-minimal',
          enabled: true,
        },
      ],
      roleRoutes: {
        prose_renderer: {
          role: 'prose_renderer',
          providerId: 'deepseek',
          model: 'deepseek-chat',
          temperature: 0.9,
          enablePrefixCache: true,
        },
      },
      maxNgRetries: 2,
      lookAheadEnabled: true,
      aiBlacklistStrictness: 'standard',
    } as unknown as HarnessRuntimeConfig;

    legacyStore.saveRuntimeConfig(legacyConfig);
    legacyStore.close();

    const kernel = new NovelHarnessKernel({ dbPath: dbFile });
    try {
      const loaded = kernel.router.getConfig();
      expect(loaded.activeMode).toBe('openai_compat');
      expect(loaded.providers.find((p) => p.id === 'deepseek')?.apiKey).toBe('sk-legacy-saved-key-9999');
      expect(loaded.providers.find((p) => p.id === 'antigravity_local')?.type).toBe('antigravity_local');
      expect(loaded.providers.find((p) => p.id === 'codex_cli')?.type).toBe('codex_cli');
      expect(loaded.providers.find((p) => p.id === 'dsh_sdk')?.runtimeMode).toBe('auto');
      expect(loaded.roleRoutes.prose_renderer.providerId).toBe('deepseek');
    } finally {
      await kernel.stop();
    }
  });
});
