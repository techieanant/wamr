import {
  makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  jidDecode,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import type { proto } from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';

type WASocket = ReturnType<typeof makeWASocket>;
import { logger } from '../../config/logger.js';
import { env } from '../../config/environment.js';
import { hashingService } from '../encryption/hashing.service.js';
import { contactRepository } from '../../repositories/contact.repository.js';
import { whatsappConnectionRepository } from '../../repositories/whatsapp-connection.repository.js';
import type { WhatsAppConnectionStatus } from '../../models/whatsapp-connection.model.js';
import { isChatInScope } from './chat-scope.js';

export interface ParticipatingGroup {
  jid: string;
  name: string;
  size: number | null;
}

/**
 * Baileys message type (simplified for our use case)
 * In Baileys v7+, messages can come from LID (@lid) or PN (@s.whatsapp.net)
 * remoteJidAlt contains the alternative JID (PN if primary is LID, or vice versa)
 */
export interface BaileysMessage {
  key: proto.IMessageKey & {
    remoteJidAlt?: string; // Alternative JID (PN if LID, LID if PN)
    participantAlt?: string; // Alternative participant (for groups)
    senderPn?: string; // Sender phone number JID (present on LID messages)
    participantPn?: string; // Participant phone number JID (present on LID group messages)
  };
  message: proto.IMessage | null | undefined;
  messageTimestamp: number | bigint | null | undefined;
  pushName?: string | null;
}

/**
 * WhatsApp Web client service
 * Wraps @whiskeysockets/baileys with session persistence and event handling
 */
export class WhatsAppClientService {
  private sock: WASocket | null = null;
  private isInitializing = false;
  private hasCalledReady = false; // Track if ready callback has been called for current connection
  private initializationTimeout: NodeJS.Timeout | null = null;
  private markOnlineOnConnect = false; // Updated on initialize() and via setMarkOnlineOnConnect()

  // Auto-reconnect state. When a non-loggedOut close arrives and we previously had a
  // live session, we retry with a capped exponential backoff. The user can always
  // interrupt by calling disconnect()/logout() (which calls cancelReconnect()).
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private static readonly RECONNECT_DELAYS_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;
  private static readonly MAX_RECONNECT_ATTEMPTS = 5;

  // Cached WA Web version. fetchLatestBaileysVersion() scrapes raw.githubusercontent.com
  // on every call — without a cache, every auto-reconnect attempt blocks on GitHub.
  // Re-fetch at most once per hour; fall back to the last known value when offline.
  private static cachedWaVersion: [number, number, number] | null = null;
  private static waVersionFetchedAt = 0;
  private static readonly WA_VERSION_TTL_MS = 60 * 60 * 1000; // 1 hour
  private static inFlightVersionFetch: Promise<[number, number, number]> | null = null;

  private qrCodeCallback: ((qr: string) => void) | null = null;
  private messageCallback: ((message: BaileysMessage) => void) | null = null;
  private readyCallback: (() => void) | null = null;
  private disconnectedCallback: (() => void) | null = null;
  private saveCreds: (() => Promise<void>) | null = null;

  // Track message IDs that the bot sent programmatically, so we can distinguish
  // bot responses from user-typed messages when both carry fromMe=true.
  private sentMessageIds = new Map<string, number>(); // key.id → timestamp
  private readonly SENT_MSG_TTL_MS = 30_000; // Keep for 30s — ample for the upsert event to arrive

  /**
   * Check if a message key ID was sent by the bot programmatically.
   * Used by MessageHandlerService to skip re-processing bot responses.
   */
  isSentByBot(keyId: string): boolean {
    const now = Date.now();
    // Purge stale entries to prevent unbounded growth
    for (const [k, ts] of this.sentMessageIds) {
      if (now - ts > this.SENT_MSG_TTL_MS) this.sentMessageIds.delete(k);
    }
    return this.sentMessageIds.has(keyId);
  }

  /**
   * Resolve the WA Web version to connect with: the fetched-latest version when it's
   * newer than the hardcoded fallback, otherwise the fallback.
   *
   * fetchLatestBaileysVersion() scrapes raw.githubusercontent.com on every call, so
   * results are cached for WA_VERSION_TTL_MS and concurrent callers share one in-flight
   * fetch. On fetch failure, the last cached value (or hardcoded fallback) is used so
   * reconnects never block on GitHub being reachable.
   */
  private static async getWaVersion(): Promise<[number, number, number]> {
    const FALLBACK: [number, number, number] = [2, 3000, 1044015310];
    const now = Date.now();

    if (
      WhatsAppClientService.cachedWaVersion &&
      now - WhatsAppClientService.waVersionFetchedAt < WhatsAppClientService.WA_VERSION_TTL_MS
    ) {
      return WhatsAppClientService.cachedWaVersion;
    }

    if (!WhatsAppClientService.inFlightVersionFetch) {
      WhatsAppClientService.inFlightVersionFetch = fetchLatestBaileysVersion()
        .then(({ version }) => {
          // Only accept the fetched version if it's actually newer than the fallback
          const resolved = version[2] > FALLBACK[2] ? version : FALLBACK;
          WhatsAppClientService.cachedWaVersion = resolved;
          WhatsAppClientService.waVersionFetchedAt = Date.now();
          logger.info({ version: resolved, fetched: version }, 'Using WA version for connection');
          return resolved;
        })
        .catch((err) => {
          logger.warn({ err }, 'Failed to fetch latest WA version, using fallback');
          // Keep last cached value if present; otherwise fall back to hardcoded.
          return WhatsAppClientService.cachedWaVersion ?? FALLBACK;
        })
        .finally(() => {
          WhatsAppClientService.inFlightVersionFetch = null;
        });
    }

    return WhatsAppClientService.inFlightVersionFetch;
  }

  /**
   * Initialize WhatsApp client
   */
  async initialize(): Promise<void> {
    if (this.sock || this.isInitializing) {
      logger.warn('WhatsApp client already initialized or initializing', {
        hasClient: !!this.sock,
        isInitializing: this.isInitializing,
      });
      return;
    }

    this.isInitializing = true;
    logger.info('Setting isInitializing=true, starting WhatsApp client initialization...');

    // Emit loading status to UI
    const { webSocketService, SocketEvents } = await import('../websocket/websocket.service.js');
    webSocketService.emit(SocketEvents.STATUS_CHANGE, { status: 'loading' });

    // Check if session files exist before initialization
    try {
      const fs = await import('fs/promises');
      const sessionPath = env.WHATSAPP_SESSION_PATH;
      const credsPath = `${sessionPath}/creds.json`;

      try {
        await fs.stat(credsPath);
        logger.info(
          { credsPath, exists: true },
          'Existing session credentials found, will attempt to restore'
        );
      } catch {
        logger.info(
          { credsPath, exists: false },
          'No existing session found, will need QR code scan'
        );
      }
    } catch (err) {
      logger.warn({ error: err }, 'Failed to check session directory');
    }

    try {
      logger.debug(
        {
          sessionPath: env.WHATSAPP_SESSION_PATH,
          nodeEnv: process.env.NODE_ENV,
        },
        'Creating WhatsApp client with Baileys configuration'
      );

      // Initialize multi-file auth state
      const { state, saveCreds } = await useMultiFileAuthState(env.WHATSAPP_SESSION_PATH);
      this.saveCreds = saveCreds;

      // Read persisted connection settings
      const connectionSettings = await whatsappConnectionRepository.getFirst();
      this.markOnlineOnConnect = connectionSettings?.markOnlineOnConnect ?? false;
      const markOnlineOnConnect = this.markOnlineOnConnect;

      // Use the latest known WA web version (cached, re-fetched at most hourly).
      // Check https://wppconnect.io/whatsapp-versions/ for the current version.
      const waVersion = await WhatsAppClientService.getWaVersion();

      // Build browser label: WAMR (DEV) in development, WAMR (PROD) in production
      const browserLabel = env.NODE_ENV === 'development' ? 'WAMR (DEV)' : 'WAMR (PROD)';

      // Create Baileys socket
      this.sock = makeWASocket({
        auth: state,
        printQRInTerminal: false, // We'll handle QR code ourselves via WebSocket
        browser: [browserLabel, 'Desktop', ''] as [string, string, string],
        version: waVersion,
        syncFullHistory: false,
        markOnlineOnConnect,
        // Disable auto-retry to handle reconnection manually
        retryRequestDelayMs: 2000,
      });

      logger.debug('WhatsApp Baileys socket instance created, setting up event handlers...');
      this.setupEventHandlers();

      // Set a timeout for initialization (60 seconds)
      // If client doesn't connect within this time, assume restoration failed
      this.initializationTimeout = setTimeout(async () => {
        if (this.isInitializing && !this.isReady()) {
          logger.error(
            'WhatsApp initialization timeout - session restoration appears to have failed'
          );
          await this.clearSessionAndRestart();
        }
      }, 60000); // 60 second timeout

      logger.info('WhatsApp Baileys client initialization started, waiting for connection...');
    } catch (error) {
      const errorDetails = {
        message: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
        type: error instanceof Error ? error.constructor.name : typeof error,
        error: error,
      };
      logger.error(errorDetails, 'Failed to initialize WhatsApp client');
      this.isInitializing = false;
      this.sock = null;
      throw error;
    }
  }

  /**
   * Setup event handlers for Baileys
   */
  private setupEventHandlers(): void {
    if (!this.sock) return;

    // Connection update event (handles QR, ready, disconnected states)
    this.sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      // Handle QR code generation
      if (qr) {
        logger.info('QR code generated');

        // Clear initialization timeout since we got a QR code (client is working)
        if (this.initializationTimeout) {
          clearTimeout(this.initializationTimeout);
          this.initializationTimeout = null;
        }

        try {
          // Update connection status
          await this.updateConnectionStatus('CONNECTING');

          // Emit status update via WebSocket
          const { qrCodeEmitterService } = await import('./qr-code-emitter.service.js');
          qrCodeEmitterService.emitConnectionStatus('connecting');

          // Store QR generation timestamp
          const connections = await whatsappConnectionRepository.findAll();
          if (connections.length > 0) {
            await whatsappConnectionRepository.update(connections[0].id, {
              qrCodeGeneratedAt: new Date(),
            });
          }

          // Emit QR code to connected clients via callback
          if (this.qrCodeCallback) {
            this.qrCodeCallback(qr);
          }
        } catch (error) {
          logger.error({ error }, 'Error handling QR code event');
        }
      }

      // Handle connection open (ready)
      if (connection === 'open') {
        logger.info('WhatsApp client is ready (connection open)');
        this.isInitializing = false;

        // A successful open means any pending auto-reconnect succeeded.
        // Cancel the timer (if we got here from manual initialize() there was none) and
        // reset the attempt counter so the next disconnect starts fresh.
        this.cancelReconnect();
        this.reconnectAttempts = 0;

        // Clear initialization timeout
        if (this.initializationTimeout) {
          clearTimeout(this.initializationTimeout);
          this.initializationTimeout = null;
        }

        try {
          // Get connected phone number from socket user
          let phoneNumber = 'unknown';

          if (this.sock?.user?.id) {
            // Extract phone number from JID (format: 1234567890:123@s.whatsapp.net)
            const decoded = jidDecode(this.sock.user.id);
            if (decoded?.user) {
              phoneNumber = decoded.user;
            }
          }

          if (phoneNumber === 'unknown') {
            logger.warn('Could not retrieve phone number from socket user, using fallback');
          }

          const phoneHash = await hashingService.hashPhoneNumber(phoneNumber);

          // Update connection status
          await whatsappConnectionRepository.upsert({
            phoneNumberHash: phoneHash,
            status: 'CONNECTED',
            lastConnectedAt: new Date(),
          });

          logger.info({ phoneHash }, 'WhatsApp connected');

          // Emit status update via WebSocket
          const { qrCodeEmitterService } = await import('./qr-code-emitter.service.js');
          qrCodeEmitterService.emitConnectionStatus('connected', phoneNumber);

          // Notify via callback ONLY ONCE per connection session
          if (this.readyCallback && !this.hasCalledReady) {
            this.hasCalledReady = true;
            logger.debug('Calling ready callback for the first time');
            this.readyCallback();
          } else {
            logger.debug('Skipping ready callback (already called for this session)');
          }
        } catch (error) {
          logger.error({ error }, 'Error handling connection open event');
        }
      }

      // Handle connection close (disconnected)
      if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
        // 440 connectionReplaced: another client opened a session with the same
        // credentials. Reconnecting would kick them out in a loop, so treat it
        // like a logout (wipe session, require a fresh QR).
        const shouldReconnect =
          statusCode !== DisconnectReason.loggedOut &&
          statusCode !== DisconnectReason.connectionReplaced;

        logger.warn(
          { statusCode, shouldReconnect, error: lastDisconnect?.error?.message },
          'WhatsApp disconnected'
        );

        try {
          // Capture session state before resetting flags
          const hadEstablishedSession = this.hasCalledReady;

          // Reset ready flag so callback can be called again on next connection
          this.hasCalledReady = false;

          await this.updateConnectionStatus('DISCONNECTED');

          // Emit status update via WebSocket
          const { qrCodeEmitterService } = await import('./qr-code-emitter.service.js');
          qrCodeEmitterService.emitConnectionStatus('disconnected');

          // Notify via callback
          if (this.disconnectedCallback) {
            this.disconnectedCallback();
          }

          // Status 515 = "restart required" — happens normally after successful QR pairing.
          // Always allow reconnect for 515 regardless of session state.
          const isRestartRequired = statusCode === 515;

          // Decide whether to auto-reconnect:
          //  - loggedOut (401): never auto-reconnect; wipe session so a fresh QR is required.
          //  - 515 restart, or any other close after we had a real session: auto-reconnect
          //    with capped exponential backoff.
          //  - close before any session was established (e.g. QR pairing rejected): no
          //    auto-reconnect — user must click Connect again. (This matches the previous
          //    behavior; we don't want to spam reconnects against a never-paired session.)
          if (!shouldReconnect) {
            logger.info('Logout detected, not attempting automatic reconnection');
            this.cancelReconnect();
            this.isInitializing = false;
            this.sock = null;
            this.reconnectAttempts = 0;

            // Clear stale session files so next init generates a fresh QR code
            try {
              await this.clearSessionFiles();
              logger.info(
                { sessionPath: env.WHATSAPP_SESSION_PATH },
                'Cleared stale session files after logout'
              );
            } catch (err) {
              logger.error(
                { err, sessionPath: env.WHATSAPP_SESSION_PATH },
                'Failed to clear session files after logout - reconnecting will reuse the revoked credentials until they are removed'
              );
            }
          } else if (hadEstablishedSession || isRestartRequired) {
            void this.scheduleReconnect(statusCode, hadEstablishedSession, isRestartRequired);
          } else if (statusCode === 408 && !hadEstablishedSession) {
            // "QR refs attempts ended" — the user didn't scan the QR in time. This is
            // a normal pairing timeout, not a rejection: restart the QR loop
            // automatically instead of dead-ending on DISCONNECTED. Shares the same
            // attempt cap so a persistent failure can't spin forever.
            logger.info(
              'QR scan timed out (408) before pairing. Restarting QR loop automatically.'
            );
            this.isInitializing = false;
            this.sock = null;
            void this.scheduleReconnect(statusCode, hadEstablishedSession, isRestartRequired);
          } else {
            // shouldReconnect=true but no established session and not a restart request —
            // QR pairing was rejected by WhatsApp. Stop here; user must click Connect again manually.
            logger.info(
              'QR pairing attempt rejected by WhatsApp (no prior session). Stopping auto-reconnect — user must click Connect again.'
            );
            this.cancelReconnect();
            this.isInitializing = false;
            this.sock = null;
            this.reconnectAttempts = 0;
          }
        } catch (error) {
          logger.error({ error }, 'Error handling disconnected event');
        }
      }
    });

    // Credentials update event - save credentials when they change
    this.sock.ev.on('creds.update', async () => {
      logger.debug('Credentials updated, saving...');
      if (this.saveCreds) {
        try {
          await this.saveCreds();
          logger.debug('Credentials saved successfully');
        } catch (err: any) {
          // Session directory may have been deleted (e.g. after a conflict/logout).
          // Swallow ENOENT so the unhandled-rejection handler doesn't crash the process.
          if (err?.code === 'ENOENT') {
            logger.warn({ err }, 'Could not save credentials — session directory was removed');
          } else {
            logger.error({ err }, 'Failed to save credentials');
          }
        }
      }
    });

    // Message received event
    this.sock.ev.on('messages.upsert', async (event) => {
      try {
        const conn = await whatsappConnectionRepository.getFirst();
        const processFromSelf = conn?.processFromSelf ?? false;
        const processGroups = conn?.processGroups ?? false;

        for (const message of event.messages) {
          const remoteJid = message.key.remoteJid;
          const fromMe = message.key.fromMe;
          const isGroup = remoteJid?.endsWith('@g.us') ?? false;
          const isBroadcast = remoteJid === 'status@broadcast';

          if (!remoteJid) continue;
          if (isBroadcast) continue;
          if (fromMe && !processFromSelf) continue;
          if (isGroup && !processGroups) continue;

          // Per-chat scope: drop before the callback so no contact/session is
          // created for chats the admin did not allow.
          if (
            conn &&
            !isChatInScope(remoteJid, message.key.remoteJidAlt, isGroup, {
              processPrivateChats: conn.processPrivateChats,
              allowedGroupJids: conn.allowedGroupJids,
              allowedPrivateJids: conn.allowedPrivateJids,
            })
          ) {
            logger.debug({ from: remoteJid, isGroup }, 'Message outside configured chat scope');
            continue;
          }

          logger.debug({ from: remoteJid }, 'Message received');

          if (this.messageCallback) {
            this.messageCallback(message as BaileysMessage);
          }
        }
      } catch (error) {
        logger.error({ error }, 'Error handling messages.upsert event');
      }
    });

    // LID → Phone Number mapping update event.
    // Baileys learns LID→PN mappings lazily; when new mappings arrive, backfill
    // any contacts we stored from an @lid JID without a resolved phone number.
    this.sock.ev.on('lid-mapping.update', async () => {
      try {
        const lidOnly = await contactRepository.findLidOnly();
        for (const c of lidOnly) {
          if (!c.replyJid) continue;
          const repo = this.sock?.signalRepository as unknown as
            | {
                lidMapping?: { getPNForLID: (lid: string) => Promise<string | null> };
              }
            | undefined;
          const pn = await repo?.lidMapping?.getPNForLID(c.replyJid);
          if (pn) {
            const fullPn = `+${pn}`;
            const pnHash = hashingService.hashPhoneNumber(fullPn);
            const { conversationService } = await import('../conversation/conversation.service.js');
            await conversationService.mergeLidContact(c.phoneNumberHash, fullPn, pnHash);
            logger.info(
              { lid: c.replyJid, phoneNumberHash: pnHash },
              'Merged LID contact into phone-number identity'
            );
          }
        }
      } catch (err) {
        logger.warn({ err }, 'LID backfill failed');
      }
    });
  }

  /**
   * Update connection status in database
   */
  private async updateConnectionStatus(status: WhatsAppConnectionStatus): Promise<void> {
    logger.info({ status }, 'Updating connection status in database');
    const connections = await whatsappConnectionRepository.findAll();

    if (connections.length > 0) {
      logger.info(
        { id: connections[0].id, oldStatus: connections[0].status, newStatus: status },
        'Updating existing connection record'
      );
      const updated = await whatsappConnectionRepository.update(connections[0].id, { status });

      if (updated) {
        logger.info(
          { id: updated.id, status: updated.status, updatedAt: updated.updatedAt },
          'Connection status updated successfully in database'
        );
      } else {
        logger.error(
          { id: connections[0].id },
          'Failed to update connection status - no record returned'
        );
      }
    } else {
      logger.warn('No connection records found to update');
    }
  }

  /**
   * Resolve a recipient JID for sending messages.
   * If the recipient is a phone number (no @), formats as @s.whatsapp.net.
   * Otherwise passes through as-is (handles @lid, @s.whatsapp.net, @g.us, etc.)
   */
  private resolveRecipient(recipient: string): string {
    if (recipient.includes('@')) {
      return recipient;
    }

    // Recipient is a phone number - format as @s.whatsapp.net
    const cleanRecipient = recipient.replace(/^\+/, '').replace(/\D/g, '');
    return `${cleanRecipient}@s.whatsapp.net`;
  }

  /**
   * Send message to a recipient
   * @param recipient - Can be a full JID (user@lid, user@s.whatsapp.net), phone number (+1234567890), or user ID
   * @returns The Baileys message key id of the sent message (used for quote-reply
   *          matching), or undefined if the socket returned no key.
   */
  async sendMessage(recipient: string, message: string): Promise<string | undefined> {
    if (!this.sock || !this.isReady()) {
      throw new Error('WhatsApp client is not ready');
    }

    try {
      const jid = this.resolveRecipient(recipient);

      logger.debug(
        {
          originalRecipient: recipient,
          jid,
          messageLength: message.length,
        },
        'Sending message via Baileys'
      );

      const result = await this.sock.sendMessage(jid, { text: message });

      // Track message ID so MessageHandlerService can skip re-processing this
      // message when the upsert event fires for it (fromMe=true).
      if (result?.key?.id) {
        this.sentMessageIds.set(result.key.id as string, Date.now());
      }

      logger.info(
        { recipient: recipient.slice(-4), messageId: result?.key?.id },
        'Message sent successfully'
      );

      // If markOnlineOnConnect is disabled, restore unavailable presence after sending.
      // Baileys internally sends 'available' before each outgoing message, which would
      // show the account as online even when the user has opted out.
      if (!this.markOnlineOnConnect) {
        try {
          await this.sock.sendPresenceUpdate('unavailable');
        } catch (presenceError) {
          logger.debug({ presenceError }, 'Failed to restore unavailable presence after send');
        }
      }

      return result?.key?.id ?? undefined;
    } catch (error) {
      logger.error({ error, recipient: recipient.slice(-4) }, 'Failed to send message');
      throw error;
    }
  }

  /**
   * Send image to a recipient
   * @param recipient - Can be a full JID, phone number, or user ID
   * @param imageBuffer - Image data as Buffer
   * @param caption - Optional caption text
   */
  async sendImage(
    recipient: string,
    imageBuffer: Buffer,
    caption?: string,
    viewOnce = false
  ): Promise<void> {
    if (!this.sock || !this.isReady()) {
      throw new Error('WhatsApp client is not ready');
    }

    try {
      const jid = this.resolveRecipient(recipient);

      logger.debug(
        { originalRecipient: recipient, jid, captionLength: caption?.length, viewOnce },
        'Sending image via Baileys'
      );

      const result = await this.sock.sendMessage(jid, {
        image: imageBuffer,
        caption,
        viewOnce,
      });

      // Track message ID so MessageHandlerService can skip re-processing
      if (result?.key?.id) {
        this.sentMessageIds.set(result.key.id as string, Date.now());
      }

      logger.info(
        { recipient: recipient.slice(-4), messageId: result?.key?.id },
        'Image sent successfully'
      );

      if (!this.markOnlineOnConnect) {
        try {
          await this.sock.sendPresenceUpdate('unavailable');
        } catch (presenceError) {
          logger.debug(
            { presenceError },
            'Failed to restore unavailable presence after image send'
          );
        }
      }
    } catch (error) {
      logger.error({ error, recipient: recipient.slice(-4) }, 'Failed to send image');
      throw error;
    }
  }

  /**
   * Update the cached markOnlineOnConnect setting without restarting the client.
   * Called by the controller when the user changes the setting in the UI.
   * Also immediately pushes the corresponding presence to WhatsApp so the change
   * takes effect without requiring a reconnect.
   */
  setMarkOnlineOnConnect(value: boolean): void {
    this.markOnlineOnConnect = value;
    logger.info({ value }, 'Updated markOnlineOnConnect setting');

    // Immediately push presence to WhatsApp if the socket is live
    if (this.sock && this.isReady()) {
      const presence = value ? 'available' : 'unavailable';
      this.sock
        .sendPresenceUpdate(presence)
        .then(() => {
          logger.info({ presence }, 'Pushed presence update after markOnlineOnConnect change');
        })
        .catch((err) => {
          logger.warn({ err }, 'Failed to push presence update after markOnlineOnConnect change');
        });
    }
  }

  /**
   * Check if client is ready (authenticated and connected)
   */
  isReady(): boolean {
    return this.sock?.user !== undefined;
  }

  /**
   * Check if client is currently initializing
   */
  isClientInitializing(): boolean {
    return this.isInitializing;
  }

  /**
   * Get masked phone number of connected account
   */
  getPhoneNumber(): string | null {
    if (!this.sock?.user?.id) {
      return null;
    }
    // Extract phone number from JID
    const decoded = jidDecode(this.sock.user.id);
    return decoded?.user || null;
  }

  /** JIDs that identify the linked account, for group @mention/reply targeting. */
  getBotJids(): string[] {
    const jids = [this.sock?.user?.id].filter((jid): jid is string => !!jid);
    const phoneNumber = this.getPhoneNumber();
    if (phoneNumber) jids.push(`${phoneNumber}@s.whatsapp.net`);
    return jids;
  }

  /**
   * List groups the linked account participates in, for the UI chat picker.
   * Throws when the client is not connected.
   */
  async getParticipatingGroups(): Promise<ParticipatingGroup[]> {
    if (!this.sock || !this.isReady()) {
      throw new Error('WhatsApp is not connected');
    }
    const groups = await this.sock.groupFetchAllParticipating();
    return Object.values(groups).map((group) => ({
      jid: group.id,
      name: group.subject || group.id,
      size: group.size ?? group.participants?.length ?? null,
    }));
  }

  /**
   * Get connection status
   */
  async getStatus(): Promise<WhatsAppConnectionStatus> {
    const connection = await whatsappConnectionRepository.getActive();
    return connection?.status || 'DISCONNECTED';
  }

  /**
   * Cancel any pending auto-reconnect timer. Safe to call from any state — if no
   * timer is armed, this is a no-op. Used by disconnect()/logout() (so the user can
   * stop retries) and by the 'connection.open' handler (so a successful retry clears
   * the in-flight timer).
   */
  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /**
   * Delete everything inside the session directory, but not the directory itself.
   *
   * The session directory is usually a bind mount (e.g. /app/.baileys_auth on a
   * homelab) whose parent the app can't write to. Removing the directory itself
   * then fails with EACCES (or EBUSY for a mount point), and
   * fs.rm(dir, { recursive: true }) gives up before touching any of the files
   * inside, leaving revoked credentials behind — so every reconnect and "Reset
   * session" hits 401 again while the UI claims success. Emptying the directory
   * works in both layouts.
   *
   * Throws if any entry cannot be removed. A missing directory counts as cleared.
   */
  private async clearSessionFiles(): Promise<void> {
    const fs = await import('fs/promises');
    const path = await import('path');
    const sessionPath = env.WHATSAPP_SESSION_PATH;

    let entries: string[];
    try {
      entries = await fs.readdir(sessionPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }

    await Promise.all(
      entries.map((entry) => fs.rm(path.join(sessionPath, entry), { recursive: true, force: true }))
    );
  }

  /**
   * Schedule the next auto-reconnect attempt.
   *
   * Called from the 'connection.update' close handler when we want to recover from
   * a transient drop (network blip, WA rate limit, 515 restart). Backs off
   * exponentially up to MAX_RECONNECT_ATTEMPTS attempts. After the cap, we leave
   * the status as DISCONNECTED so the user knows to click Connect manually.
   *
   * Logs a structured 'whatsapp.reconnect' event for every attempt (success and
   * failure) so it's easy to alert on in production.
   */
  private async scheduleReconnect(
    statusCode: number | undefined,
    hadEstablishedSession: boolean,
    isRestartRequired: boolean
  ): Promise<void> {
    // loggedOut is the user being kicked out of the device by WhatsApp, and
    // connectionReplaced (440) means another client took over the session. Neither
    // has a recovery path that doesn't require a fresh QR scan, so never
    // auto-reconnect. (The close handler should also guard this, but we
    // double-check here as a defense-in-depth — future callers of this method
    // shouldn't need to know.)
    if (
      statusCode === DisconnectReason.loggedOut ||
      statusCode === DisconnectReason.connectionReplaced
    ) {
      return;
    }

    if (this.reconnectAttempts >= WhatsAppClientService.MAX_RECONNECT_ATTEMPTS) {
      logger.warn(
        {
          attempts: this.reconnectAttempts,
          maxAttempts: WhatsAppClientService.MAX_RECONNECT_ATTEMPTS,
          statusCode,
        },
        'Auto-reconnect exhausted; leaving status as DISCONNECTED. User must click Connect.'
      );
      this.reconnectAttempts = 0;
      this.cancelReconnect();
      return;
    }

    this.reconnectAttempts += 1;
    const attemptIndex = this.reconnectAttempts - 1; // 0-based for delay lookup
    const delayMs =
      WhatsAppClientService.RECONNECT_DELAYS_MS[
        Math.min(attemptIndex, WhatsAppClientService.RECONNECT_DELAYS_MS.length - 1)
      ];
    const isLastAttempt = this.reconnectAttempts === WhatsAppClientService.MAX_RECONNECT_ATTEMPTS;

    logger.info(
      {
        attempt: this.reconnectAttempts,
        maxAttempts: WhatsAppClientService.MAX_RECONNECT_ATTEMPTS,
        delayMs,
        statusCode,
        hadEstablishedSession,
        isRestartRequired,
      },
      'Scheduling WhatsApp auto-reconnect'
    );
    // Surface 'reconnecting' to the UI before the delay so the badge updates
    // immediately rather than after the wait. Awaited so callers (and tests) can
    // observe the side effects synchronously. Errors are logged and swallowed —
    // they shouldn't block the timer arm.
    await this.updateConnectionStatus('RECONNECTING').catch((err) => {
      logger.warn({ err }, 'Failed to write RECONNECTING status to DB');
    });
    try {
      const { qrCodeEmitterService } = await import('./qr-code-emitter.service.js');
      qrCodeEmitterService.emitConnectionStatus('reconnecting');
    } catch (err) {
      logger.warn({ err }, 'Failed to emit reconnecting status');
    }

    this.cancelReconnect(); // Make sure no stale timer is still armed
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        logger.info({ attempt: this.reconnectAttempts }, 'Attempting WhatsApp auto-reconnect');
        // Tear down any partial state from the failed connection before re-init.
        this.isInitializing = false;
        this.sock = null;
        await this.initialize();
        // Success is detected in the 'connection.update' handler when status flips
        // to 'open' — that handler resets the attempt counter and cancels any
        // remaining timers.
      } catch (err) {
        logger.error(
          { err, attempt: this.reconnectAttempts, isLastAttempt },
          'WhatsApp auto-reconnect attempt failed'
        );
        // Status stays RECONNECTING. If the next attempt also fails, the close
        // handler will reschedule (or hit the cap and fall back to DISCONNECTED).
      }
    }, delayMs);
  }

  /**
   * Disconnect from WhatsApp
   */
  async disconnect(): Promise<void> {
    try {
      logger.info('disconnect() called', {
        hasClient: !!this.sock,
        isInitializing: this.isInitializing,
        stackTrace: new Error().stack,
      });

      // User-initiated disconnect: cancel any pending auto-reconnect so we don't
      // fight them and re-establish the connection a few seconds later.
      this.cancelReconnect();
      this.reconnectAttempts = 0;

      // Clear initialization timeout
      if (this.initializationTimeout) {
        clearTimeout(this.initializationTimeout);
        this.initializationTimeout = null;
      }

      if (this.sock) {
        logger.info('Disconnecting WhatsApp client...');
        // End the socket connection
        this.sock.end(undefined);
        this.sock = null;
        this.isInitializing = false;
        logger.info('WhatsApp client disconnected');
      } else {
        logger.warn('No WhatsApp client to disconnect (updating status anyway)');
      }

      // DO NOT delete session files here - we want sessions to persist for automatic reconnection
      // Sessions should only be deleted on explicit logout via the logout() method
      logger.info('Session files preserved for automatic reconnection');

      // Always update database status to DISCONNECTED
      await this.updateConnectionStatus('DISCONNECTED');

      // Notify disconnected callback to emit WebSocket event
      if (this.disconnectedCallback) {
        this.disconnectedCallback();
      }

      logger.info('WhatsApp disconnected - status updated to DISCONNECTED');
    } catch (error) {
      logger.error({ error }, 'Error disconnecting WhatsApp client');
      throw error;
    }
  }

  /**
   * Clear failed session and restart with fresh QR code
   * Called when session restoration fails or times out
   */
  private async clearSessionAndRestart(): Promise<void> {
    try {
      logger.info('Clearing failed session and restarting with fresh QR code...');

      // Clear timeout if it exists
      if (this.initializationTimeout) {
        clearTimeout(this.initializationTimeout);
        this.initializationTimeout = null;
      }

      // End existing socket if any
      if (this.sock) {
        try {
          this.sock.end(undefined);
        } catch (err) {
          logger.warn({ err }, 'Error ending socket during session clear');
        }
        this.sock = null;
      }

      this.isInitializing = false;

      // Wait for socket to fully close
      await new Promise((resolve) => setTimeout(resolve, 2000));

      // Delete session files. If that fails, reinitializing would just restore the
      // same failed session, so stop here instead of looping.
      const sessionPath = env.WHATSAPP_SESSION_PATH;
      try {
        await this.clearSessionFiles();
        logger.info({ sessionPath }, 'Cleared failed session files');
      } catch (err) {
        logger.error(
          { err, sessionPath },
          'Failed to clear session files - not reinitializing, as it would reuse the failed session'
        );
        await this.updateConnectionStatus('DISCONNECTED');
        const { qrCodeEmitterService } = await import('./qr-code-emitter.service.js');
        qrCodeEmitterService.emitConnectionStatus('disconnected');
        return;
      }

      // Wait a bit more before reinitializing
      await new Promise((resolve) => setTimeout(resolve, 1000));

      // Emit disconnected status
      const { qrCodeEmitterService } = await import('./qr-code-emitter.service.js');
      qrCodeEmitterService.emitConnectionStatus('disconnected');

      // Reinitialize to get fresh QR code
      logger.info('Reinitializing WhatsApp client for fresh QR code...');
      await this.initialize();
    } catch (error) {
      logger.error({ error }, 'Error clearing session and restarting');
      this.isInitializing = false;

      // Emit error status to frontend
      const { qrCodeEmitterService } = await import('./qr-code-emitter.service.js');
      qrCodeEmitterService.emitConnectionStatus('disconnected');
    }
  }

  /**
   * Logout and delete session files (explicit user logout)
   */
  async logout(): Promise<void> {
    try {
      logger.info('logout() called - will disconnect and clear session');

      // First disconnect the client
      await this.disconnect();

      // Wait for socket to fully release file locks (2 seconds)
      logger.info('Waiting for socket to release file locks...');
      await new Promise((resolve) => setTimeout(resolve, 2000));

      // Then delete session files, retrying with exponential backoff if busy
      let attempts = 0;
      const maxAttempts = 5;

      while (attempts < maxAttempts) {
        try {
          await this.clearSessionFiles();
          logger.info('WhatsApp session files deleted after logout');
          break;
        } catch (err: any) {
          attempts++;

          // If resource is busy and we have attempts left, wait and retry
          if (err.code === 'EBUSY' && attempts < maxAttempts) {
            const waitTime = Math.pow(2, attempts) * 500; // 500ms, 1s, 2s, 4s
            logger.info(
              { attempt: attempts, maxAttempts, waitTime },
              'Session directory busy, retrying after delay...'
            );
            await new Promise((resolve) => setTimeout(resolve, waitTime));
          } else if (attempts >= maxAttempts) {
            logger.error(
              { err, attempts },
              'Failed to delete session files after multiple attempts - will try on next restart'
            );
            // Don't throw, just log - the session will be cleaned up on next restart
            break;
          } else {
            logger.warn({ err }, 'Failed to delete session files (may not exist)');
            break;
          }
        }
      }
    } catch (error) {
      logger.error({ error }, 'Error during logout');
      throw error;
    }
  }

  /**
   * Register callback for QR code events
   */
  onQRCode(callback: (qr: string) => void): void {
    this.qrCodeCallback = callback;
  }

  /**
   * Register callback for message events
   */
  onMessage(callback: (message: BaileysMessage) => void): void {
    this.messageCallback = callback;
  }

  /**
   * Register callback for ready event
   */
  onReady(callback: () => void): void {
    this.readyCallback = callback;
  }

  /**
   * Register callback for disconnected event
   */
  onDisconnected(callback: () => void): void {
    this.disconnectedCallback = callback;
  }

  /**
   * Get socket instance (for advanced usage)
   */
  getClient(): WASocket | null {
    return this.sock;
  }

  /**
   * Check if WhatsApp is currently connected
   */
  isConnected(): boolean {
    if (!this.sock) {
      return false;
    }

    try {
      // Check if we have a user (authenticated)
      return !!this.sock.user?.id;
    } catch (error) {
      logger.debug({ error }, 'Error checking WhatsApp connection state');
      return false;
    }
  }

  /**
   * Clear WhatsApp session data and prepare for fresh QR code scan
   * This is useful when the session becomes corrupted or after library updates
   */
  async clearSession(): Promise<void> {
    try {
      logger.info('Clearing WhatsApp session data...');

      // Clear timeout if it exists
      if (this.initializationTimeout) {
        clearTimeout(this.initializationTimeout);
        this.initializationTimeout = null;
      }

      // End existing socket if any
      if (this.sock) {
        try {
          logger.info('Ending existing WhatsApp socket...');
          this.sock.end(undefined);
        } catch (err) {
          logger.warn({ err }, 'Error ending socket during session clear');
        }
        this.sock = null;
      }

      this.isInitializing = false;
      this.hasCalledReady = false;

      // Wait for socket to fully close
      await new Promise((resolve) => setTimeout(resolve, 2000));

      // Delete session files. A failure is rethrown (via the outer catch) so the
      // caller sees it instead of a false "cleared successfully".
      const sessionPath = env.WHATSAPP_SESSION_PATH;
      await this.clearSessionFiles();
      logger.info({ sessionPath }, 'Cleared WhatsApp session files');

      // Update database status
      await this.updateConnectionStatus('DISCONNECTED');

      // Emit disconnected status
      const { qrCodeEmitterService } = await import('./qr-code-emitter.service.js');
      qrCodeEmitterService.emitConnectionStatus('disconnected');

      logger.info('WhatsApp session cleared successfully');
    } catch (error) {
      logger.error({ error }, 'Error clearing WhatsApp session');
      throw error;
    }
  }
}

export const whatsappClientService = new WhatsAppClientService();
