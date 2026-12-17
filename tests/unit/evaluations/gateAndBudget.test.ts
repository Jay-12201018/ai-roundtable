// @vitest-environment node
import fs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EVAL_API_KEY_ENV,
  EvalCliGateError,
  parseAndValidateCliArgs,
  sanitizeSensitiveText,
} from '../../../scripts/eval/schema';
import { loadBenchmarkSuite, runCli, runEvaluation, selectCases } from '../../../scripts/eval/runner';

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('eval CLI safety gates, budget circuit-breaker, and secret redaction', () => {
  it('refuses execution (exit code 2, 0 network requests) when neither --mock nor --paid-ok is passed, or when both are passed', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const errs: string[] = [];

    const code1 = await runCli([], { stderr: msg => errs.push(msg), stdout: () => {} });
    expect(code1).toBe(2);
    expect(errs.join('\n')).toContain('--mock');

    const errs2: string[] = [];
    const code2 = await runCli(['--mock', '--paid-ok'], { stderr: msg => errs2.push(msg), stdout: () => {} });
    expect(code2).toBe(2);
    expect(errs2.join('\n')).toContain('互斥');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects --paid-ok missing --max-tokens, unsupported providers (OpenAI/Anthropic/Gemini), mismatched modelPattern, missing env key, or CLI --api-key', () => {
    const validEnv = { [EVAL_API_KEY_ENV]: 'test-eval-credential-placeholder' };

    // 缺 --max-tokens
    expect(() =>
      parseAndValidateCliArgs(['--paid-ok', '--provider', 'deepseek', '--model', 'deepseek-flash'], validEnv),
    ).toThrowError(EvalCliGateError);

    // 严禁 OpenAI / Anthropic / Gemini
    for (const forbidden of ['openai', 'anthropic', 'gemini', 'custom-relay']) {
      expect(() =>
        parseAndValidateCliArgs(
          ['--paid-ok', '--provider', forbidden, '--model', 'gpt-4o', '--max-tokens', '10000'],
          validEnv,
        ),
      ).toThrowError(EvalCliGateError);
    }

    // 模型名不符合对应服务 modelPattern 或属于受限专用词
    expect(() =>
      parseAndValidateCliArgs(
        ['--paid-ok', '--provider', 'deepseek', '--model', 'gpt-4o', '--max-tokens', '10000'],
        validEnv,
      ),
    ).toThrowError(EvalCliGateError);
    expect(() =>
      parseAndValidateCliArgs(
        ['--paid-ok', '--provider', 'deepseek', '--model', 'deepseek-tts', '--max-tokens', '10000'],
        validEnv,
      ),
    ).toThrowError(EvalCliGateError);

    // 缺环境变量 Key
    expect(() =>
      parseAndValidateCliArgs(
        ['--paid-ok', '--provider', 'deepseek', '--model', 'deepseek-flash', '--max-tokens', '10000'],
        {},
      ),
    ).toThrowError(EvalCliGateError);

    // 禁止命令行明文 --api-key
    expect(() =>
      parseAndValidateCliArgs(
        ['--paid-ok', '--provider', 'deepseek', '--model', 'deepseek-flash', '--max-tokens', '10000', '--api-key', 'secret'],
        validEnv,
      ),
    ).toThrowError(EvalCliGateError);

    // 合法 8 家服务与别名映射通过门禁
    const glmParsed = parseAndValidateCliArgs(
      ['--paid-ok', '--provider', 'zhipu', '--model', 'glm-5.3', '--max-tokens', '50000'],
      validEnv,
    );
    expect(glmParsed.kind === 'run' && glmParsed.providerId).toBe('glm');

    const ernieParsed = parseAndValidateCliArgs(
      ['--paid-ok', '--provider', 'baidu', '--model', 'ernie-5.1', '--max-tokens', '50000'],
      validEnv,
    );
    expect(ernieParsed.kind === 'run' && ernieParsed.providerId).toBe('ernie');
  });

  it('refuses writing --out into protected app userData or trial profile folders', async () => {
    const protectedTarget =
      process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support', 'ai-roundtable', 'evil-out')
        : join(homedir(), '.config', 'ai-roundtable', 'evil-out');

    const parsed = parseAndValidateCliArgs(['--mock', '--cases', 'S01', '--out', protectedTarget], {});
    expect(parsed.kind).toBe('run');
    if (parsed.kind === 'run') {
      await expect(runEvaluation(parsed, { repoRoot: resolve(process.cwd()) })).rejects.toThrowError(EvalCliGateError);
    }
  });

  it('circuit-breaks immediately on --max-tokens budget exhaustion with stoppedReason="token_budget_reached" and redacts secrets', async () => {
    const outDir = fs.mkdtempSync(join(tmpdir(), 'eval-budget-test-'));
    tempDirs.push(outDir);
    const outPrefix = join(outDir, 'budget-report');

    const secretToken = ['sk', 'eval', 'supersecret', 'leak', 'token', '123456'].join('-');
    const parsed = parseAndValidateCliArgs(
      ['--mock', '--cases', 'C01,C02,C03', '--max-tokens', '1200', '--out', outPrefix],
      {},
    );
    expect(parsed.kind).toBe('run');
    if (parsed.kind !== 'run') return;

    const output = await runEvaluation(
      { ...parsed, apiKey: secretToken },
      {
        repoRoot: resolve(process.cwd()),
        baselineExecutors: {
          'single-direct': async item => ({
            caseId: item.id,
            category: item.category,
            baseline: 'single-direct',
            status: 'completed',
            calls: 1,
            reportedUsageCalls: 1,
            unknownUsageCalls: 0,
            cacheReportedCalls: 0,
            inputTokens: 400,
            outputTokens: 100,
            cacheHitTokens: null,
            cacheReportedInputTokens: 0,
            latencyMs: 10,
            finalAnswer: `包含回显密钥 ${secretToken} 与 Bearer mytokenvalue123456`,
          }),
          'single-critique': async item => ({
            caseId: item.id,
            category: item.category,
            baseline: 'single-critique',
            status: 'completed',
            calls: 2,
            reportedUsageCalls: 2,
            unknownUsageCalls: 0,
            cacheReportedCalls: 0,
            inputTokens: 600,
            outputTokens: 200,
            cacheHitTokens: null,
            cacheReportedInputTokens: 0,
            latencyMs: 20,
            finalAnswer: 'critique done',
          }),
          'roundtable-blind': async item => {
            throw new Error(`roundtable-blind 不应在已超 1300 >= 1200 预算后被调用 (${item.id})`);
          },
        },
      },
    );

    expect(output.report.metadata.stoppedReason).toBe('token_budget_reached');
    expect(output.report.metadata.consumedTokens).toBe(1300);
    expect(output.report.metadata.skippedCaseIds).toEqual(['C02', 'C03']);

    // C01 的 roundtable-blind 标记为 budget_stopped
    const c01Rb = output.report.results.find(r => r.caseId === 'C01' && r.baseline === 'roundtable-blind');
    expect(c01Rb?.status).toBe('budget_stopped');
    expect(output.report.summary.incompleteCaseIds).toEqual(['C01']);

    // 密钥绝不泄漏到 JSON 文件或 Markdown 报告
    const writtenJson = fs.readFileSync(output.jsonPath, 'utf8');
    const writtenMd = fs.readFileSync(output.mdPath, 'utf8');
    expect(writtenJson).not.toContain(secretToken);
    expect(writtenMd).not.toContain(secretToken);
    expect(writtenJson).not.toContain('mytokenvalue123456');
    expect(sanitizeSensitiveText(`Bearer ${secretToken}`, [secretToken])).toBe('Bearer [REDACTED]');
  });

  it('filters cases accurately by --category and --max-cases and rejects invalid --cases or --category', () => {
    const suite = loadBenchmarkSuite(resolve(process.cwd()));
    const parsedCat = parseAndValidateCliArgs(['--mock', '--category', 'prd-audit', '--max-cases', '2'], {});
    expect(parsedCat.kind).toBe('run');
    if (parsedCat.kind === 'run') {
      const picked = selectCases(suite, parsedCat);
      expect(picked.map(c => c.id)).toEqual(['P01', 'P02']);
    }

    const parsedBadCase = parseAndValidateCliArgs(['--mock', '--cases', 'X99'], {});
    if (parsedBadCase.kind === 'run') {
      expect(() => selectCases(suite, parsedBadCase)).toThrowError(EvalCliGateError);
    }

    expect(() => parseAndValidateCliArgs(['--mock', '--category', 'unknown-cat'], {})).toThrowError(EvalCliGateError);
  });
});
