/**
 * Pure helpers for deciding which chats WAMR may act in.
 * Kept separate from the Baileys client so the rules can be unit tested.
 */

export interface ChatScope {
  processPrivateChats: boolean;
  allowedGroupJids: string[];
  allowedPrivateJids: string[];
}

/** Normalize a JID for comparison: drop any :device suffix and case-fold. */
function normalizeJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  return jid.split(':')[0].toLowerCase();
}

function matchesAny(jid: string | null | undefined, allowed: string[]): boolean {
  const normalized = normalizeJid(jid);
  if (!normalized) return false;
  return allowed.some((entry) => normalizeJid(entry) === normalized);
}

/**
 * Is an incoming message's chat within the configured scope?
 *
 * Groups require an explicit allowlist entry (empty list = no groups allowed).
 * Private chats are allowed by default, unless disabled or restricted to a
 * non-empty allowlist. Both the primary and alternative JID are checked so a
 * chat allowlisted by phone number still matches on LID accounts.
 */
export function isChatInScope(
  remoteJid: string | null | undefined,
  remoteJidAlt: string | null | undefined,
  isGroup: boolean,
  scope: ChatScope
): boolean {
  if (isGroup) {
    return (
      matchesAny(remoteJid, scope.allowedGroupJids) ||
      matchesAny(remoteJidAlt, scope.allowedGroupJids)
    );
  }

  if (!scope.processPrivateChats) return false;
  if (scope.allowedPrivateJids.length === 0) return true;
  return (
    matchesAny(remoteJid, scope.allowedPrivateJids) ||
    matchesAny(remoteJidAlt, scope.allowedPrivateJids)
  );
}

export interface TargetingSignals {
  isGroup: boolean;
  filterMatched: boolean;
  mentionedJids: string[];
  quotedStanzaId: string | null;
  botJids: string[];
  isBotSentMessage: (id: string) => boolean;
}

/**
 * In groups WAMR only responds when addressed: a matching filter, an @mention
 * of the linked account, or a reply to a message the bot sent. Private chats
 * are always considered targeted.
 */
export function isMessageTargeted(signals: TargetingSignals): boolean {
  if (!signals.isGroup) return true;
  if (signals.filterMatched) return true;

  const botJids = signals.botJids
    .map((jid) => normalizeJid(jid))
    .filter((jid): jid is string => !!jid);
  if (signals.mentionedJids.some((jid) => botJids.includes(normalizeJid(jid) ?? ''))) return true;

  if (signals.quotedStanzaId && signals.isBotSentMessage(signals.quotedStanzaId)) return true;

  return false;
}
