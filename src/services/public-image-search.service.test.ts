import { describe, expect, it } from 'vitest';
import { formatPublicImagesForChat, getImageSearchQuery } from './public-image-search.service.js';

describe('public image search formatting', () => {
  it('extracts an entity from explicit image requests', () => {
    expect(getImageSearchQuery('Show me a picture of Google')).toBe('Google');
  });

  it('extracts a person from identity questions', () => {
    expect(getImageSearchQuery('Who is Zion Opaaje?')).toBe('Zion Opaaje');
  });

  it('does not search for pronouns without an identifiable subject', () => {
    expect(getImageSearchQuery('Show me a picture of him')).toBeNull();
  });

  it('does not add images to unrelated questions', () => {
    expect(getImageSearchQuery('How does Google Search work?')).toBeNull();
  });

  it('includes the original download and attribution links', () => {
    const markdown = formatPublicImagesForChat([{
      title: 'Google logo.png',
      thumbnailUrl: 'https://upload.wikimedia.org/example-thumb.png',
      originalUrl: 'https://upload.wikimedia.org/example.png',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Google_logo.png',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      artist: 'Example creator',
      description: 'A logo'
    }], 'Google');
    expect(markdown).toContain('![Google logo.png](https://upload.wikimedia.org/example-thumb.png)');
    expect(markdown).toContain('[Download original image](https://upload.wikimedia.org/example.png)');
    expect(markdown).toContain('[View source and licence](https://commons.wikimedia.org/wiki/File:Google_logo.png)');
    expect(markdown).toContain('[See Google Images](https://www.google.com/search?tbm=isch&q=Google)');
    expect(markdown).toContain('[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)');
  });
});
