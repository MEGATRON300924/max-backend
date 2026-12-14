import { describe, expect, it } from 'vitest';
import { createToolCallBudget, reserveToolCall } from './agent-execution-policy.service.js';

describe('MAX agent execution policy', () => {
  it('creates a bounded per-turn budget', () => {
    expect(createToolCallBudget(3)).toMatchObject({ maxCalls: 3, usedCalls: 0 });
    expect(() => createToolCallBudget(0)).toThrow('between 1 and 100');
    expect(() => createToolCallBudget(101)).toThrow('between 1 and 100');
  });

  it('allows unique calls and reports remaining capacity', () => {
    const budget = createToolCallBudget(2);
    expect(reserveToolCall(budget, 'browser.search', { query: 'Next.js docs' })).toEqual({ allowed: true, remaining: 1 });
    expect(reserveToolCall(budget, 'browser.open', { url: 'https://nextjs.org/docs' })).toEqual({ allowed: true, remaining: 0 });
  });

  it('detects duplicate calls even when object key order differs', () => {
    const budget = createToolCallBudget(4);
    expect(reserveToolCall(budget, 'calendar.events', { timeMin: 'a', timeMax: 'b' }).allowed).toBe(true);
    expect(reserveToolCall(budget, 'calendar.events', { timeMax: 'b', timeMin: 'a' })).toMatchObject({
      allowed: false, reason: 'DUPLICATE_TOOL_CALL', remaining: 3
    });
    expect(budget.usedCalls).toBe(1);
  });

  it('stops new tool calls after the per-turn budget is exhausted', () => {
    const budget = createToolCallBudget(1);
    reserveToolCall(budget, 'browser.search', { query: 'one' });
    expect(reserveToolCall(budget, 'browser.search', { query: 'two' })).toMatchObject({
      allowed: false, reason: 'TOOL_CALL_BUDGET_EXCEEDED', remaining: 0
    });
  });

  it('does not treat different argument arrays as equivalent', () => {
    const budget = createToolCallBudget(3);
    reserveToolCall(budget, 'example', { ids: ['a', 'b'] });
    expect(reserveToolCall(budget, 'example', { ids: ['b', 'a'] }).allowed).toBe(true);
  });
});
