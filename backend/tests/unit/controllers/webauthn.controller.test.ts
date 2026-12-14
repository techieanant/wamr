import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const { beginRegistration, completeAuthentication, generateToken } = vi.hoisted(() => ({
  beginRegistration: vi.fn(),
  completeAuthentication: vi.fn(),
  generateToken: vi.fn(() => 'session-token'),
}));

function makeReq(extra: Record<string, unknown> = {}) {
  return {
    ip: '127.0.0.1',
    headers: { origin: 'https://wamr.example.com', host: 'wamr.example.com' },
    ...extra,
  } as unknown as Request;
}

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
    const req = makeReq({ user: { userId: 1, username: 'admin' } });
    const res = makeRes();
    await webauthnController.registrationOptions(req, res, next);
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(beginRegistration).toHaveBeenCalledWith(
      1,
      'admin',
      'https://wamr.example.com'
    );
  });

  it('issues the shared auth cookie after passkey login', async () => {
    completeAuthentication.mockResolvedValue({ id: 1, username: 'admin' });
    const req = makeReq({ body: { challengeId: 'c1', credential: { id: 'abc', response: {} } } });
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
    const req = makeReq({ body: { challengeId: 'bad', credential: { id: 'abc', response: {} } } });
    const res = makeRes();
    await webauthnController.authenticationVerify(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INVALID_CREDENTIALS' })
    );
    expect(res.cookie).not.toHaveBeenCalled();
  });
});
