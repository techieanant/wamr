import { Router } from 'express';
import { webauthnController } from '../controllers/webauthn.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validation.middleware.js';
import {
  authenticationResponseSchema,
  credentialIdParamSchema,
  registrationResponseSchema,
} from '../validators/webauthn.validators.js';

const router = Router();

// Registration and management require an existing authenticated (password) session.
router.get('/registration/options', authMiddleware, (req, res, next) =>
  webauthnController.registrationOptions(req, res, next)
);
router.post(
  '/registration/verify',
  authMiddleware,
  validate(registrationResponseSchema),
  (req, res) => webauthnController.registrationVerify(req, res)
);
router.get('/credentials', authMiddleware, (req, res, next) =>
  webauthnController.listCredentials(req, res, next)
);
router.delete(
  '/credentials/:id',
  authMiddleware,
  validate(credentialIdParamSchema, 'params'),
  (req, res, next) => webauthnController.deleteCredential(req, res, next)
);

// Discoverable passkey sign-in is public but rate-limited in the controller.
router.get('/authentication/options', (req, res, next) =>
  webauthnController.authenticationOptions(req, res, next)
);
router.post('/authentication/verify', validate(authenticationResponseSchema), (req, res) =>
  webauthnController.authenticationVerify(req, res)
);

export default router;
