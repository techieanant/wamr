import { z } from 'zod';

const base64Url = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[A-Za-z0-9_-]+={0,2}$/);

export const registrationResponseSchema = z.object({
  challengeId: z.string().uuid(),
  credential: z.object({
    id: base64Url,
    rawId: base64Url,
    type: z.literal('public-key'),
    response: z.object({
      clientDataJSON: base64Url,
      attestationObject: base64Url,
    }),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  }),
  name: z.string().trim().min(1).max(50).optional(),
});

export const authenticationResponseSchema = z.object({
  challengeId: z.string().uuid(),
  credential: z.object({
    id: base64Url,
    rawId: base64Url,
    type: z.literal('public-key'),
    response: z.object({
      clientDataJSON: base64Url,
      authenticatorData: base64Url,
      signature: base64Url,
      userHandle: base64Url.nullable().optional(),
    }),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  }),
});

export const credentialIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export type RegistrationResponseInput = z.infer<typeof registrationResponseSchema>;
export type AuthenticationResponseInput = z.infer<typeof authenticationResponseSchema>;
