import { describe, expect, it } from 'vitest';
import { WEB_GUEST_MUSIC_ACCESS_GUIDANCE } from './orchestrator.service.js';

describe('web guest music access guidance', () => {
  it('invites guests to create a free MAX AI Account for music playback', () => {
    expect(WEB_GUEST_MUSIC_ACCESS_GUIDANCE).toContain('music playback through MAX requires a MAX AI Account');
    expect(WEB_GUEST_MUSIC_ACCESS_GUIDANCE).toContain('create a free MAX AI Account');
    expect(WEB_GUEST_MUSIC_ACCESS_GUIDANCE).toContain('Would you like to sign up?');
  });

  it('clarifies that Spotify must still be connected after signup', () => {
    expect(WEB_GUEST_MUSIC_ACCESS_GUIDANCE).toContain('does not automatically connect Spotify');
    expect(WEB_GUEST_MUSIC_ACCESS_GUIDANCE).toContain('must connect Spotify');
  });

  it('does not turn ordinary music discussion into a signup pitch', () => {
    expect(WEB_GUEST_MUSIC_ACCESS_GUIDANCE).toContain('For general music questions');
    expect(WEB_GUEST_MUSIC_ACCESS_GUIDANCE).toContain('without pushing registration');
  });
});
