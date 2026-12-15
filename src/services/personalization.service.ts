import { maxAuthService } from './max-auth.service.js';
import { maxAuthSpotifyRequest } from './max-auth-spotify.service.js';
import { maxAuthGoogleRequest } from './max-auth-google.service.js';

type PersonalizationSnapshot = {
  version?: number;
  childSafety?: {
    isMinor?: boolean;
    ageGroup?: "UNDER_16" | "AGE_16_17";
    parentalConsentStatus?: string;
    guardianAccountLinked?: boolean;
    consentApprovedAt?: string | null;
  };
  user?: {
    displayName?: string | null;
    country?: string | null;
    language?: string | null;
    timezone?: string | null;
    subscriptionTier?: string | null;
  };
  profile?: {
    interests?: Record<string, unknown>;
    preferences?: Record<string, unknown>;
    languages?: unknown[];
    connectedServices?: Record<string, unknown>;
    memoryMetadata?: Record<string, unknown>;
  };
  connectedAccounts?: Array<{ provider: string; connected: boolean; scopes?: string[]; tokenExpiresAt?: string | null }>;
};

function asPreferenceRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Only an explicit MAX Auth opt-in permits persistent cross-service interest signals. */
export function isInterestProfileConsentEnabled(profile: unknown): boolean {
  const profileRecord = asPreferenceRecord(profile);
  const preferences = asPreferenceRecord(profileRecord.preferences);
  const personalization = asPreferenceRecord(preferences.personalization);
  const interestProfile = asPreferenceRecord(personalization.interestProfile);
  return interestProfile.enabled === true;
}

async function persistServiceSignals(userId: string, provider: string, signals: Record<string, unknown>, consentEnabled: boolean) {
  if (!consentEnabled) return;
  try {
    await maxAuthService.request(userId, '/personalization/services/' + encodeURIComponent(provider), {
      method: 'PATCH',
      body: signals
    });
  } catch {
    // Signal persistence is best-effort and must never block the user's request.
  }
}

function connected(snapshot: PersonalizationSnapshot, provider: string) {
  return Boolean(snapshot.connectedAccounts?.some((account) => account.provider.toLowerCase() === provider.toLowerCase() && account.connected));
}

export async function getMaxAuthPersonalizationSnapshot(userId: string) {
  const snapshot = await maxAuthService.personalization<{ snapshot: PersonalizationSnapshot }>(userId);
  return snapshot.snapshot ?? snapshot;
}

export async function getPersonalizationContext(userId: string, intent: string) {
  const base = await getMaxAuthPersonalizationSnapshot(userId);
  const interestProfileConsentEnabled = isInterestProfileConsentEnabled(base.profile);

  const context: Record<string, unknown> = {
    user: {
      country: base.user?.country ?? null,
      language: base.user?.language ?? null,
      timezone: base.user?.timezone ?? null,
      subscriptionTier: base.user?.subscriptionTier ?? null
    },
    childSafety: base.childSafety ?? { isMinor: false, parentalConsentStatus: "NOT_APPLICABLE" },
    studentExperience: String(base.user?.subscriptionTier ?? '').toUpperCase() === 'STUDENT'
      ? {
          enabled: true,
          plan: 'STUDENT',
          audience: 'all education levels and independent learners',
          profile: (base.profile?.preferences as Record<string, unknown> | undefined)?.education ?? null
        }
      : { enabled: false },
    profile: {
      ...(base.profile ?? {}),
      // Previously derived provider signals are hidden when consent is absent or revoked.
      connectedServices: interestProfileConsentEnabled ? (base.profile?.connectedServices ?? {}) : {}
    },
    interestProfileConsent: { enabled: interestProfileConsentEnabled },
    connectedServices: (base.connectedAccounts ?? []).map((account) => ({
      provider: account.provider,
      connected: account.connected,
      scopes: account.scopes ?? [],
      tokenExpiresAt: account.tokenExpiresAt ?? null
    }))
  };

  if ((intent === 'calendar' || intent === 'google') && connected(base, 'GOOGLE')) {
    const now = new Date();
    const timeMax = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    try {
      const calendar = await maxAuthGoogleRequest<any>(userId, '/calendar/events', {
        query: {
          calendarId: 'primary',
          timeMin: now.toISOString(),
          timeMax: timeMax.toISOString(),
          maxResults: 25
        }
      });
      const events = Array.isArray(calendar?.events?.items) ? calendar.events.items : Array.isArray(calendar?.items) ? calendar.items : [];
      context.googleCalendar = {
        events: events.map((event: any) => ({
          id: event.id ?? null,
          summary: event.summary ?? null,
          start: event.start ?? null,
          end: event.end ?? null,
          status: event.status ?? null,
          location: event.location ?? null
        }))
      };
      void persistServiceSignals(userId, 'GOOGLE', {
        calendar: {
          upcomingEventCount: events.length,
          lastSyncedAt: new Date().toISOString()
        }
      }, interestProfileConsentEnabled);
    } catch {
      context.googleCalendar = null;
    }
  }

  if (intent === 'google' && connected(base, 'GOOGLE')) {
    try {
      const subscriptions = await maxAuthGoogleRequest<any>(userId, '/youtube/subscriptions', {
        query: { maxResults: 15 }
      });
      const items = Array.isArray(subscriptions?.subscriptions?.items) ? subscriptions.subscriptions.items : Array.isArray(subscriptions?.items) ? subscriptions.items : [];
      context.youtube = {
        subscriptions: items.map((item: any) => ({
          channelId: item.snippet?.resourceId?.channelId ?? null,
          title: item.snippet?.title ?? null,
          description: item.snippet?.description ?? null
        }))
      };
      void persistServiceSignals(userId, 'GOOGLE', {
        youtube: {
          subscribedChannels: items.slice(0, 15).map((item: any) => item.snippet?.title).filter(Boolean),
          lastSyncedAt: new Date().toISOString()
        }
      }, interestProfileConsentEnabled);
    } catch {
      context.youtube = null;
    }
  }

  if (intent === 'tiktok' && connected(base, 'TIKTOK')) {
    const [profileResult, videosResult] = await Promise.allSettled([
      maxAuthService.provider<any>(userId, 'tiktok', '/me'),
      maxAuthService.provider<any>(userId, 'tiktok', '/videos')
    ]);
    const profilePayload = profileResult.status === 'fulfilled' ? profileResult.value : null;
    const videosPayload = videosResult.status === 'fulfilled' ? videosResult.value : null;
    const profile = profilePayload?.profile ?? profilePayload?.data?.user ?? profilePayload?.user ?? null;
    const videos = Array.isArray(videosPayload?.videos) ? videosPayload.videos
      : Array.isArray(videosPayload?.data?.videos) ? videosPayload.data.videos
      : [];
    context.tiktok = {
      profile,
      ownVideos: videos.slice(0, 20).map((video: any) => ({
        title: typeof video.title === 'string' ? video.title.slice(0, 300) : null,
        description: typeof video.video_description === 'string' ? video.video_description.slice(0, 800) : null,
        createdAt: video.create_time ?? null,
        durationSeconds: video.duration ?? null
      })),
      dataScope: {
        available: ['basic profile information', 'the account holder’s own videos'],
        unavailable: ['liked videos', 'watch history', 'For You feed activity'],
        interpretation: 'Own-video content is a creator signal, not proof that the account holder likes, watches, or endorses every topic shown.'
      }
    };
    if (videosResult.status === 'fulfilled') {
      void persistServiceSignals(userId, 'TIKTOK', {
        creatorVideoTitles: videos.slice(0, 20).map((video: any) => video?.title).filter((title: unknown): title is string => typeof title === 'string').slice(0, 20),
        lastSyncedAt: new Date().toISOString()
      }, interestProfileConsentEnabled);
    }
  }

  if (intent === 'music' && connected(base, 'SPOTIFY')) {
    const [topArtists, topTracks, recent, player] = await Promise.allSettled([
      maxAuthSpotifyRequest(userId, '/top/artists', { query: { timeRange: 'medium_term', limit: 10, offset: 0 } }),
      maxAuthSpotifyRequest(userId, '/top/tracks', { query: { timeRange: 'medium_term', limit: 10, offset: 0 } }),
      maxAuthSpotifyRequest(userId, '/recently-played', { query: { limit: 10 } }),
      maxAuthSpotifyRequest(userId, '/player')
    ]);
    const topArtistsData = topArtists.status === 'fulfilled' ? topArtists.value : null;
    const topTracksData = topTracks.status === 'fulfilled' ? topTracks.value : null;
    const recentData = recent.status === 'fulfilled' ? recent.value : null;
    const playerData = player.status === 'fulfilled' ? player.value : null;
    context.spotify = { topArtists: topArtistsData, topTracks: topTracksData, recentlyPlayed: recentData, player: playerData };

    if (topArtists.status === 'fulfilled') {
      const artists = (topArtistsData as any)?.items ?? [];
      void persistServiceSignals(userId, 'SPOTIFY', {
        topArtists: artists.slice(0, 10).map((artist: any) => artist?.name).filter(Boolean),
        topTracks: ((topTracksData as any)?.items ?? []).slice(0, 10).map((track: any) => track?.name).filter(Boolean),
        recentlyPlayed: ((recentData as any)?.items ?? []).slice(0, 10).map((item: any) => item?.track?.name).filter(Boolean),
        currentlyPlaying: (playerData as any)?.item?.name ?? null,
        lastSyncedAt: new Date().toISOString()
      }, interestProfileConsentEnabled);
    }
  }

  return context;
}
