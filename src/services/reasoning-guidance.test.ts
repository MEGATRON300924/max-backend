import { describe, expect, it } from 'vitest';
import { isHealthRelatedRequest, MAX_REASONING_GUIDANCE } from './reasoning-guidance.js';

describe('isHealthRelatedRequest', () => {
  it('does not classify technical diagnosis as a medical request', () => {
    expect(isHealthRelatedRequest('Explain the diagnosis of this GitHub repository inspection failure.')).toBe(false);
    expect(isHealthRelatedRequest('Can you diagnose why my deployment is failing?')).toBe(false);
    expect(isHealthRelatedRequest('We need to diagnose a database deadlock.')).toBe(false);
  });

  it('still recognises clearly medical requests', () => {
    expect(isHealthRelatedRequest('I need a diagnosis for these symptoms.')).toBe(true);
    expect(isHealthRelatedRequest('What could cause a fever and headache?')).toBe(true);
    expect(isHealthRelatedRequest('Explain a medical diagnosis of diabetes.')).toBe(true);
    expect(isHealthRelatedRequest('I need help understanding healthcare options.')).toBe(true);
  });

  it('does not trigger on the word diagnosis alone', () => {
    expect(isHealthRelatedRequest('What does diagnosis mean in this engineering report?')).toBe(false);
  });
});

describe('MAX_REASONING_GUIDANCE', () => {
  it('requires contextual understanding, forward planning, candid feedback, and concise rationale', () => {
    expect(MAX_REASONING_GUIDANCE).toContain('interpret the whole latest message');
    expect(MAX_REASONING_GUIDANCE).toContain('Think ahead before choosing an approach');
    expect(MAX_REASONING_GUIDANCE).toContain('not agreeable by default');
    expect(MAX_REASONING_GUIDANCE).toContain('Do not expose hidden chain-of-thought');
    expect(MAX_REASONING_GUIDANCE).toContain('do not merely copy, paste, or lightly reword');
    expect(MAX_REASONING_GUIDANCE).toContain('For business and professional work');
    expect(MAX_REASONING_GUIDANCE).toContain('act as a patient, rigorous tutor');
  });
});

describe('public person lookup guidance', () => {
  it('requires Knowledge Graph identity matching and independent public sources', () => {
    expect(MAX_REASONING_GUIDANCE).toContain('PUBLIC PERSON LOOKUPS');
    expect(MAX_REASONING_GUIDANCE).toContain('exact full-name Person match');
    expect(MAX_REASONING_GUIDANCE).toContain('guest and authenticated WebChat');
  });
});

describe('progressive task update guidance', () => {
  it('requires timely, evidence-based updates during multi-step tool work', () => {
    expect(MAX_REASONING_GUIDANCE).toContain('PROGRESSIVE TASK UPDATES');
    expect(MAX_REASONING_GUIDANCE).toContain('specific verified finding');
    expect(MAX_REASONING_GUIDANCE).toContain('Do not narrate every trivial tool call');
    expect(MAX_REASONING_GUIDANCE).toContain('same assistant response');
    expect(MAX_REASONING_GUIDANCE).toContain('Do not expose hidden chain-of-thought');
  });
});
