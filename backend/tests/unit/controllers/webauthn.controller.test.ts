import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const { beginRegistration, completeAuthentication, generateToken } = vi.hoisted(() => ({
  beginRegistration: vi.fn(),
  completeAuthentication: vi.fn(),
  generateToken: vi.fn(() => 'session-token'),
}));

vi.mock('../../../src/services/auth/webauthn.service.js', () => ({
  webauthnService: { beginRegistration, completeAuthentication },
}));
vi.mock('../../../src/services/auth/auth.service.js', () => ({
  authService: { generateToken },
}));
vi.mock('../../../src/services/auth/rate-limiter.service.js', () => ({
  rateLimiterService: { isAllowed: () => true },
}));

import { webauthnController } from '../../../src/api/controllers/webauthn.controller.js';

function makeRes() {
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    cookie: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  };
  return res as unknown as Response & typeof res;
}

const next = vi.fn() as NextFunction;

describe('WebAuthnController', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires an authenticated session for registration options', async () => {
    const res = makeRes();
    await webauthnController.registrationOptions({} as Request, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(beginRegistration).not.toHaveBeenCalled();
  });

  it('sets no-store and returns registration options', async () => {
    const options = { challengeId: 'c1', options: { rp: { name: 'WAMR' } } };
    beginRegistration.mockResolvedValue(options);
    const req = { user: { userId: 1, username: 'admin' }, ip: '127.0.0.1' } as unknown as Request;
    const res = makeRes();
    await webauthnController.registrationOptions(req, res, next);
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('issues the shared auth cookie after passkey login', async () => {
    completeAuthentication.mockResolvedValue({ id: 1, username: 'admin' });
    const req = {
      body: { challengeId: 'c1', credential: { id: 'abc', response: {} } },
      ip: '127.0.0.1',
    } as unknown as Request;
    const res = makeRes();
    await webauthnController.authenticationVerify(req, res);
    expect(generateToken).toHaveBeenCalledWith({ userId: 1, username: 'admin' });
    expect(res.cookie).toHaveBeenCalledWith(
      'wamr-auth-token',
      'session-token',
      expect.objectContaining({ httpOnly: true, sameSite: 'strict' })
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns generic credentials error for invalid challenges', async () => {
    completeAuthentication.mockRejectedValue(new Error('INVALID_CHALLENGE'));
    const req = {
      body: { challengeId: 'bad', credential: { id: 'abc', response: {} } },
      ip: '127.0.0.1',
    } as unknown as Request;
    const res = makeRes();
    await webauthnController.authenticationVerify(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INVALID_CREDENTIALS' })
    );
    expect(res.cookie).not.toHaveBeenCalled();
  });
});
