import { randomBytes, randomUUID } from 'crypto';
import { logger } from '../../config/logger.js';

export type WebAuthnCeremony = 'registration' | 'authentication';

interface ChallengeEntry {
  challenge: string;
  ceremony: WebAuthnCeremony;
  userId: number | null;
  createdAt: number;
}

const CHALLENGE_TTL_MS = 60_000;
const MAX_PENDING_CHALLENGES = 512;

/**
 * In-memory, single-use WebAuthn challenges. Challenges are bound to the
 * ceremony and (for registration) the authenticated admin user. Process
 * restarts invalidate pending ceremonies, which is the safe failure mode.
 */
export class WebAuthnChallengeService {
  private readonly challenges = new Map<string, ChallengeEntry>();

  create(
    ceremony: WebAuthnCeremony,
    userId: number | null
  ): { challengeId: string; challenge: string } {
    this.prune();
    if (this.challenges.size >= MAX_PENDING_CHALLENGES) {
      throw new Error('Too many pending passkey attempts');
    }
    const challengeId = randomUUID();
    // Store the challenge in base64url form: that is exactly what
    // simplewebauthn puts in options.challenge and reads back from
    // clientDataJSON. A plain string would be UTF-8 re-encoded on generation
    // but compared as base64url on verification, so ceremonies always failed.
    const challenge = randomBytes(32).toString('base64url');
    this.challenges.set(challengeId, { challenge, ceremony, userId, createdAt: Date.now() });
    return { challengeId, challenge };
  }

  /**
   * Consume a challenge only if it matches the ceremony/user and is unexpired.
   * The value is removed whether verification succeeds or fails.
   */
  consume(challengeId: string, ceremony: WebAuthnCeremony, userId: number | null): string | null {
    this.prune();
    const entry = this.challenges.get(challengeId);
    if (!entry || entry.ceremony !== ceremony || entry.userId !== userId) {
      this.challenges.delete(challengeId);
      return null;
    }
    this.challenges.delete(challengeId);
    if (Date.now() - entry.createdAt > CHALLENGE_TTL_MS) return null;
    return entry.challenge;
  }

  private prune(): void {
    const cutoff = Date.now() - CHALLENGE_TTL_MS;
    for (const [id, entry] of this.challenges) {
      if (entry.createdAt < cutoff) {
        this.challenges.delete(id);
      }
    }
    if (this.challenges.size > 0)
      logger.debug({ count: this.challenges.size }, 'WebAuthn challenges');
  }
}

export const webauthnChallengeService = new WebAuthnChallengeService();
