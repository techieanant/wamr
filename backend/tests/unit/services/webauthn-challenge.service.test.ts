import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebAuthnChallengeService } from '../../../src/services/auth/webauthn-challenge.service.js';

describe('WebAuthnChallengeService', () => {
  let service: WebAuthnChallengeService;

  beforeEach(() => {
    service = new WebAuthnChallengeService();
  });

  it('creates a challenge that can only be consumed once', () => {
    const { challengeId, challenge } = service.create('registration', 7);
    expect(service.consume(challengeId, 'registration', 7)).toBe(challenge);
    expect(service.consume(challengeId, 'registration', 7)).toBeNull();
  });

  it('rejects challenge reuse for another ceremony or user', () => {
    const registration = service.create('registration', 7);
    const authentication = service.create('authentication', null);
    expect(service.consume(registration.challengeId, 'authentication', 7)).toBeNull();
    expect(service.consume(authentication.challengeId, 'authentication', 8)).toBeNull();
  });

  it('rejects expired challenges', () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(0);
    const { challengeId } = service.create('authentication', null);
    now.mockReturnValue(61_000);
    expect(service.consume(challengeId, 'authentication', null)).toBeNull();
    now.mockRestore();
  });
});
