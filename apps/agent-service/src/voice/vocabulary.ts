import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  parse,
  VoiceVocabularySchema,
  type UpdateVoiceVocabularyRequest,
  type VoiceVocabulary,
} from '@atd/agent-contracts';
import { atomicWrite } from '../config.js';
import { isErrnoCode } from '../config-lock.js';
import { withCredentialLock } from '../credentials/service-store.js';
import { ConflictError } from '../errors.js';

export class Vocabulary {
  private readonly file: string;
  constructor(root: string) {
    this.file = path.join(root, 'voice-vocabulary.json');
  }
  async read(): Promise<VoiceVocabulary> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) return { revision: 0, entries: [] };
      throw error;
    }
    try {
      return parse(VoiceVocabularySchema, JSON.parse(raw));
    } catch {
      throw new Error('Voice vocabulary file is invalid.');
    }
  }
  save(request: UpdateVoiceVocabularyRequest) {
    return withCredentialLock(this.file, async () => {
      const { revision } = await this.read();
      if (revision !== request.expectedRevision)
        throw new ConflictError('Voice vocabulary changed.');
      const terms = new Map<string, Set<string>>();
      for (const row of request.entries) {
        const term = row.term.trim();
        if (!term) continue;
        const aliases = terms.get(term) ?? new Set<string>();
        for (const alias of row.aliases)
          if (alias.trim() && alias.trim() !== term) aliases.add(alias.trim());
        terms.set(term, aliases);
      }
      const entries = Array.from(terms, ([term, aliases]) => ({ term, aliases: [...aliases] }));
      const next = parse(VoiceVocabularySchema, { revision: revision + 1, entries });
      await atomicWrite(this.file, next);
      return next;
    });
  }
  async correct(original: string) {
    const { entries } = await this.read();
    const names = new Map<string, string>();
    for (const { term } of entries) names.set(term.toLowerCase(), term);
    for (const { term, aliases } of entries)
      for (const alias of aliases) {
        const key = alias.toLowerCase();
        if (!names.has(key)) names.set(key, term);
      }
    if (!names.size) return { text: original, original };
    // Han characters may abut words. Prevent matching inside Latin words or identifiers.
    const words = [...names.keys()]
      .sort((a, b) => b.length - a.length)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const pattern = new RegExp(
      '(?<![\\p{Script=Latin}0-9_])(?:' + words.join('|') + ')(?![\\p{Script=Latin}0-9_])',
      'giu',
    );
    const text = original.replace(pattern, (word) => names.get(word.toLowerCase()) ?? word);
    return { original, text: text.length <= 16384 ? text : original };
  }
}
