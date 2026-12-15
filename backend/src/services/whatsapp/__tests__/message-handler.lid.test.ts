import { describe, it, expect, vi, beforeEach } from 'vitest';
import { messageHandlerService } from '../message-handler.service.js';
import { whatsappConnectionRepository } from '../../../repositories/whatsapp-connection.repository.js';
import type { WhatsAppConnection } from '../../../models/whatsapp-connection.model.js';
import type { BaileysMessage } from '../whatsapp-client.service.js';
import type { proto } from '@whiskeysockets/baileys';

const { mockGetPNForLID, mockSock } = vi.hoisted(() => {
  const mockGetPNForLID = vi.fn();
  const mockSock = {
    signalRepository: { lidMapping: { getPNForLID: mockGetPNForLID } },
  };
  return { mockGetPNForLID, mockSock };
});

vi.mock('../whatsapp-client.service.js', () => ({
  whatsappClientService: {
    getClient: vi.fn(() => mockSock),
    isSentByBot: vi.fn(() => false),
    onMessage: vi.fn(),
  },
}));

vi.mock('../../../config/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Tests construct partial Baileys envelopes; only key fields are needed.
function partialMessage(key: proto.IMessageKey): BaileysMessage {
  return { key, message: undefined, messageTimestamp: undefined };
}

type HandlerInternals = {
  resolvePhoneNumber: (
    message: BaileysMessage,
    senderJidOverride?: string
  ) => Promise<string | null>;
  shouldProcessMessage: (
    message: string,
    phoneNumberHash: string
  ) => Promise<{ shouldProcess: boolean; cleanedMessage: string; allowNewSearch: boolean }>;
};

// The tests reach private helpers through a typed boundary.
const handlerUnderTest = messageHandlerService as unknown as HandlerInternals;

describe('MessageHandlerService.resolvePhoneNumber (LID→PN)', () => {
  beforeEach(() => {
    mockGetPNForLID.mockReset();
  });

  it('returns +pn for a normal @s.whatsapp.net message without touching LID mapping', async () => {
    const msg = partialMessage({ remoteJid: '1234567890@s.whatsapp.net', id: 'm1' });
    const result = await handlerUnderTest.resolvePhoneNumber(msg);
    expect(result).toBe('+1234567890');
    expect(mockGetPNForLID).not.toHaveBeenCalled();
  });

  it('resolves an @lid message via getPNForLID when the mapping is known', async () => {
    // getPNForLID returns a full JID in production, not a bare number
    mockGetPNForLID.mockResolvedValue('1234567890@s.whatsapp.net');
    const msg = partialMessage({ remoteJid: '1234567890:7@lid', id: 'm2' });
    const result = await handlerUnderTest.resolvePhoneNumber(msg);
    expect(result).toBe('+1234567890');
    expect(mockGetPNForLID).toHaveBeenCalledWith('1234567890:7@lid');
  });

  it('returns null for an @lid message when the mapping is not yet known', async () => {
    mockGetPNForLID.mockResolvedValue(null);
    const msg = partialMessage({ remoteJid: '1234567890:7@lid', id: 'm3' });
    const result = await handlerUnderTest.resolvePhoneNumber(msg);
    expect(result).toBeNull();
  });

  it('returns null and swallows errors when getPNForLID throws', async () => {
    mockGetPNForLID.mockRejectedValue(new Error('lid store unavailable'));
    const msg = partialMessage({ remoteJid: '1234567890:7@lid', id: 'm4' });
    const result = await handlerUnderTest.resolvePhoneNumber(msg);
    expect(result).toBeNull();
  });

  it('uses the senderJidOverride (group participant) for the LID lookup', async () => {
    mockGetPNForLID.mockResolvedValue('5551234@s.whatsapp.net');
    const msg = partialMessage({
      remoteJid: 'g@s.whatsapp.net',
      participant: '5551234:9@lid',
      id: 'm5',
    });
    const result = await handlerUnderTest.resolvePhoneNumber(msg, '5551234:9@lid');
    expect(result).toBe('+5551234');
    expect(mockGetPNForLID).toHaveBeenCalledWith('5551234:9@lid');
  });

  it('strips the device suffix when getPNForLID returns a device-suffixed JID', async () => {
    // Baileys' lidMapping returns full device JIDs — "17788796712:0@s.whatsapp.net".
    // Using the raw string as a phone number shifts the last-10-digits hash
    // (":0" rides along) and creates a phantom identity, so the result must be
    // the bare number.
    mockGetPNForLID.mockResolvedValue('17788796712:0@s.whatsapp.net');
    const msg = partialMessage({ remoteJid: '172610457477162@lid', id: 'm6' });
    const result = await handlerUnderTest.resolvePhoneNumber(msg);
    expect(result).toBe('+17788796712');
  });

  it('returns null when getPNForLID returns a JID that cannot be decoded', async () => {
    mockGetPNForLID.mockResolvedValue('not-a-jid');
    const msg = partialMessage({ remoteJid: '172610457477162@lid', id: 'm7' });
    const result = await handlerUnderTest.resolvePhoneNumber(msg);
    expect(result).toBeNull();
  });
});

describe('MessageHandlerService.shouldProcessMessage (fail closed)', () => {
  it('ignores messages when the filter check throws', async () => {
    vi.spyOn(whatsappConnectionRepository, 'findAll').mockRejectedValueOnce(
      new Error('db unavailable')
    );
    const result = await handlerUnderTest.shouldProcessMessage('hello', 'hash');
    expect(result.shouldProcess).toBe(false);
  });

  it('ignores messages when the filter type is unknown', async () => {
    // Only filterType/filterValue are read here; the invalid type is the point
    // of the test, so the fixture cannot satisfy the full model type.
    const unknownFilter = {
      filterType: 'magic',
      filterValue: 'anything',
    } as unknown as WhatsAppConnection;
    vi.spyOn(whatsappConnectionRepository, 'findAll').mockResolvedValueOnce([unknownFilter]);
    const result = await handlerUnderTest.shouldProcessMessage('hello', 'hash');
    expect(result.shouldProcess).toBe(false);
  });
});
