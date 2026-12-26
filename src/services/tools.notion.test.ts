import { describe, expect, it } from 'vitest';
import { listTools, validateToolInput } from './tools.service.js';

describe('Notion tools', () => {
  it('registers read tools without confirmation', () => {
    for (const name of ['notion_search', 'notion_page_get', 'notion_blocks_list', 'notion_data_source_query']) {
      expect(listTools().find((tool) => tool.name === name)?.requiresConfirmation).toBe(false);
    }
  });

  it('requires confirmation for page creation and updates', () => {
    expect(listTools().find((tool) => tool.name === 'notion.page.create')?.requiresConfirmation).toBe(true);
    expect(listTools().find((tool) => tool.name === 'notion.page.update')?.requiresConfirmation).toBe(true);
  });

  it('validates bounded search and page/block identifiers', () => {
    expect(validateToolInput('notion.search', { query: 'roadmap', pageSize: 20 })).toMatchObject({ query: 'roadmap', pageSize: 20 });
    expect(validateToolInput('notion.page.get', { pageId: 'page-123' })).toEqual({ pageId: 'page-123' });
    expect(validateToolInput('notion.blocks.list', { blockId: 'block-123', pageSize: 10 })).toMatchObject({ blockId: 'block-123', pageSize: 10 });
    expect(() => validateToolInput('notion.search', { query: 'x', pageSize: 500 })).toThrow();
    expect(() => validateToolInput('notion.page.get', { pageId: '' })).toThrow();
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
