import { describe, expect, it } from 'vitest';
import { getGeminiTools, listTools, validateToolInput } from './tools.service.js';

describe('Trello tools', () => {
  it('registers read tools without confirmation', () => {
    for (const name of ['trello.me', 'trello.boards.list', 'trello.lists.list', 'trello.cards.list', 'trello.cards.search', 'trello.card.get']) {
      expect(listTools().find((tool) => tool.name === name)?.requiresConfirmation).toBe(false);
    }
  });
  it('requires confirmation for all Trello mutations', () => {
    for (const name of ['trello.card.create', 'trello.card.update', 'trello.card.comment', 'trello.card.archive']) {
      expect(listTools().find((tool) => tool.name === name)?.requiresConfirmation).toBe(true);
    }
  });
  it('does not expose personal Trello data in family conversations', () => {
    expect(getGeminiTools('family').some((tool) => tool.name.startsWith('trello_'))).toBe(false);
  });
  it('accepts Trello as a connection provider', () => {
    expect(validateToolInput('integrations.connect', { provider: 'trello' })).toEqual({ provider: 'trello' });
  });
  it('validates cross-board search queries', () => {
    expect(validateToolInput('trello.cards.search', { query: 'release' })).toEqual({ query: 'release' });
    expect(() => validateToolInput('trello.cards.search', { query: 'x' })).toThrow();
  });
  it('validates board, card and list identifiers', () => {
    expect(validateToolInput('trello.boards.list', { limit: 20 })).toEqual({ limit: 20 });
    expect(validateToolInput('trello.lists.list', { boardId: 'board123' })).toEqual({ boardId: 'board123' });
    expect(() => validateToolInput('trello.cards.list', { boardId: 'bad id' })).toThrow();
  });
  it('validates card creation and rejects empty titles', () => {
    expect(validateToolInput('trello.card.create', { listId: 'list123', name: 'Ship release' })).toMatchObject({ listId: 'list123', name: 'Ship release' });
    expect(() => validateToolInput('trello.card.create', { listId: 'list123', name: ' ' })).toThrow();
  });
  it('requires at least one field for card updates', () => {
    expect(validateToolInput('trello.card.update', { cardId: 'card123', name: 'Updated title' })).toMatchObject({ cardId: 'card123' });
    expect(() => validateToolInput('trello.card.update', { cardId: 'card123' })).toThrow();
  });
});
