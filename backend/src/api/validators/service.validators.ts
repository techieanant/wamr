import { z } from 'zod';

/**
 * Service type enum
 */
const serviceTypeSchema = z.enum(['radarr', 'sonarr', 'seerr']);

/**
 * Docker service names and other single-label hosts resolve on an internal
 * network, so HTTP is allowed for them too. Public multi-label hosts still
 * require HTTPS.
 */
export function isAllowedServiceBaseUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return true;

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
  if (!hostname.includes('.')) return true;
  if (hostname.startsWith('192.168.') || hostname.startsWith('10.')) return true;
  // RFC 1918 172.16.0.0–172.31.255.255 (the old 172.2/172.3 prefix check
  // also allowed public 172.200.x and 172.30x.x addresses).
  const private172 = /^172\.(\d{1,3})\./.exec(hostname);
  if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return true;
  return false;
}

const urlSchema = z.string().url('Invalid URL format').refine(isAllowedServiceBaseUrl, {
  message: 'HTTPS is required for external URLs',
});

/**
 * Create service configuration validator
 */
export const createServiceConfigSchema = z
  .object({
    name: z
      .string()
      .min(3, 'Name must be at least 3 characters')
      .max(100, 'Name must not exceed 100 characters'),
    serviceType: serviceTypeSchema,
    baseUrl: urlSchema,
    apiKey: z
      .string()
      .min(20, 'API key must be at least 20 characters')
      .max(200, 'API key must not exceed 200 characters'),
    enabled: z.boolean().optional().default(true),
    priorityOrder: z
      .number()
      .int('Priority must be an integer')
      .min(1, 'Priority must be between 1 and 5')
      .max(5, 'Priority must be between 1 and 5'),
    maxResults: z
      .number()
      .int('Max results must be an integer')
      .min(1, 'Max results must be at least 1')
      .max(99, 'Max results must not exceed 99')
      .optional()
      .default(5),
    // Radarr/Sonarr specific fields (not applicable for Overseerr)
    qualityProfileId: z.number().int().positive().optional(),
    rootFolderPath: z.string().min(1).optional(),
    // Allow self-signed/untrusted TLS certificates
    allowInsecure: z.boolean().optional().default(false),
  })
  .refine(
    (data) => {
      // Radarr and Sonarr require qualityProfileId and rootFolderPath
      if (data.serviceType === 'radarr' || data.serviceType === 'sonarr') {
        return data.qualityProfileId !== undefined && data.rootFolderPath !== undefined;
      }
      return true;
    },
    {
      message: 'qualityProfileId and rootFolderPath are required for Radarr and Sonarr services',
      path: ['qualityProfileId'],
    }
  );

/**
 * Update service configuration validator (all fields optional except those being updated)
 */
export const updateServiceConfigSchema = z
  .object({
    name: z
      .string()
      .min(3, 'Name must be at least 3 characters')
      .max(100, 'Name must not exceed 100 characters')
      .optional(),
    baseUrl: urlSchema.optional(),
    apiKey: z
      .string()
      .min(20, 'API key must be at least 20 characters')
      .max(200, 'API key must not exceed 200 characters')
      .optional(),
    enabled: z.boolean().optional(),
    priorityOrder: z
      .number()
      .int('Priority must be an integer')
      .min(1, 'Priority must be between 1 and 5')
      .max(5, 'Priority must be between 1 and 5')
      .optional(),
    maxResults: z
      .number()
      .int('Max results must be an integer')
      .min(1, 'Max results must be at least 1')
      .max(99, 'Max results must not exceed 99')
      .optional(),
    // Radarr/Sonarr specific fields (not applicable for Overseerr)
    qualityProfileId: z.number().int().positive().optional(),
    rootFolderPath: z.string().min(1).optional(),
    // Allow self-signed/untrusted TLS certificates
    allowInsecure: z.boolean().optional(),
  })
  .strict();

/**
 * Test connection validator
 * Either provide serviceId to use stored credentials,
 * or provide serviceType, baseUrl, and apiKey for a new connection
 */
export const testConnectionSchema = z
  .object({
    serviceId: z.number().int().positive().optional(),
    serviceType: serviceTypeSchema.optional(),
    baseUrl: urlSchema.optional(),
    apiKey: z
      .string()
      .min(20, 'API key must be at least 20 characters')
      .max(200, 'API key must not exceed 200 characters')
      .optional(),
  })
  .refine(
    (data) => {
      // Either serviceId is provided, or all three fields (serviceType, baseUrl, apiKey)
      if (data.serviceId) return true;
      return data.serviceType && data.baseUrl && data.apiKey;
    },
    {
      message: 'Either provide serviceId, or all of serviceType, baseUrl, and apiKey',
    }
  );

/**
 * Service ID parameter validator
 */
export const serviceIdParamSchema = z.object({
  id: z.string().regex(/^\d+$/, 'Service ID must be a number').transform(Number),
});

/**
 * Get service metadata validator (for fetching quality profiles, root folders, etc.)
 * Either provide serviceId to use stored credentials,
 * or provide serviceType, baseUrl, and apiKey for a new connection
 */
export const getServiceMetadataSchema = z
  .object({
    serviceId: z.number().int().positive().optional(),
    serviceType: serviceTypeSchema.optional(),
    baseUrl: urlSchema.optional(),
    apiKey: z
      .string()
      .min(20, 'API key must be at least 20 characters')
      .max(200, 'API key must not exceed 200 characters')
      .optional(),
  })
  .refine(
    (data) => {
      // Either serviceId is provided, or all three fields (serviceType, baseUrl, apiKey)
      if (data.serviceId) return true;
      return data.serviceType && data.baseUrl && data.apiKey;
    },
    {
      message: 'Either provide serviceId, or all of serviceType, baseUrl, and apiKey',
    }
  );
