import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { createLogger } from '@/lib/logger';

const logger = createLogger('whatsapp');
import { apiClient } from '../services/api.client';
import { useSocket } from './use-socket';
import type {
  WhatsAppConnection,
  WhatsAppActionResponse,
  MessageFilterConfig,
  WhatsAppStatusEvent,
  ParticipatingGroup,
} from '../types/whatsapp.types';

/**
 * Get WhatsApp connection status (initial load only)
 */
async function getWhatsAppStatus(): Promise<WhatsAppConnection> {
  return await apiClient.get<WhatsAppConnection>('/api/whatsapp/status');
}

/**
 * Connect to WhatsApp (initiate connection)
 */
/** List groups the linked account can see, for the chat allowlist picker. */
async function getParticipatingGroups(): Promise<{ groups: ParticipatingGroup[] }> {
  return await apiClient.get<{ groups: ParticipatingGroup[] }>('/api/whatsapp/groups');
}

async function connectWhatsApp(): Promise<WhatsAppActionResponse> {
  return await apiClient.post<WhatsAppActionResponse>('/api/whatsapp/connect');
}

/**
 * Disconnect from WhatsApp
 */
async function disconnectWhatsApp(): Promise<WhatsAppActionResponse> {
  return await apiClient.post<WhatsAppActionResponse>('/api/whatsapp/disconnect');
}

/**
 * Restart WhatsApp connection
 */
async function restartWhatsApp(): Promise<WhatsAppActionResponse> {
  return await apiClient.post<WhatsAppActionResponse>('/api/whatsapp/restart');
}

/**
 * Reset WhatsApp session - clears session data and requires fresh QR scan
 */
async function resetWhatsAppSession(): Promise<WhatsAppActionResponse> {
  return await apiClient.post<WhatsAppActionResponse>('/api/whatsapp/reset-session');
}

/**
 * Update message filter configuration
 */
async function updateMessageFilter(
  config: MessageFilterConfig
): Promise<WhatsAppActionResponse & MessageFilterConfig> {
  return await apiClient.put<WhatsAppActionResponse & MessageFilterConfig>(
    '/api/whatsapp/filter',
    config
  );
}

/**
 * Hook for WhatsApp status management with WebSocket real-time updates
 */
export function useWhatsApp() {
  const queryClient = useQueryClient();
  const { on, isConnected: socketConnected } = useSocket();

  // Query for WhatsApp status (initial load only, no polling)
  const statusQuery = useQuery({
    queryKey: ['whatsapp', 'status'],
    queryFn: getWhatsAppStatus,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnMount: true,
    // A 429 (or 401 during re-auth) must never leave the page stuck on
    // "Loading WhatsApp status..." forever.
    retry: false,
  });

  // Groups available for the chat allowlist picker (only useful when connected)
  const groupsQuery = useQuery({
    queryKey: ['whatsapp', 'groups'],
    queryFn: getParticipatingGroups,
    enabled: statusQuery.data?.isConnected ?? false,
    retry: false,
    staleTime: 30_000,
  });

  // Mutation to connect
  const connectMutation = useMutation({
    mutationFn: connectWhatsApp,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'] });
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'groups'] });
    },
  });

  const invalidateGroups = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['whatsapp', 'groups'] });
  }, [queryClient]);

  // Mutation to disconnect
  const disconnectMutation = useMutation({
    mutationFn: disconnectWhatsApp,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'] });
      queryClient.refetchQueries({ queryKey: ['whatsapp', 'status'] });
      invalidateGroups();
    },
  });

  // Mutation to restart
  const restartMutation = useMutation({
    mutationFn: restartWhatsApp,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'] });
      invalidateGroups();
    },
  });

  // Mutation to reset session (clear all session data)
  const resetSessionMutation = useMutation({
    mutationFn: resetWhatsAppSession,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'] });
      queryClient.refetchQueries({ queryKey: ['whatsapp', 'status'] });
      invalidateGroups();
    },
  });

  // Mutation to update message filter
  const updateFilterMutation = useMutation({
    mutationFn: updateMessageFilter,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'] });
    },
  });

  // Listen for real-time status updates via WebSocket
  useEffect(() => {
    if (!socketConnected) return;

    // Listen to 'whatsapp:status' events (connection state changes with phone number)
    const cleanupStatus = on(
      'whatsapp:status',
      (data: WhatsAppStatusEvent | WhatsAppStatusEvent[]) => {
        // Handle array-wrapped data from Socket.IO
        const statusData = Array.isArray(data) ? data[0] : data;

        logger.debug('📱 Received whatsapp:status event:', statusData);

        if (!statusData.status) return;

        queryClient.setQueryData(
          ['whatsapp', 'status'],
          (old: WhatsAppConnection | undefined): WhatsAppConnection => {
            const status = (statusData.status ?? '').toUpperCase() as WhatsAppConnection['status'];
            const isConnected = statusData.status === 'connected';

            const newData: WhatsAppConnection = old
              ? {
                  ...old,
                  isConnected,
                  status,
                  phoneNumber: statusData.phoneNumber || old.phoneNumber || null,
                }
              : {
                  isConnected,
                  status,
                  phoneNumber: statusData.phoneNumber || null,
                  lastConnectedAt: null,
                  filterType: null,
                  filterValue: null,
                  processFromSelf: false,
                  processGroups: false,
                  processPrivateChats: true,
                  allowedGroupJids: [],
                  allowedPrivateJids: [],
                  markOnlineOnConnect: false,
                  autoApprovalMode: 'auto_approve',
                  exceptionsEnabled: false,
                  exceptionContacts: [],
                };

            logger.debug('📝 Updated query data:', { old, new: newData });
            return newData;
          }
        );

        // When connection completes, refetch full status to get filter settings
        if (statusData.status === 'connected') {
          logger.debug('Received connected status, forcing immediate refetch');
          queryClient.refetchQueries({ queryKey: ['whatsapp', 'status'] });
          invalidateGroups();
        } else {
          queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'], refetchType: 'none' });
        }
      }
    );

    // Listen to 'status-change' events (loading progress updates)
    const cleanupStatusChange = on('status-change', (data: unknown) => {
      // Handle array-wrapped data from Socket.IO
      const statusData = (Array.isArray(data) ? data[0] : data) as {
        status?: string;
        progress?: number;
      };

      if (!statusData.status) return;

      queryClient.setQueryData(
        ['whatsapp', 'status'],
        (old: WhatsAppConnection | undefined): WhatsAppConnection => {
          const status = (statusData.status ?? '').toUpperCase() as WhatsAppConnection['status'];
          const isConnected = statusData.status === 'connected';

          if (old) {
            return { ...old, isConnected, status };
          }

          return {
            isConnected,
            status,
            phoneNumber: null,
            lastConnectedAt: null,
            filterType: null,
            filterValue: null,
            processFromSelf: false,
            processGroups: false,
            processPrivateChats: true,
            allowedGroupJids: [],
            allowedPrivateJids: [],
            markOnlineOnConnect: false,
            autoApprovalMode: 'auto_approve',
            exceptionsEnabled: false,
            exceptionContacts: [],
          };
        }
      );

      // When loading reaches 100%, wait a bit then refetch to get final connected status
      if (statusData.status === 'loading' && statusData.progress === 100) {
        logger.debug('Loading reached 100%, scheduling status refetch...');
        setTimeout(() => {
          queryClient.refetchQueries({ queryKey: ['whatsapp', 'status'] });
        }, 2000); // Wait 2 seconds for WhatsApp to fully connect
      } else {
        queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'], refetchType: 'none' });
      }
    });

    return () => {
      cleanupStatus();
      cleanupStatusChange();
    };
  }, [on, socketConnected, queryClient, invalidateGroups]);

  return {
    // Status
    status: statusQuery.data,
    isLoading: statusQuery.isLoading,
    error: statusQuery.error,

    // Group picker
    groups: groupsQuery.data?.groups ?? [],
    isLoadingGroups: groupsQuery.isLoading,
    refreshGroups: () => groupsQuery.refetch(),

    // Actions
    connect: connectMutation.mutate,
    disconnect: disconnectMutation.mutate,
    restart: restartMutation.mutate,
    resetSession: resetSessionMutation.mutate,
    updateFilter: updateFilterMutation.mutate,

    // Mutation states
    isConnecting: connectMutation.isPending,
    isDisconnecting: disconnectMutation.isPending,
    isRestarting: restartMutation.isPending,
    isResettingSession: resetSessionMutation.isPending,
    isUpdatingFilter: updateFilterMutation.isPending,

    // Action results
    connectError: connectMutation.error,
    disconnectError: disconnectMutation.error,
    restartError: restartMutation.error,
    resetSessionError: resetSessionMutation.error,
    updateFilterError: updateFilterMutation.error,
  };
}
