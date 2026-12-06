import { describe, expect, it } from 'vitest';
import { distillDiscussionTitle, sanitizeDiscussionTitle } from '../../src/main/services/distillTitle';
import { RUN_TITLE_MAX_CHARS } from '../../src/shared/schemas/run';

describe('distillDiscussionTitle & sanitizeDiscussionTitle', () => {
  it('returns an empty string for empty, whitespace-only, or punctuation-only input', () => {
    expect(distillDiscussionTitle('')).toBe('');
    expect(distillDiscussionTitle('   \n\t  ')).toBe('');
    expect(distillDiscussionTitle('。。。！？   ')).toBe('');
    expect(sanitizeDiscussionTitle('  \n  ')).toBe('');
  });

  it('keeps short meaningful prompts intact while trimming trailing punctuation and extra whitespace', () => {
    expect(distillDiscussionTitle('集合开会！')).toBe('集合开会');
    expect(distillDiscussionTitle('  周末去哪玩？  ')).toBe('周末去哪玩');
    expect(distillDiscussionTitle('React 和 Vue 怎么选？')).toBe('React 和 Vue 怎么选');
  });

  it('strips leading spoken fillers without damaging real topic words', () => {
    expect(distillDiscussionTitle('帮我设计一个校园跑腿平台')).toBe('设计一个校园跑腿平台');
    expect(distillDiscussionTitle('请问各位，我想问一下怎么给 Electron 做自动更新？')).toBe('怎么给 Electron 做自动更新');
    expect(distillDiscussionTitle('麻烦大家一起讨论一下权限模型改造方案')).toBe('权限模型改造方案');
    expect(distillDiscussionTitle('@林舟 帮我看下这个登录接口的并发安全问题')).toBe('这个登录接口的并发安全问题');
    // Must not strip "请" or "讨论" when part of a compound noun/verb.
    expect(distillDiscussionTitle('请假流程怎么优化？')).toBe('请假流程怎么优化');
    expect(distillDiscussionTitle('请求超时后的重试策略怎么定？')).toBe('请求超时后的重试策略怎么定');
    expect(distillDiscussionTitle('讨论区权限设计方案')).toBe('讨论区权限设计方案');
    // Short @mention stays intact when stripping would leave too little text.
    expect(distillDiscussionTitle('@林舟 在吗？')).toBe('@林舟 在吗');
  });

  it('skips a pure greeting first sentence and takes the real topic sentence', () => {
    expect(distillDiscussionTitle('大家好！我想了解一下 Redis AOF 和 RDB 的区别。')).toBe('Redis AOF 和 RDB 的区别');
    expect(distillDiscussionTitle('梳理支付回调幂等性\n第二行补充：需要在分布式锁外层加唯一索引，以及异常告警机制')).toBe('梳理支付回调幂等性');
  });

  it('shortens long prompts cleanly at natural clause boundaries within 8-24 chars and never exceeds RUN_TITLE_MAX_CHARS', () => {
    const withClause = '收敛校园跑腿第一阶段试点的范围、核心流程与异常兜底方案，并顺便评估一下夜间服务费的合理性。';
    const distilledClause = distillDiscussionTitle(withClause);
    expect(distilledClause).toBe('收敛校园跑腿第一阶段试点的范围');
    expect(distilledClause.length).toBeGreaterThanOrEqual(8);
    expect(distilledClause.length).toBeLessThanOrEqual(24);

    const noClauseLong = '我们一起来详细探讨一下下一代多智能体协作工作台的实时上下文压缩存储与检索架构方案';
    const distilledNoClause = distillDiscussionTitle(noClauseLong);
    expect(distilledNoClause.length).toBeLessThanOrEqual(24);
    expect(distilledNoClause.endsWith('…')).toBe(true);

    const emojiPrompt = '帮助设计 🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀 火箭发射监控大屏';
    const distilledEmoji = distillDiscussionTitle(emojiPrompt);
    expect(distilledEmoji.length).toBeLessThanOrEqual(RUN_TITLE_MAX_CHARS);
    expect(distilledEmoji).not.toContain('\uFFFD');
  });

  it('sanitizes model-supplied topic strings within RUN_TITLE_MAX_CHARS without losing meaning', () => {
    expect(sanitizeDiscussionTitle('  校园跑腿试点方案对比。  ')).toBe('校园跑腿试点方案对比');
    const longTopic = '超长主题'.repeat(20);
    const cleaned = sanitizeDiscussionTitle(longTopic);
    expect(cleaned.length).toBeLessThanOrEqual(RUN_TITLE_MAX_CHARS);
    expect(cleaned.endsWith('…')).toBe(true);
  });
});
