import { beforeEach, describe, expect, it, vi } from 'vitest';

const KNOWN_CHALLENGE = Buffer.from('a-known-challenge-value-123456').toString('base64url');

const { generateAuthenticationOptions, generateRegistrationOptions } = vi.hoisted(() => ({
  generateRegistrationOptions: vi.fn((options: { challenge: Uint8Array }) => ({
    challenge: Buffer.from(options.challenge).toString('base64url'),
  })),
  generateAuthenticationOptions: vi.fn((options: { challenge: Uint8Array }) => ({
    challenge: Buffer.from(options.challenge).toString('base64url'),
  })),
}));

vi.mock('@simplewebauthn/server', () => ({
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
}));

vi.mock('../../../src/repositories/webauthn-credential.repository.js', () => ({
  webauthnCredentialRepository: { listByAdmin: vi.fn().mockResolvedValue([]) },
}));

import { WebAuthnService } from '../../../src/services/auth/webauthn.service.js';
import { webauthnChallengeService } from '../../../src/services/auth/webauthn-challenge.service.js';

vi.mock('../../../src/config/environment.js', () => ({
  env: {
    NODE_ENV: 'production',
    CORS_ORIGIN: '*',
    WEBAUTHN_RP_ID: undefined,
    WEBAUTHN_ORIGIN: undefined,
  },
}));

vi.mock('../../../src/repositories/admin-user.repository.js', () => ({
  adminUserRepository: {
    findById: vi.fn().mockResolvedValue({ id: 1, username: 'admin' }),
    update: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('WebAuthnService challenge encoding', () => {
  const service = new WebAuthnService();

  beforeEach(() => {
    vi.spyOn(webauthnChallengeService, 'create').mockReturnValue({
      challengeId: 'challenge-id',
      challenge: KNOWN_CHALLENGE,
    });
  });

  it('emits the exact stored challenge for registration', async () => {
    const options = await service.beginRegistration(1, 'admin');
    expect(options.options.challenge).toBe(KNOWN_CHALLENGE);
    expect(generateRegistrationOptions).toHaveBeenCalledWith(
      expect.objectContaining({ challenge: new Uint8Array(Buffer.from(KNOWN_CHALLENGE, 'base64url')) })
    );
  });

  it('emits the exact stored challenge for authentication', async () => {
    const options = await service.beginAuthentication();
    expect(options.options.challenge).toBe(KNOWN_CHALLENGE);
    expect(generateAuthenticationOptions).toHaveBeenCalledWith(
      expect.objectContaining({ challenge: new Uint8Array(Buffer.from(KNOWN_CHALLENGE, 'base64url')) })
    );
  });

  it('does not crash when CORS_ORIGIN is a wildcard', async () => {
    // Regression: new URL('*') threw TypeError in rpConfig, breaking every
    // passkey endpoint when deployments set CORS_ORIGIN=* without WebAuthn env.
    await expect(service.beginRegistration(1, 'admin')).resolves.toBeDefined();
    await expect(service.beginAuthentication()).resolves.toBeDefined();
    expect(generateRegistrationOptions).toHaveBeenCalledWith(
      expect.objectContaining({ rpID: 'localhost' })
    );
  });
});
