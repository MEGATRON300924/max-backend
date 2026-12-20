import { describe, expect, it } from 'vitest';
import { normalizeKnowledgeGraphResults } from './knowledge-graph.service.js';

describe('normalizeKnowledgeGraphResults', () => {
  it('normalizes a person entity and preserves image attribution metadata', () => {
    const result = normalizeKnowledgeGraphResults({
      itemListElement: [{
        resultScore: 125,
        result: {
          '@id': 'kg:/g/123',
          '@type': ['Thing', 'Person'],
          name: 'Zion Opaaje',
          description: 'Technology entrepreneur',
          detailedDescription: {
            articleBody: 'A Nigerian technology entrepreneur.',
            url: 'http://example.com/profile',
            license: 'https://example.com/license'
          },
          image: {
            contentUrl: 'https://images.example.com/zion.jpg',
            url: 'http://example.com/image-source',
            license: 'https://creativecommons.org/licenses/by/4.0/'
          },
          url: 'https://example.com'
        }
      }]
    }, 'Zion Opaaje');

    expect(result.exactMatchFound).toBe(true);
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toMatchObject({
      name: 'Zion Opaaje',
      exactNameMatch: true,
      imageUrl: 'https://images.example.com/zion.jpg',
      detailedDescriptionUrl: 'http://example.com/profile',
      imageSourceUrl: 'http://example.com/image-source',
      imageLicense: 'https://creativecommons.org/licenses/by/4.0/'
    });
  });

  it('ignores non-person entities and unsafe image URLs', () => {
    const result = normalizeKnowledgeGraphResults({
      itemListElement: [{
        result: {
          '@type': ['Organization'],
          name: 'Zion Opaaje',
          image: { contentUrl: 'javascript:alert(1)' }
        }
      }]
    }, 'Zion Opaaje');

    expect(result.entities).toHaveLength(0);
    expect(result.exactMatchFound).toBe(false);
  });
  it('does not mark a near-name person as an exact identity match', () => {
    const result = normalizeKnowledgeGraphResults({
      itemListElement: [{
        result: {
          '@type': ['Person'],
          name: 'Zion Opaaje II',
          image: { contentUrl: 'https://images.example.com/other-zion.jpg' }
        }
      }]
    }, 'Zion Opaaje');

    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]?.exactNameMatch).toBe(false);
    expect(result.exactMatchFound).toBe(false);
  });

  it('rejects multiple exact-name people as ambiguous', async () => {
    const { selectExactKnowledgeGraphEntity } = await import('./knowledge-graph.service.js');
    const result = normalizeKnowledgeGraphResults({
      itemListElement: [
        { result: { '@type': ['Person'], name: 'Alex Smith', '@id': 'kg:/person/1' } },
        { result: { '@type': ['Person'], name: 'Alex Smith', '@id': 'kg:/person/2' } }
      ]
    }, 'Alex Smith');

    expect(selectExactKnowledgeGraphEntity(result)).toBeNull();
  });

});