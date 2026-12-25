import { describe, expect, it } from 'vitest';
import { normalizeMaxAuthPersonalizationSnapshot, normalizeTikTokCreatorContext } from './personalization.service.js';

describe('normalizeTikTokCreatorContext', () => {
  it('normalises the MAX Auth profile wrapper and own-video list', () => {
    const result = normalizeTikTokCreatorContext(
      { profile: { open_id: 'tt-user', display_name: 'Creator' } },
      { videos: [{ title: 'Build log', video_description: 'A project update', create_time: 1700000000, duration: 42 }] }
    );

    expect(result.profile).toMatchObject({ open_id: 'tt-user', display_name: 'Creator' });
    expect(result.ownVideos).toEqual([{
      title: 'Build log',
      description: 'A project update',
      createdAt: 1700000000,
      durationSeconds: 42
    }]);
    expect(result.creatorVideoTitles).toEqual(['Build log']);
  });

  it('supports nested TikTok response payloads and bounds the number of videos', () => {
    const videos = Array.from({ length: 25 }, (_, index) => ({
      title: `Video ${index}`,
      video_description: 'description'
    }));
    const result = normalizeTikTokCreatorContext(
      { data: { user: { open_id: 'tt-user' } } },
      { data: { videos } }
    );

    expect(result.profile).toEqual({ open_id: 'tt-user' });
    expect(result.ownVideos).toHaveLength(20);
    expect(result.creatorVideoTitles).toHaveLength(20);
  });

  it('bounds title and description lengths before adding them to model context', () => {
    const result = normalizeTikTokCreatorContext(
      { profile: { display_name: 'Creator' } },
      { videos: [{ title: 't'.repeat(500), video_description: 'd'.repeat(1200) }] }
    );

    expect(result.ownVideos[0]?.title).toHaveLength(300);
    expect(result.ownVideos[0]?.description).toHaveLength(800);
    expect(result.creatorVideoTitles[0]).toHaveLength(300);
  });

  it('handles malformed or absent provider payloads without fabricating data', () => {
    const result = normalizeTikTokCreatorContext(null, { videos: 'not-an-array' });

    expect(result.profile).toBeNull();
    expect(result.ownVideos).toEqual([]);
    expect(result.creatorVideoTitles).toEqual([]);
  });

  it('makes the limits of TikTok data explicit', () => {
    const result = normalizeTikTokCreatorContext({}, { videos: [] });

    expect(result.dataScope.unavailable).toEqual([
      'liked videos',
      'watch history',
      'For You feed activity'
    ]);
    expect(result.dataScope.interpretation).toContain('creator signal');
    expect(result.dataScope.interpretation).not.toContain('watch history');
  });
});

describe('normalizeMaxAuthPersonalizationSnapshot', () => {
  it('unwraps the snapshot envelope returned by MAX Auth', () => {
    const snapshot = {
      version: 1,
      profile: {
        interests: ['coding'],
        preferences: { personalization: { welcomeOnboarding: { status: 'completed' } } }
      }
    };

    expect(normalizeMaxAuthPersonalizationSnapshot({ snapshot })).toEqual(snapshot);
  });

  it('accepts an already-unwrapped snapshot without changing its shape', () => {
    const snapshot = {
      version: 1,
      profile: { preferences: { personalization: { welcomeOnboarding: { status: 'skipped' } } } }
    };

    expect(normalizeMaxAuthPersonalizationSnapshot(snapshot)).toEqual(snapshot);
  });

  it('returns an empty snapshot for malformed responses', () => {
    expect(normalizeMaxAuthPersonalizationSnapshot(null)).toEqual({});
    expect(normalizeMaxAuthPersonalizationSnapshot({ snapshot: null })).toEqual({});
  });
});
