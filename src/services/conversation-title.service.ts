export function normalizeAiConversationTitle(value: unknown): string | null {
  const title = String(value || '').trim()
    .replace(/^[\\s"'\`]+|[\\s"'\`]+$/g, '')
    .replace(/[.!?]+$/g, '')
    .replace(/\\s+/g, ' ');
  const words = title.split(' ').filter(Boolean);
  if (words.length < 3) return null;
  return words.slice(0, 5).join(' ').slice(0, 100);
}
