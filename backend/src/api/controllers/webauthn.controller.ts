import type { Request, Response, NextFunction } from 'express';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { authService } from '../../services/auth/auth.service.js';
import { rateLimiterService } from '../../services/auth/rate-limiter.service.js';
import { webauthnService } from '../../services/auth/webauthn.service.js';
import { logger } from '../../config/logger.js';

const PASSKEY_RATE_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

function requestOrigin(req: Request): string | undefined {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin) return origin;
  const host = req.headers.host;
  if (typeof host === 'string' && host) return `http://${host}`;
  return undefined;
}

function clientIp(req: Request): string {
  return req.ip || 'unknown';
}

function rateLimited(req: Request, res: Response, key: string): boolean {
  if (
    rateLimiterService.isAllowed(
      `${key}:${clientIp(req)}`,
      PASSKEY_RATE_LIMIT.max,
      PASSKEY_RATE_LIMIT.windowMs
    )
  ) {
    return false;
  }
  res.status(429).json({
    success: false,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many passkey attempts. Please try again later.',
  });
  return true;
}

function issueSession(res: Response, user: { id: number; username: string }): void {
  const token = authService.generateToken({ userId: user.id, username: user.username });
  res.cookie('wamr-auth-token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: 24 * 60 * 60 * 1000,
  });
}

export class WebAuthnController {
  /** GET /api/webauthn/registration/options — requires an authenticated session. */
  async registrationOptions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = (req as Request & { user?: { userId: number; username: string } }).user;
      if (!user) {
        res
          .status(401)
          .json({ success: false, code: 'UNAUTHORIZED', message: 'Authentication required' });
        return;
      }
      if (rateLimited(req, res, 'passkey-register')) return;
      const result = await webauthnService.beginRegistration(
        user.userId,
        user.username,
        requestOrigin(req)
      );
      res.set('Cache-Control', 'no-store');
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  /** POST /api/webauthn/registration/verify — requires an authenticated session. */
  async registrationVerify(req: Request, res: Response): Promise<void> {
    try {
      const user = (req as Request & { user?: { userId: number; username: string } }).user;
      if (!user) {
        res
          .status(401)
          .json({ success: false, code: 'UNAUTHORIZED', message: 'Authentication required' });
        return;
      }
      if (rateLimited(req, res, 'passkey-register')) return;
      const { challengeId, credential, name } = req.body;
      const registered = await webauthnService.completeRegistration(
        challengeId,
        user.userId,
        credential as RegistrationResponseJSON,
        name,
        requestOrigin(req)
      );
      res.status(201).json({ success: true, data: { credential: registered } });
    } catch (error) {
      if (error instanceof Error && error.message === 'INVALID_CHALLENGE') {
        res.status(400).json({
          success: false,
          code: 'INVALID_CHALLENGE',
          message: 'Passkey request expired. Please try again.',
        });
        return;
      }
      logger.warn({ error }, 'Passkey registration verification failed');
      res.status(400).json({
        success: false,
        code: 'REGISTRATION_FAILED',
        message: 'Could not register this passkey. Please try again.',
      });
    }
  }

  /** GET /api/webauthn/credentials — list passkeys for the current admin. */
  async listCredentials(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = (req as Request & { user?: { userId: number } }).user;
      if (!user) {
        res
          .status(401)
          .json({ success: false, code: 'UNAUTHORIZED', message: 'Authentication required' });
        return;
      }
      const credentials = await webauthnService.listCredentials(user.userId);
      res.status(200).json({ success: true, data: { credentials } });
    } catch (error) {
      next(error);
    }
  }

  /** DELETE /api/webauthn/credentials/:id — remove one passkey. */
  async deleteCredential(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = (req as Request & { user?: { userId: number } }).user;
      if (!user) {
        res
          .status(401)
          .json({ success: false, code: 'UNAUTHORIZED', message: 'Authentication required' });
        return;
      }
      const deleted = await webauthnService.deleteCredential(user.userId, Number(req.params.id));
      if (!deleted) {
        res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Passkey not found' });
        return;
      }
      logger.info({ userId: user.userId, credentialId: req.params.id }, 'Passkey deleted');
      res.status(200).json({ success: true, data: { message: 'Passkey removed' } });
    } catch (error) {
      next(error);
    }
  }

  /** POST /api/webauthn/authentication/options — discoverable, no session needed. */
  async authenticationOptions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (rateLimited(req, res, 'passkey-login')) return;
      const result = await webauthnService.beginAuthentication(requestOrigin(req));
      res.set('Cache-Control', 'no-store');
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  /** POST /api/webauthn/authentication/verify — sets the same auth cookie as password login. */
  async authenticationVerify(req: Request, res: Response): Promise<void> {
    try {
      if (rateLimited(req, res, 'passkey-login')) return;
      const { challengeId, credential } = req.body;
      const user = await webauthnService.completeAuthentication(
        challengeId,
        credential as AuthenticationResponseJSON,
        requestOrigin(req)
      );
      issueSession(res, user);
      logger.info({ userId: user.id, username: user.username }, 'Passkey login successful');
      res.status(200).json({
        success: true,
        data: {
          user: { id: user.id, username: user.username },
          message: 'Login successful',
        },
      });
    } catch (error) {
      if (
        error instanceof Error &&
        ['INVALID_CHALLENGE', 'INVALID_CREDENTIAL', 'AUTHENTICATION_FAILED'].includes(error.message)
      ) {
        res.status(401).json({
          success: false,
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid or expired passkey. Please try again.',
        });
        return;
      }
      logger.warn({ error }, 'Passkey authentication verification failed');
      res.status(401).json({
        success: false,
        code: 'AUTHENTICATION_FAILED',
        message: 'Passkey sign-in failed. Please try again.',
      });
    }
  }
}

export const webauthnController = new WebAuthnController();
