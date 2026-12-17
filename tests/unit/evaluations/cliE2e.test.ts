// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EvalMockProvider } from '../../../scripts/eval/evalMockProvider';
import { loadBenchmarkSuite, runCli } from '../../../scripts/eval/runner';

const tempDirs: string[] = [];
const repoRoot = resolve(process.cwd());

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('eval CLI end-to-end mock pipeline (real Database + RunService + CompatibleProvider SSE)', () => {
  it('executes single-direct, single-critique, and real blindMode RunService roundtable across all 4 categories', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const outDir = fs.mkdtempSync(join(tmpdir(), 'eval-cli-e2e-'));
    tempDirs.push(outDir);
    const outPrefix = join(outDir, 'e2e-report');
    const logs: string[] = [];

    const code = await runCli(
      ['--mock', '--cases', 'C01,P01,T01,S01', '--out', outPrefix],
      {
        repoRoot,
        stdout: line => logs.push(line),
        stderr: line => logs.push(line),
      },
    );

    expect(code).toBe(0);
    // 全程零真实网络请求
    expect(fetchSpy).not.toHaveBeenCalled();

    const json = JSON.parse(fs.readFileSync(`${outPrefix}.json`, 'utf8'));
    const md = fs.readFileSync(`${outPrefix}.md`, 'utf8');

    expect(json.metadata.mode).toBe('mock');
    expect(json.metadata.stoppedReason).toBe('completed');
    expect(json.summary.fairComparisonCaseIds).toEqual(['C01', 'P01', 'T01', 'S01']);

    // 确认 roundtable-blind 4 题全部真正触发了 RunService 并行盲答批处理与 SQLite request_usage 落库
    const rbRows = json.results.filter((r: { baseline: string }) => r.baseline === 'roundtable-blind');
    expect(rbRows).toHaveLength(4);
    for (const row of rbRows) {
      expect(row.status).toBe('completed');
      expect(row.blindBatchExecuted).toBe(true);
      expect(row.calls).toBe(4);
      expect(row.round1Speakers).toHaveLength(3);
      expect(row.round1Speakers.map((s: { speaker: string }) => s.speaker).sort()).toEqual([
        '工程与安全审计',
        '架构审视',
        '综合定稿',
      ]);
      expect(row.inputTokens).toBeGreaterThan(0);
      expect(row.outputTokens).toBeGreaterThan(0);
    }

    expect(md).toContain('MOCK REHEARSAL');
    expect(md).toContain('简单直答对照反例专章');
    expect(md).toContain('待人工评分');
  });

  it('implements ProviderAdapter contract directly on EvalMockProvider without touching src/main/providers/mock', async () => {
    const suite = loadBenchmarkSuite(repoRoot);
    const provider = new EvalMockProvider({ cases: suite.cases, tokenDelayMs: 0 });
    const conn = await provider.testConnection({ requestId: 'req-conn', level: 'generation', modelId: 'deepseek-flash' });
    expect(conn).toEqual({ requestId: 'req-conn', level: 'generation', ok: true });

    const chunks: string[] = [];
    let sawUsage = false;
    let sawFinish = false;
    for await (const chunk of provider.streamChat({
      requestId: 'req-stream',
      modelId: 'deepseek-flash',
      outputTokenLimit: 512,
      messages: [{ role: 'user', content: suite.cases[0]!.prompt }],
    })) {
      chunks.push(chunk.type);
      if (chunk.type === 'usage') sawUsage = true;
      if (chunk.type === 'finish') sawFinish = true;
    }
    expect(chunks[0]).toBe('start');
    expect(sawUsage).toBe(true);
    expect(sawFinish).toBe(true);
  });

  it('reports "未上报" instead of 0% when provider omits cacheHitTokens, and counts injected failures honestly', async () => {
    const outDir = fs.mkdtempSync(join(tmpdir(), 'eval-cli-edges-'));
    tempDirs.push(outDir);
    const outPrefix = join(outDir, 'edges-report');

    const code = await runCli(
      ['--mock', '--cases', 'C01,P01', '--out', outPrefix],
      {
        repoRoot,
        mockOptions: {
          omitCacheUsage: true,
          failCaseIds: new Set(['C01']),
        },
        stdout: () => {},
        stderr: () => {},
      },
    );

    expect(code).toBe(0);
    const json = JSON.parse(fs.readFileSync(`${outPrefix}.json`, 'utf8'));
    const md = fs.readFileSync(`${outPrefix}.md`, 'utf8');

    for (const key of ['single-direct', 'single-critique', 'roundtable-blind'] as const) {
      expect(json.summary.baselines[key].cacheHitRate).toBeNull();
      expect(json.summary.baselines[key].failureRate).toBeCloseTo(0.5);
    }
    expect(md).toContain('未上报');
  });

  it('runs the real electron-node cli.cjs launcher: rejects empty args (exit 2) and completes --mock subset (exit 0) without temp js artifacts', () => {
    const electronNode = join(repoRoot, 'scripts/electron-node.cjs');
    const cliCjs = join(repoRoot, 'scripts/eval/cli.cjs');

    const gateRes = spawnSync(process.execPath, [electronNode, cliCjs], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(gateRes.status).toBe(2);
    expect(gateRes.stderr).toContain('已拒绝');

    const outDir = fs.mkdtempSync(join(tmpdir(), 'eval-subprocess-'));
    tempDirs.push(outDir);
    const outPrefix = join(outDir, 'sub-report');

    const mockRes = spawnSync(
      process.execPath,
      [electronNode, cliCjs, '--mock', '--cases', 'C01,S01', '--out', outPrefix],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 20000,
      },
    );
    expect(mockRes.status).toBe(0);
    expect(fs.existsSync(`${outPrefix}.json`)).toBe(true);
    expect(fs.existsSync(`${outPrefix}.md`)).toBe(true);
    expect(fs.existsSync(join(repoRoot, 'scripts/eval/.eval-runner.cjs'))).toBe(false);
  });
});
