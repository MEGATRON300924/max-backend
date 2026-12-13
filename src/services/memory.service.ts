export type MemoryContextRecord = {
  type: string;
  key: string;
  value: string;
  source?: string | null;
  productSource?: string | null;
  confidence?: number | null;
  importance: number;
  isExplicit: boolean;
  expiresAt?: Date | null;
  updatedAt: Date;
};

export function rankActiveMemories<T extends MemoryContextRecord>(
  memories: T[],
  now = new Date(),
  limit = 50
): T[] {
  return memories
    .filter((memory) => !memory.expiresAt || memory.expiresAt.getTime() > now.getTime())
    .sort((a, b) => {
      if (a.isExplicit !== b.isExplicit) return Number(b.isExplicit) - Number(a.isExplicit);
      if (a.importance !== b.importance) return b.importance - a.importance;
      const confidenceA = a.confidence ?? 0.5;
      const confidenceB = b.confidence ?? 0.5;
      if (confidenceA !== confidenceB) return confidenceB - confidenceA;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    })
    .slice(0, Math.max(0, limit));
}

export function formatMemoryContext(memories: MemoryContextRecord[]): string {
  if (!memories.length) return '- No stored memories are available.';
  return memories.map((memory) => {
    const provenance = memory.isExplicit ? 'user-explicit' : 'derived';
    const confidence = typeof memory.confidence === 'number' ? memory.confidence.toFixed(2) : 'unspecified';
    const importance = Number.isFinite(memory.importance) ? memory.importance.toFixed(2) : '0.50';
    const source = (memory.productSource || memory.source || 'unknown').replace(/[\r\n]/g, ' ').slice(0, 80);
    const value = String(memory.value).replace(/[\r\n]/g, ' ').slice(0, 4000);
    return `- ${memory.type.toLowerCase()} [${provenance}; confidence=${confidence}; importance=${importance}; source=${source}]: ${memory.key} = ${value}`;
  }).join('\n');
}
