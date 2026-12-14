import { describe, expect, it } from 'vitest';
import { isChatInScope, isMessageTargeted } from '../chat-scope.js';

const scope = {
  processPrivateChats: true,
  allowedGroupJids: ['1203630@g.us'],
  allowedPrivateJids: [],
};

describe('isChatInScope', () => {
  it('allows only allowlisted groups', () => {
    expect(isChatInScope('1203630@g.us', undefined, true, scope)).toBe(true);
    expect(isChatInScope('other@g.us', undefined, true, scope)).toBe(false);
    expect(isChatInScope('other@g.us', undefined, true, { ...scope, allowedGroupJids: [] })).toBe(
      false
    );
  });

  it('matches LID alternative JIDs and device suffixes', () => {
    expect(
      isChatInScope('1203630@g.us:42', '123@lid', true, {
        ...scope,
        allowedGroupJids: ['123@LID'],
      })
    ).toBe(true);
  });

  it('honors the private-chat switch and optional private allowlist', () => {
    expect(isChatInScope('123@s.whatsapp.net', undefined, false, scope)).toBe(true);
    expect(
      isChatInScope('123@s.whatsapp.net', '456@lid', false, {
        ...scope,
        processPrivateChats: false,
      })
    ).toBe(false);
    expect(
      isChatInScope('123@s.whatsapp.net', '456@lid', false, {
        ...scope,
        allowedPrivateJids: ['456@lid'],
      })
    ).toBe(true);
    expect(
      isChatInScope('999@s.whatsapp.net', '888@lid', false, {
        ...scope,
        allowedPrivateJids: ['456@lid'],
      })
    ).toBe(false);
  });
});

describe('isMessageTargeted', () => {
  const base = {
    isGroup: true,
    filterMatched: false,
    mentionedJids: [],
    quotedStanzaId: null,
    botJids: ['bot@s.whatsapp.net'],
    isBotSentMessage: (id: string) => id === 'bot-message',
  };

  it('always treats private chats as targeted', () => {
    expect(isMessageTargeted({ ...base, isGroup: false })).toBe(true);
  });

  it('requires a filter match, mention, or reply to a bot message in groups', () => {
    expect(isMessageTargeted(base)).toBe(false);
    expect(isMessageTargeted({ ...base, filterMatched: true })).toBe(true);
    expect(isMessageTargeted({ ...base, mentionedJids: ['bot@lid'] })).toBe(false);
    expect(
      isMessageTargeted({
        ...base,
        botJids: ['bot@s.whatsapp.net', 'bot@lid'],
        mentionedJids: ['BOT@lid:1'],
      })
    ).toBe(true);
    expect(isMessageTargeted({ ...base, quotedStanzaId: 'bot-message' })).toBe(true);
    expect(isMessageTargeted({ ...base, quotedStanzaId: 'user-message' })).toBe(false);
  });
});
