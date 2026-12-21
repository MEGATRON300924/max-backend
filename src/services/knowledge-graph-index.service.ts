import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export type KnowledgeGraphIndexEntry = {
  name: string;
  aliases: string[];
  referenceUrl: string | null;
  notes: string;
};

function normalize(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en').replace(/[^\\p{L}\\p{N}]+/gu, ' ').trim();
}

/** Parse the human-maintained .txt index. AUTO entries intentionally have no fixed URL. */
export function parseKnowledgeGraphIndex(content: string): KnowledgeGraphIndexEntry[] {
  return content.split(/\\r?\\n/).flatMap(line => {
    const value = line.trim();
    if (!value || value.startsWith('#')) return [];
    const [name = '', aliases = '', reference = '', ...noteParts] = value.split('|').map(part => part.trim());
    if (!name) return [];
    let referenceUrl: string | null = null;
    if (reference && reference.toUpperCase() !== 'AUTO') {
      try {
        const parsed = new URL(reference);
        if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) referenceUrl = parsed.toString();
      } catch { /* Ignore invalid registry URLs. */ }
    }
    return [{
      name,
      aliases: [...new Set([name, ...aliases.split(';').map(alias => alias.trim()).filter(Boolean)])],
      referenceUrl,
      notes: noteParts.join(' | ')
    }];
  });
}

let cachedIndex: Promise<KnowledgeGraphIndexEntry[]> | undefined;

async function loadIndex(): Promise<KnowledgeGraphIndexEntry[]> {
  if (!cachedIndex) {
    cachedIndex = readFile(resolve(process.cwd(), 'data/knowledge-graph-index.txt'), 'utf8')
      .then(parseKnowledgeGraphIndex)
      .catch(() => []);
  }
  return cachedIndex;
}

/** Exact alias matching only: never fuzzy-match a registry entry to a different person. */
export async function findKnowledgeGraphIndexEntry(subject: string): Promise<KnowledgeGraphIndexEntry | null> {
  const wanted = normalize(subject);
  if (!wanted) return null;
  const entries = await loadIndex();
  return entries.find(entry => entry.aliases.some(alias => normalize(alias) === wanted)) ?? null;
}
