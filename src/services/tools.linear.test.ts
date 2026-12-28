import { describe, expect, it } from 'vitest';
import { getGeminiTools, listTools, validateToolInput } from './tools.service.js';

describe('Linear tools', () => {
  it('registers read tools without confirmation', () => {
    for (const name of ['linear.issues.list', 'linear.teams.list', 'linear.projects.list', 'linear.cycles.list']) {
      expect(listTools().find((tool) => tool.name === name)?.requiresConfirmation).toBe(false);
    }
  });

  it('requires confirmation for Linear mutations', () => {
    for (const name of ['linear.issue.create', 'linear.issue.update', 'linear.comment.create']) {
      expect(listTools().find((tool) => tool.name === name)?.requiresConfirmation).toBe(true);
    }
  });

  it('does not expose private Linear workspace tools in family conversations', () => {
    expect(getGeminiTools('family').some((tool) => tool.name.startsWith('linear_'))).toBe(false);
  });

  it('accepts Linear as an OAuth connection provider', () => {
    expect(validateToolInput('integrations.connect', { provider: 'linear' })).toEqual({ provider: 'linear' });
  });

  it('validates bounded issue list parameters', () => {
    expect(validateToolInput('linear.issues.list', { first: 20 })).toEqual({ first: 20 });
    expect(() => validateToolInput('linear.issues.list', { first: 1000 })).toThrow();
  });

  it('validates issue creation and rejects invalid priority or empty title', () => {
    expect(validateToolInput('linear.issue.create', { teamId: 'team-1', title: 'Fix login' })).toMatchObject({ teamId: 'team-1', title: 'Fix login' });
    expect(() => validateToolInput('linear.issue.create', { teamId: 'team-1', title: ' ' })).toThrow();
    expect(() => validateToolInput('linear.issue.create', { teamId: 'team-1', title: 'Fix', priority: 8 })).toThrow();
  });

  it('requires at least one field for issue updates', () => {
    expect(validateToolInput('linear.issue.update', { issueId: 'issue-1', priority: 2 })).toMatchObject({ issueId: 'issue-1', priority: 2 });
    expect(() => validateToolInput('linear.issue.update', { issueId: 'issue-1' })).toThrow();
  });

  it('validates comments', () => {
    expect(validateToolInput('linear.comment.create', { issueId: 'issue-1', body: 'Investigating.' })).toEqual({ issueId: 'issue-1', body: 'Investigating.' });
    expect(() => validateToolInput('linear.comment.create', { issueId: 'issue-1', body: '' })).toThrow();
  });
});
