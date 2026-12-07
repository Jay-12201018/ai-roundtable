// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompatibleProvider } from '../../../src/main/providers/compatible/CompatibleProvider';
import { catalogServiceAt, reasoningBodyOf, reasoningSupportOf, serviceCatalog } from '../../../src/shared/serviceCatalog';
import { reasoningEffortValues, type ReasoningEffort } from '../../../src/shared/schemas/provider';
import { chunk, sse, collect } from './compatible/fixtures';

const serviceById = (id: string) => serviceCatalog.find(service => service.id === id)!;

afterEach(() => vi.restoreAllMocks());

describe('D182 reasoningSupportOf and reasoningBodyOf across 8 Chinese vendors', () => {
  it('maps DeepSeek models across all 7 levels and keeps discovered models safe', () => {
    const deepseek = serviceById('deepseek');
    expect(reasoningSupportOf(deepseek, 'deepseek-flash')).toEqual({ adjustable: true, canDisable: true });
    expect(reasoningSupportOf(deepseek, 'deepseek-v4-pro')).toEqual({ adjustable: true, canDisable: true });
    expect(reasoningSupportOf(deepseek, 'deepseek-discovered')).toEqual({ adjustable: false, canDisable: false });

    expect(reasoningBodyOf(deepseek, 'deepseek-flash', 'auto')).toEqual({ effective: 'default' });
    expect(reasoningBodyOf(deepseek, 'deepseek-flash', 'off')).toEqual({ body: { thinking: { type: 'disabled' } }, effective: 'off' });
    expect(reasoningBodyOf(deepseek, 'deepseek-flash', 'low')).toEqual({ body: { thinking: { type: 'enabled' }, reasoning_effort: 'low' }, effective: 'low' });
    expect(reasoningBodyOf(deepseek, 'deepseek-flash', 'medium')).toEqual({ body: { thinking: { type: 'enabled' }, reasoning_effort: 'medium' }, effective: 'medium' });
    expect(reasoningBodyOf(deepseek, 'deepseek-flash', 'high')).toEqual({ body: { thinking: { type: 'enabled' }, reasoning_effort: 'high' }, effective: 'high' });
    expect(reasoningBodyOf(deepseek, 'deepseek-flash', 'xhigh')).toEqual({ body: { thinking: { type: 'enabled' }, reasoning_effort: 'max' }, effective: 'max' });
    expect(reasoningBodyOf(deepseek, 'deepseek-flash', 'max')).toEqual({ body: { thinking: { type: 'enabled' }, reasoning_effort: 'max' }, effective: 'max' });
    expect(reasoningBodyOf(deepseek, 'deepseek-discovered', 'high')).toEqual({ effective: 'default', unsupported: true });
  });

  it('maps Doubao, Qwen, Kimi, GLM, Ernie, Hunyuan, and MiniMax accurately without 400 risks', () => {
    const doubao = serviceById('doubao');
    expect(reasoningBodyOf(doubao, 'doubao-seed-2-1-pro-260915', 'off')).toEqual({ body: { thinking: { type: 'disabled' } }, effective: 'off' });
    expect(reasoningBodyOf(doubao, 'doubao-seed-2-1-pro-260915', 'xhigh')).toEqual({ body: { thinking: { type: 'enabled' }, reasoning_effort: 'high' }, effective: 'high' });

    const qwen = serviceById('qwen');
    expect(reasoningBodyOf(qwen, 'qwen3.8-max', 'off')).toEqual({ body: { enable_thinking: false }, effective: 'off' });
    expect(reasoningBodyOf(qwen, 'qwen3.8-max', 'low')).toEqual({ body: { enable_thinking: true, thinking_budget: 1024 }, effective: 'low' });
    expect(reasoningBodyOf(qwen, 'qwen3.8-max', 'medium')).toEqual({ body: { enable_thinking: true, thinking_budget: 4096 }, effective: 'medium' });
    expect(reasoningBodyOf(qwen, 'qwen3.8-max', 'high')).toEqual({ body: { enable_thinking: true, thinking_budget: 12288 }, effective: 'high' });
    expect(reasoningBodyOf(qwen, 'qwen3.8-max', 'xhigh')).toEqual({ body: { enable_thinking: true, thinking_budget: 24576 }, effective: 'xhigh' });
    expect(reasoningBodyOf(qwen, 'qwen3.8-max', 'max')).toEqual({ body: { enable_thinking: true }, effective: 'max' });
    expect(reasoningBodyOf(qwen, 'qwen-max', 'high')).toEqual({ effective: 'default', unsupported: true });

    const kimi = serviceById('kimi');
    expect(reasoningSupportOf(kimi, 'kimi-k3.1-pro')).toEqual({ adjustable: true, canDisable: false });
    expect(reasoningBodyOf(kimi, 'kimi-k3.1-pro', 'off')).toEqual({ effective: 'default', unsupported: true });
    expect(reasoningBodyOf(kimi, 'kimi-k3.1-pro', 'medium')).toEqual({ body: { reasoning_effort: 'medium' }, effective: 'medium' });
    expect(reasoningBodyOf(kimi, 'kimi-k3.1-pro', 'max')).toEqual({ body: { reasoning_effort: 'high' }, effective: 'high' });

    const glm = serviceById('glm');
    expect(reasoningSupportOf(glm, 'glm-5.3')).toEqual({ adjustable: true, canDisable: false });
    expect(reasoningBodyOf(glm, 'glm-5.3', 'off')).toEqual({ effective: 'default', unsupported: true });
    expect(reasoningBodyOf(glm, 'glm-5.3', 'xhigh')).toEqual({ body: { reasoning_effort: 'max' }, effective: 'max' });
    expect(reasoningSupportOf(glm, 'glm-5.2')).toEqual({ adjustable: true, canDisable: true });
    expect(reasoningBodyOf(glm, 'glm-5.2', 'off')).toEqual({ body: { thinking: { type: 'disabled' } }, effective: 'off' });
    expect(reasoningBodyOf(glm, 'glm-5.2', 'medium')).toEqual({ body: { thinking: { type: 'enabled' }, reasoning_effort: 'high' }, effective: 'high' });
    expect(reasoningBodyOf(glm, 'glm-4.7', 'high')).toEqual({ effective: 'default', unsupported: true });

    const ernie = serviceById('ernie');
    expect(reasoningSupportOf(ernie, 'ernie-5.1')).toEqual({ adjustable: false, canDisable: false });
    for (const level of reasoningEffortValues.filter(v => v !== 'auto')) {
      expect(reasoningBodyOf(ernie, 'ernie-5.1', level)).toEqual({ effective: 'default', unsupported: true });
    }

    const hunyuan = serviceById('hunyuan');
    expect(reasoningBodyOf(hunyuan, 'hy4', 'off')).toEqual({ body: { thinking: { type: 'disabled' } }, effective: 'off' });
    expect(reasoningBodyOf(hunyuan, 'hy4', 'xhigh')).toEqual({ body: { thinking: { type: 'enabled' }, reasoning_effort: 'high' }, effective: 'high' });
    expect(reasoningBodyOf(hunyuan, 'hy-vision-2.0-instruct', 'high')).toEqual({ effective: 'default', unsupported: true });

    const minimax = serviceById('minimax');
    expect(reasoningSupportOf(minimax, 'MiniMax-M3.1-Flash')).toEqual({ adjustable: true, canDisable: false });
    expect(reasoningBodyOf(minimax, 'MiniMax-M3.1-Flash', 'off')).toEqual({ effective: 'default', unsupported: true });
    expect(reasoningBodyOf(minimax, 'MiniMax-M3.1-Flash', 'high')).toEqual({ body: { reasoning_effort: 'high' }, effective: 'high' });
    expect(reasoningSupportOf(minimax, 'MiniMax-M3')).toEqual({ adjustable: true, canDisable: true });
    expect(reasoningBodyOf(minimax, 'MiniMax-M3', 'off')).toEqual({ body: { thinking: { type: 'disabled' } }, effective: 'off' });
  });
});

describe('CompatibleProvider reasoningEffort request wiring', () => {
  const sendWith = async (serviceId: string, modelId: string, effort?: ReasoningEffort, fastReply?: true) => {
    const service = serviceById(serviceId);
    const bodies: Array<Record<string, unknown>> = [];
    const provider = new CompatibleProvider({
      configuration: {
        id: `p-${serviceId}`,
        name: service.name,
        kind: 'compatible',
        baseUrl: service.baseUrl,
        enabled: true,
        isDefault: true,
        defaultModelId: modelId,
        customModels: [],
        keyReference: { id: 'k' },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      confirmedBaseUrl: service.baseUrl,
      resolveKey: async () => 'fixture-key-only',
      fastReplyBody: m => (service.models.find(item => item.id === m)?.fastReply ? service.fastReplyBody : undefined),
      reasoningBody: (m, e) => reasoningBodyOf(catalogServiceAt(serviceCatalog, service.baseUrl), m, e),
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>);
        return sse(chunk('ok'), chunk(null, 'stop'), '[DONE]');
      },
    });
    await collect(provider.streamChat({
      requestId: 'req-1',
      modelId,
      messages: [{ role: 'user', content: 'hi' }],
      outputTokenLimit: 128,
      ...(fastReply ? { fastReply } : {}),
      ...(effort ? { reasoningEffort: effort } : {}),
    }));
    return bodies[0]!;
  };

  it('merges vendor reasoning fields for DeepSeek and Qwen, and omits extra fields for unsupported models', async () => {
    const deepseekBody = await sendWith('deepseek', 'deepseek-flash', 'xhigh', true);
    expect(deepseekBody).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'enabled' },
      reasoning_effort: 'max',
    });

    const qwenBody = await sendWith('qwen', 'qwen3.8-max', 'high');
    expect(qwenBody).toMatchObject({
      model: 'qwen3.8-max',
      enable_thinking: true,
      thinking_budget: 12288,
    });

    const qwenOff = await sendWith('qwen', 'qwen3.8-max', 'off');
    expect(qwenOff).toMatchObject({
      model: 'qwen3.8-max',
      enable_thinking: false,
    });
    expect(qwenOff).not.toHaveProperty('thinking_budget');

    // Unsupported model (kimi with off, or ernie with high) emits no extra fields even if fastReply is passed
    const kimiOff = await sendWith('kimi', 'kimi-k3.1-pro', 'off', true);
    expect(Object.keys(kimiOff).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'stream_options']);

    const ernieHigh = await sendWith('ernie', 'ernie-5.1', 'high');
    expect(Object.keys(ernieHigh).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'stream_options']);
  });

  it('preserves fastReplyBody when reasoningEffort is omitted or auto', async () => {
    const autoFast = await sendWith('deepseek', 'deepseek-flash', 'auto', true);
    expect(autoFast).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
    });
    expect(autoFast).not.toHaveProperty('reasoning_effort');

    const omittedFast = await sendWith('qwen', 'qwen3.8-flash', undefined, true);
    expect(omittedFast).toMatchObject({
      model: 'qwen3.8-flash',
      enable_thinking: false,
    });

    const autoNormal = await sendWith('deepseek', 'deepseek-flash', 'auto');
    expect(Object.keys(autoNormal).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'stream_options']);
  });
});
