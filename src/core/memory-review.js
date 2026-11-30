import { recentJournal } from './session-log.js';
import { evolutionSnapshot, persistentTurn } from './evolution-publish.js';
import { readEvolution } from './evolution-store.js';
import { globalReferences } from './global-promotion.js';
import { splitMemory, verifiedHistory } from './dream-consolidation.js';

// A bounded, freshly read evidence window for the existing Steward, not another model.
export async function prepareMemoryReview(workspace, directory) {
  const [snapshot, book, journal] = await Promise.all([
    evolutionSnapshot(workspace, directory), readEvolution(directory), recentJournal(directory, { limit: 12 }),
  ]);
  const historyTurns = journal.filter(t => t.status === 'complete' && t.mode !== 'EXAM' && !t.evolvePaused && persistentTurn(t)).slice(-6);
  const references = await globalReferences(workspace, directory, { after: book.peerCursor });
  const verifiedEvidence = verifiedHistory(book).slice(-12);
  return {
    snapshot, historyTurns, references,
    wire: {
      memory: splitMemory(snapshot.memory).ordinary,
      verifiedEvidence,
      recentExperiences: historyTurns.map(t => ({ id: t.id, session: t.session,
        user: t.user.slice(0, 640), assistant: t.assistant.slice(0, 960),
        truncated: t.user.length > 640 || t.assistant.length > 960 })),
      peerModules: references.peerModules, globalMemory: references.globalMemory,
      pending: book.pending ? { kind: book.pending.kind, file: book.pending.file } : null,
    },
  };
}
