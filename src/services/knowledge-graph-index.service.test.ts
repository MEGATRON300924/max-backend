import { describe, expect, it } from 'vitest';
import { parseKnowledgeGraphIndex } from './knowledge-graph-index.service.js';

describe('Knowledge Graph index', () => {
  it('parses aliases and a safe HTTPS reference', () => {
    const entries = parseKnowledgeGraphIndex('Zion Opaaje | Zion Opaaje;Zion Opaaje founder | https://share.google/example | user-supplied');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.name).toBe('Zion Opaaje');
    expect(entries[0]?.aliases).toEqual(['Zion Opaaje', 'Zion Opaaje founder']);
    expect(entries[0]?.referenceUrl).toBe('https://share.google/example');
  });

  it('does not treat AUTO entries as fixed URLs', () => {
    const entries = parseKnowledgeGraphIndex('Taylor Swift | Taylor Swift | AUTO | public figure');
    expect(entries[0]?.referenceUrl).toBeNull();
  });

  it('rejects non-HTTPS and credential-bearing URLs', () => {
    const entries = parseKnowledgeGraphIndex([
      'Insecure | Insecure | http://example.com | no',
      'Credentials | Credentials | https://user:pass@example.com | no'
    ].join('\\n'));
    expect(entries.every(entry => entry.referenceUrl === null)).toBe(true);
  });

  it('ignores comments and blank lines', () => {
    expect(parseKnowledgeGraphIndex('# comment\\n\\n').length).toBe(0);
  });
});
