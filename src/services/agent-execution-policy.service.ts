export type ToolCallBudget = {
  maxCalls: number;
  usedCalls: number;
  seenCalls: Set<string>;
};

export type ToolCallDecision =
  | { allowed: true; remaining: number }
  | { allowed: false; reason: 'DUPLICATE_TOOL_CALL' | 'TOOL_CALL_BUDGET_EXCEEDED'; remaining: number };

export function createToolCallBudget(maxCalls = 12): ToolCallBudget {
  if (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > 100) {
    throw new Error('Tool-call budget must be an integer between 1 and 100.');
  }
  return { maxCalls, usedCalls: 0, seenCalls: new Set<string>() };
}

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonicalize(record[key])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Reserve one model-issued tool call before any connector action or confirmation
 * is created. The budget is per user turn and prevents duplicate side effects.
 */
export function reserveToolCall(
  budget: ToolCallBudget,
  name: string,
  args: Record<string, unknown>
): ToolCallDecision {
  const key = name + ':' + canonicalize(args);
  if (budget.seenCalls.has(key)) {
    return { allowed: false, reason: 'DUPLICATE_TOOL_CALL', remaining: Math.max(0, budget.maxCalls - budget.usedCalls) };
  }
  if (budget.usedCalls >= budget.maxCalls) {
    return { allowed: false, reason: 'TOOL_CALL_BUDGET_EXCEEDED', remaining: 0 };
  }
  budget.seenCalls.add(key);
  budget.usedCalls += 1;
  return { allowed: true, remaining: budget.maxCalls - budget.usedCalls };
}
