import { describe, expect, it } from 'vitest';
import { isAllowedServiceBaseUrl } from '../../../../src/api/validators/service.validators';

describe('isAllowedServiceBaseUrl', () => {
  it.each([
    'http://seerr:5055',
    'http://radarr:7878',
    'https://sonarr.example.com',
    'http://localhost:5055',
    'http://192.168.1.10:7878',
    'http://10.0.0.128:5055',
    'http://172.16.0.2:8989',
    'http://172.31.255.254:8989',
  ])('allows %s', (url) => {
    expect(isAllowedServiceBaseUrl(url)).toBe(true);
  });

  it.each([
    'http://seerr.example.com:5055',
    'http://172.15.0.1:8989',
    'http://172.32.0.1:8989',
    'not-a-url',
  ])('rejects %s', (url) => {
    expect(isAllowedServiceBaseUrl(url)).toBe(false);
  });
});
