import { describe, expect, it } from 'vitest';
import { formatConfirmationSummary } from './confirmation.service.js';
import { formatLinearConfirmationResult } from './orchestrator.service.js';

describe('Linear confirmation flow', () => {
  it('describes the exact issue creation before approval', () => {
    expect(formatConfirmationSummary('linear.issue.create', {
      teamId: 'beef3e2c-428a-41d3-a259-9da5cdf1a5d4',
      title: 'Test issue from MAX AI'
    })).toContain('Create Linear issue “Test issue from MAX AI”');
  });

  it('describes Linear issue updates and comments before approval', () => {
    expect(formatConfirmationSummary('linear.issue.update', {
      issueId: 'issue-123', priority: 2
    })).toContain('Update Linear issue issue-123: priority');
    expect(formatConfirmationSummary('linear.comment.create', {
      issueId: 'issue-123', body: 'Investigating this now.'
    })).toContain('Comment on Linear issue issue-123');
  });

  it('reports successful issue creation from Linear confirmation output', () => {
    expect(formatLinearConfirmationResult('linear.issue.create', {
      issueCreate: { success: true, issue: { identifier: 'THE-12', title: 'Test issue from MAX AI', url: 'https://linear.app/acme/issue/THE-12' } }
    })).toContain('Created Linear issue THE-12 — Test issue from MAX AI');
  });

  it('does not claim success when Linear did not confirm the mutation', () => {
    expect(formatLinearConfirmationResult('linear.issue.create', {
      issueCreate: { success: false, issue: null }
    })).toContain('Linear did not confirm');
  });
});
