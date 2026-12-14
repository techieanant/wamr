import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransportFuture,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { env } from '../../config/environment.js';
import { logger } from '../../config/logger.js';
import { adminUserRepository } from '../../repositories/admin-user.repository.js';
import {
  webauthnCredentialRepository,
  type WebAuthnCredentialRecord,
} from '../../repositories/webauthn-credential.repository.js';
import { webauthnChallengeService } from './webauthn-challenge.service.js';

function toWebAuthnCredential(record: WebAuthnCredentialRecord) {
  const publicKey = Buffer.from(record.publicKey, 'base64url');
  return {
    id: record.credentialId,
    publicKey: new Uint8Array(publicKey),
    counter: record.counter,
    transports: (record.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined,
  };
}

function rpConfig(requestOrigin?: string): { rpID: string; expectedOrigins: string[] } {
  const fallbackHost = (() => {
    if (!requestOrigin) return 'localhost';
    try {
      return new URL(requestOrigin).hostname;
    } catch {
      return 'localhost';
    }
  })();
  // Config-derived only: never trust the request's Host or Origin header for
  // the RP identity, otherwise a forged header could change verification.
  // CORS_ORIGIN may be a wildcard ("*") rather than a URL; when no explicit
  // WebAuthn config is present, fall back to the request's own host so the RP
  // still matches the page the user is on instead of crashing on "*" parsing.
  const rpID =
    env.WEBAUTHN_RP_ID ||
    (env.CORS_ORIGIN.includes('*') ? fallbackHost : new URL(env.CORS_ORIGIN).hostname);
  const configured = env.WEBAUTHN_ORIGIN
    ? env.WEBAUTHN_ORIGIN.split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    : env.CORS_ORIGIN.includes('*')
      ? []
      : [env.CORS_ORIGIN];
  // Local Vite dev serves the app on 5173 while the API lives on 4000; the
  // browser passes the page origin (5173) in clientDataJSON.
  const expectedOrigins =
    configured.length > 0
      ? env.NODE_ENV === 'production'
        ? configured
        : [...new Set([...configured, 'http://localhost:3000', 'http://localhost:5173'])]
      : [`http://${fallbackHost}`];
  return { rpID, expectedOrigins };
}

/** Human-readable user handle that maps back to the single admin account. */
function userHandleFor(userId: number): Uint8Array<ArrayBuffer> {
  const handle = new Uint8Array(new ArrayBuffer(32));
  new DataView(handle.buffer).setUint32(0, userId, false);
  return handle;
}

function userIdFromHandle(handle: string | undefined): number | null {
  if (!handle) return null;
  try {
    const buffer = Buffer.from(handle, 'base64url');
    if (buffer.length !== 32) return null;
    const userId = buffer.readUInt32BE(0);
    return userId > 0 ? userId : null;
  } catch {
    return null;
  }
}

export class WebAuthnService {
  async beginRegistration(userId: number, username: string, requestOrigin?: string) {
    const { rpID } = rpConfig(requestOrigin);
    const existing = await webauthnCredentialRepository.listByAdmin(userId);
    const { challengeId, challenge } = webauthnChallengeService.create('registration', userId);
    // The stored challenge is base64url text. Pass the decoded bytes so
    // simplewebauthn emits the same base64url value in options and verifies
    // the identical value from clientDataJSON.
    const options = await generateRegistrationOptions({
      rpName: 'WAMR',
      rpID,
      userName: username,
      userDisplayName: username,
      userID: userHandleFor(userId),
      challenge: new Uint8Array(Buffer.from(challenge, 'base64url')),
      attestationType: 'none',
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'preferred',
      },
      excludeCredentials: existing.map((credential) => ({
        id: credential.credentialId,
        transports: (credential.transports ?? undefined) as
          | AuthenticatorTransportFuture[]
          | undefined,
      })),
    });
    return { challengeId, options };
  }

  async completeRegistration(
    challengeId: string,
    userId: number,
    response: RegistrationResponseJSON,
    requestedName?: string,
    requestOrigin?: string
  ) {
    const challenge = webauthnChallengeService.consume(challengeId, 'registration', userId);
    if (!challenge) {
      throw new Error('INVALID_CHALLENGE');
    }
    const { rpID, expectedOrigins } = rpConfig(requestOrigin);
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
    if (!verification.verified || !verification.registrationInfo) {
      throw new Error('REGISTRATION_FAILED');
    }

    const info = verification.registrationInfo;
    const credential = await webauthnCredentialRepository.create({
      adminUserId: userId,
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey).toString('base64url'),
      counter: info.credential.counter,
      transports: info.credential.transports ?? null,
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
      name:
        requestedName || (info.credentialDeviceType === 'multiDevice' ? 'Passkey' : 'Security key'),
    });
    logger.info({ userId, credentialId: credential.credentialId }, 'Passkey registered');
    return this.publicCredential(credential);
  }

  async beginAuthentication(requestOrigin?: string) {
    const { rpID } = rpConfig(requestOrigin);
    const { challengeId, challenge } = webauthnChallengeService.create('authentication', null);
    // Discoverable credentials: omitting allowCredentials lets the browser
    // present any passkey for this RP and return its userHandle.
    const options = await generateAuthenticationOptions({
      rpID,
      challenge: new Uint8Array(Buffer.from(challenge, 'base64url')),
      userVerification: 'preferred',
    });
    return { challengeId, options };
  }

  /**
   * Verify a passkey assertion and resolve it to the admin account encoded in
   * the discoverable credential's userHandle.
   */
  async completeAuthentication(
    challengeId: string,
    response: AuthenticationResponseJSON,
    requestOrigin?: string
  ) {
    const challenge = webauthnChallengeService.consume(challengeId, 'authentication', null);
    if (!challenge) {
      throw new Error('INVALID_CHALLENGE');
    }

    const userId = userIdFromHandle(response.response.userHandle);
    const credential = userId
      ? await webauthnCredentialRepository.findByCredentialId(response.id)
      : undefined;
    if (!credential || credential.adminUserId !== userId) {
      logger.warn({ userId }, 'Passkey assertion for unknown credential');
      throw new Error('INVALID_CREDENTIAL');
    }

    const { rpID, expectedOrigins } = rpConfig(requestOrigin);
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: rpID,
      credential: toWebAuthnCredential(credential),
      requireUserVerification: false,
    });
    if (!verification.verified) {
      throw new Error('AUTHENTICATION_FAILED');
    }

    await webauthnCredentialRepository.updateCounter(
      credential.id,
      verification.authenticationInfo.newCounter,
      verification.authenticationInfo.credentialBackedUp
    );
    const user = await adminUserRepository.findById(userId);
    if (!user) throw new Error('INVALID_CREDENTIAL');
    await adminUserRepository.update(userId, { lastLoginAt: new Date() });
    return user;
  }

  async listCredentials(userId: number) {
    const credentials = await webauthnCredentialRepository.listByAdmin(userId);
    return credentials.map((credential) => this.publicCredential(credential));
  }

  async deleteCredential(userId: number, credentialId: number): Promise<boolean> {
    return webauthnCredentialRepository.delete(credentialId, userId);
  }

  private publicCredential(credential: WebAuthnCredentialRecord) {
    return {
      id: credential.id,
      name: credential.name,
      deviceType: credential.deviceType,
      backedUp: credential.backedUp,
      createdAt: credential.createdAt.toISOString(),
      lastUsedAt: credential.lastUsedAt?.toISOString() ?? null,
    };
  }
}

export const webauthnService = new WebAuthnService();
