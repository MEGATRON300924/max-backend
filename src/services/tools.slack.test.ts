import { describe, expect, it } from 'vitest';
import { getGeminiTools, listTools, validateToolInput } from './tools.service.js';

describe('Slack tools', () => {
  it('registers workspace, channel, member, history, thread and search reads', () => {
    for (const name of ['slack.workspace.me', 'slack.channels.list', 'slack.users.list', 'slack.messages.history', 'slack.messages.thread', 'slack.messages.search']) {
      expect(listTools().find((tool) => tool.name === name)?.requiresConfirmation).toBe(false);
    }
  });

  it('requires confirmation before sending a Slack message', () => {
    expect(listTools().find((tool) => tool.name === 'slack.messages.send')?.requiresConfirmation).toBe(true);
    expect(validateToolInput('slack.messages.send', { channel: 'C123', text: 'Approved update' })).toEqual({ channel: 'C123', text: 'Approved update' });
  });

  it('validates Slack channel, thread and search inputs', () => {
    expect(validateToolInput('slack.messages.history', { channelId: 'C123', limit: 20 })).toMatchObject({ channelId: 'C123', limit: 20 });
    expect(validateToolInput('slack.messages.thread', { channelId: 'C123', threadTs: '1710000000.123456' })).toMatchObject({ channelId: 'C123' });
    expect(validateToolInput('slack.messages.search', { query: 'deployment' })).toMatchObject({ query: 'deployment' });
    expect(() => validateToolInput('slack.messages.search', { query: 'x' })).toThrow();
    expect(() => validateToolInput('slack.messages.thread', { channelId: 'C123', threadTs: 'bad' })).toThrow();
  });

  it('does not expose connected Slack workspace data in family conversations', () => {
    expect(getGeminiTools('family').some((tool) => tool.name.startsWith('slack_'))).toBe(false);
  });

  it('accepts Slack as a supported OAuth connection provider', () => {
    expect(validateToolInput('integrations.connect', { provider: 'slack' })).toEqual({ provider: 'slack' });
  });
});
