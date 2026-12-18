import { describe, expect, it } from 'vitest';
import { MAX_CODE_PRODUCT_GUIDANCE } from './product-knowledge.service.js';

describe('MAX Code product guidance', () => {
  it('contains the official product and subscription destinations', () => {
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('https://www.max-ai.name.ng/code');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('https://api.max-ai.name.ng/subscription');
  });

  it('states the configured regional prices and distinguishes the add-on', () => {
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('standalone MAX Code costs ₦5,000');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('eligible existing-subscriber MAX Code add-on costs ₦550');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('standalone MAX Code costs $5.99');
  });

  it('states MAX Auth usage allowances and keeps account status authoritative', () => {
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('standalone MAX Code = 500 coding requests per month');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('MAX Code add-on = 100 coding requests per month');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('MAX One includes 1,000 coding requests per month');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('live MAX Auth entitlement is authoritative');
  });

  it('explains in-product usage without inventing an IDE requirement', () => {
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('open MAX Chat, turn on MAX Code');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('VS Code');
  });

  it('provides verified TTFL founder and CEO context', () => {
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('Zion Opaaje is its founder and CEO');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('The Tron Forge Limited (TTFL)');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('Do not say the company leadership is unknown');
  });

  it('requires honest web research when company facts are not in trusted context', () => {
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('MUST invoke browser_search');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('MAX Browser Google Search grounding');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('not only company or people questions');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('could not find a reliable source that answers the question');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('do not fill gaps with guesses');
    expect(MAX_CODE_PRODUCT_GUIDANCE).toContain('never claim or imply that a web search was performed');
  });
});
