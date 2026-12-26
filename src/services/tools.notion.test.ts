import { describe, expect, it } from 'vitest';
import { getGeminiTools, listTools, validateToolInput } from './tools.service.js';

describe('Notion tools', () => {
  it('registers read tools without confirmation', () => {
    for (const name of ['notion.search', 'notion.page.get', 'notion.blocks.list', 'notion.data_source.query']) {
      expect(listTools().find((tool) => tool.name === name)?.requiresConfirmation).toBe(false);
    }
  });

  it('requires confirmation for all Notion writes', () => {
    for (const name of ['notion.blocks.append', 'notion.block.update', 'notion.page.create', 'notion.page.update']) {
      expect(listTools().find((tool) => tool.name === name)?.requiresConfirmation).toBe(true);
    }
  });

  it('does not expose private Notion tools in shared family conversations', () => {
    expect(getGeminiTools('family').some((tool) => tool.name.startsWith('notion_'))).toBe(false);
  });

  it('accepts Notion as a supported OAuth connection provider', () => {
    expect(validateToolInput('integrations.connect', { provider: 'notion' })).toEqual({ provider: 'notion' });
  });

  it('validates bounded search and page/block identifiers', () => {
    expect(validateToolInput('notion.search', { query: 'roadmap', pageSize: 20 })).toMatchObject({ query: 'roadmap', pageSize: 20 });
    expect(validateToolInput('notion.page.get', { pageId: 'page-123' })).toEqual({ pageId: 'page-123' });
    expect(validateToolInput('notion.blocks.list', { blockId: 'block-123', pageSize: 10 })).toMatchObject({ blockId: 'block-123', pageSize: 10 });
    expect(() => validateToolInput('notion.search', { query: 'x', pageSize: 500 })).toThrow();
    expect(() => validateToolInput('notion.page.get', { pageId: '' })).toThrow();
  });

  it('validates block append and update payloads', () => {
    expect(validateToolInput('notion.blocks.append', {
      blockId: 'page-123',
      children: [{ paragraph: { rich_text: [{ type: 'text', text: { content: 'Hello' } }] } }]
    })).toMatchObject({ blockId: 'page-123' });
    expect(validateToolInput('notion.block.update', { blockId: 'block-123', patch: { archived: true } }))
      .toMatchObject({ blockId: 'block-123', patch: { archived: true } });
    expect(() => validateToolInput('notion.blocks.append', { blockId: 'page-123', children: [] })).toThrow();
    expect(() => validateToolInput('notion.block.update', { blockId: 'block-123', patch: {} })).toThrow();
  });

  it('requires a destination and properties for page creation', () => {
    expect(validateToolInput('notion.page.create', {
      parent: { page_id: 'parent-123' },
      properties: { title: { title: [{ text: { content: 'Notes' } }] } }
    })).toMatchObject({ parent: { page_id: 'parent-123' } });
    expect(() => validateToolInput('notion.page.create', { parent: { page_id: 'parent-123' } })).toThrow();
  });

  it('requires an actual page field to update', () => {
    expect(validateToolInput('notion.page.update', { pageId: 'page-123', archived: true })).toMatchObject({ pageId: 'page-123', archived: true });
    expect(() => validateToolInput('notion.page.update', { pageId: 'page-123' })).toThrow();
  });
});
