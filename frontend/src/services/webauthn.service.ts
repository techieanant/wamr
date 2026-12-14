import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { apiClient } from './api.client';

export interface PasskeySummary {
  id: number;
  name: string;
  deviceType: 'singleDevice' | 'multiDevice';
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

interface OptionsResponse<T> {
  success: boolean;
  data: T;
}

function messageFrom(error: unknown): string {
  return error && typeof error === 'object' && 'message' in error
    ? String(error.message)
    : 'Something went wrong';
}

export const webauthnService = {
  async listPasskeys(): Promise<PasskeySummary[]> {
    const response = await apiClient.get<OptionsResponse<{ credentials: PasskeySummary[] }>>(
      '/api/webauthn/credentials'
    );
    return response.data.credentials;
  },

  async registerPasskey(name?: string): Promise<PasskeySummary> {
    const options = await apiClient.get<
      OptionsResponse<{
        challengeId: string;
        options: Parameters<typeof startRegistration>[0]['optionsJSON'];
      }>
    >('/api/webauthn/registration/options');
    const credential = await startRegistration({ optionsJSON: options.data.options });
    const result = await apiClient.post<OptionsResponse<{ credential: PasskeySummary }>>(
      '/api/webauthn/registration/verify',
      { challengeId: options.data.challengeId, credential, name }
    );
    return result.data.credential;
  },

  async deletePasskey(id: number): Promise<void> {
    await apiClient.delete(`/api/webauthn/credentials/${id}`);
  },

  async signInWithPasskey(): Promise<void> {
    const options = await apiClient.get<
      OptionsResponse<{
        challengeId: string;
        options: Parameters<typeof startAuthentication>[0]['optionsJSON'];
      }>
    >('/api/webauthn/authentication/options');
    const credential = await startAuthentication({ optionsJSON: options.data.options });
    try {
      await apiClient.post('/api/webauthn/authentication/verify', {
        challengeId: options.data.challengeId,
        credential,
      });
    } catch (error) {
      // The browser explains cancellations; server failures should not read as one.
      throw new Error(messageFrom(error));
    }
  },
};
