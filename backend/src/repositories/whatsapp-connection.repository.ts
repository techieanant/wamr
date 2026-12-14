import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { whatsappConnections } from '../db/schema.js';
import type {
  WhatsAppConnection,
  CreateWhatsAppConnection,
  UpdateWhatsAppConnection,
} from '../models/whatsapp-connection.model.js';

export class WhatsAppConnectionRepository {
  /**
   * Get active WhatsApp connection
   */
  async getActive(): Promise<WhatsAppConnection | undefined> {
    const result = await db
      .select()
      .from(whatsappConnections)
      .where(eq(whatsappConnections.status, 'CONNECTED'))
      .limit(1);

    if (!result[0]) return undefined;

    return this.mapToModel(result[0]);
  }

  /**
   * Get connection by phone number hash
   */
  async findByPhoneHash(phoneHash: string): Promise<WhatsAppConnection | undefined> {
    const result = await db
      .select()
      .from(whatsappConnections)
      .where(eq(whatsappConnections.phoneNumberHash, phoneHash))
      .limit(1);

    if (!result[0]) return undefined;

    return this.mapToModel(result[0]);
  }

  /**
   * Upsert WhatsApp connection (insert or update)
   */
  async upsert(data: CreateWhatsAppConnection): Promise<WhatsAppConnection> {
    // Always use the first connection record (single connection system)
    const connections = await this.findAll();

    if (connections.length > 0) {
      // Update the first (and should be only) connection
      const result = await db
        .update(whatsappConnections)
        .set({
          phoneNumberHash: data.phoneNumberHash || connections[0].phoneNumberHash,
          status: data.status,
          lastConnectedAt:
            data.lastConnectedAt?.toISOString() ||
            connections[0].lastConnectedAt?.toISOString() ||
            null,
          qrCodeGeneratedAt: data.qrCodeGeneratedAt?.toISOString() || null,
          autoApprovalMode: data.autoApprovalMode || connections[0].autoApprovalMode,
          exceptionsEnabled: data.exceptionsEnabled ?? connections[0].exceptionsEnabled,
          exceptionContacts:
            data.exceptionContacts !== undefined
              ? data.exceptionContacts
              : connections[0].exceptionContacts,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(whatsappConnections.id, connections[0].id))
        .returning();

      return this.mapToModel(result[0]);
    }

    // Insert new (first connection)
    const result = await db
      .insert(whatsappConnections)
      .values({
        phoneNumberHash: data.phoneNumberHash || 'pending',
        status: data.status,
        lastConnectedAt: data.lastConnectedAt?.toISOString() || null,
        qrCodeGeneratedAt: data.qrCodeGeneratedAt?.toISOString() || null,
      })
      .returning();

    return this.mapToModel(result[0]);
  }

  /**
   * Update connection
   */
  async update(
    id: number,
    data: UpdateWhatsAppConnection
  ): Promise<WhatsAppConnection | undefined> {
    const updateData: Record<string, string | number | null | string[]> = {
      updatedAt: new Date().toISOString(),
    };

    if (data.status !== undefined) {
      updateData.status = data.status;
    }
    if (data.lastConnectedAt !== undefined) {
      updateData.lastConnectedAt = data.lastConnectedAt?.toISOString() || null;
    }
    if (data.qrCodeGeneratedAt !== undefined) {
      updateData.qrCodeGeneratedAt = data.qrCodeGeneratedAt?.toISOString() || null;
    }
    if (data.autoApprovalMode !== undefined) {
      updateData.autoApprovalMode = data.autoApprovalMode;
    }
    if (data.processPrivateChats !== undefined) {
      updateData.processPrivateChats = data.processPrivateChats ? 1 : 0;
    }
    if (data.allowedGroupJids !== undefined) {
      updateData.allowedGroupJids = data.allowedGroupJids;
    }
    if (data.allowedPrivateJids !== undefined) {
      updateData.allowedPrivateJids = data.allowedPrivateJids;
    }
    if (data.markOnlineOnConnect !== undefined) {
      updateData.markOnlineOnConnect = data.markOnlineOnConnect ? 1 : 0;
    }
    if (data.exceptionsEnabled !== undefined) {
      updateData.exceptionsEnabled = data.exceptionsEnabled ? 1 : 0;
    }
    if (data.exceptionContacts !== undefined) {
      updateData.exceptionContacts = data.exceptionContacts;
    }

    const result = await db
      .update(whatsappConnections)
      .set(updateData)
      .where(eq(whatsappConnections.id, id))
      .returning();

    if (!result[0]) return undefined;

    return this.mapToModel(result[0]);
  }

  /**
   * Get the first (and only) connection record, without filtering by status.
   * Use this instead of findAll()[0] on hot paths to avoid a full table scan.
   */
  async getFirst(): Promise<WhatsAppConnection | undefined> {
    const result = await db.select().from(whatsappConnections).limit(1);

    if (!result[0]) return undefined;

    return this.mapToModel(result[0]);
  }

  /**
   * Update message filter and message source options
   */
  async updateMessageFilter(
    filterType: 'prefix' | 'keyword' | null,
    filterValue: string | null,
    options?: {
      processFromSelf?: boolean;
      processGroups?: boolean;
      processPrivateChats?: boolean;
      allowedGroupJids?: string[];
      allowedPrivateJids?: string[];
      markOnlineOnConnect?: boolean;
    }
  ): Promise<WhatsAppConnection | undefined> {
    const connections = await this.findAll();

    if (connections.length === 0) {
      return undefined;
    }

    const updateData: {
      filterType: 'prefix' | 'keyword' | null;
      filterValue: string | null;
      updatedAt: string;
      processFromSelf?: boolean;
      processGroups?: boolean;
      processPrivateChats?: boolean;
      allowedGroupJids?: string[];
      allowedPrivateJids?: string[];
      markOnlineOnConnect?: boolean;
    } = {
      filterType,
      filterValue,
      updatedAt: new Date().toISOString(),
    };
    if (options?.processFromSelf !== undefined) {
      updateData.processFromSelf = options.processFromSelf;
    }
    if (options?.processGroups !== undefined) {
      updateData.processGroups = options.processGroups;
    }
    if (options?.processPrivateChats !== undefined) {
      updateData.processPrivateChats = options.processPrivateChats;
    }
    if (options?.allowedGroupJids !== undefined) {
      updateData.allowedGroupJids = options.allowedGroupJids;
    }
    if (options?.allowedPrivateJids !== undefined) {
      updateData.allowedPrivateJids = options.allowedPrivateJids;
    }
    if (options?.markOnlineOnConnect !== undefined) {
      updateData.markOnlineOnConnect = options.markOnlineOnConnect;
    }

    const result = await db
      .update(whatsappConnections)
      .set(updateData)
      .where(eq(whatsappConnections.id, connections[0].id))
      .returning();

    if (!result[0]) return undefined;

    return this.mapToModel(result[0]);
  }

  /**
   * Get all connections
   */
  async findAll(): Promise<WhatsAppConnection[]> {
    const result = await db.select().from(whatsappConnections);

    return result.map((row) => this.mapToModel(row));
  }

  /**
   * Map database row to model
   */
  private mapToModel(row: typeof whatsappConnections.$inferSelect): WhatsAppConnection {
    return {
      id: row.id,
      phoneNumberHash: row.phoneNumberHash,
      status: row.status,
      lastConnectedAt: row.lastConnectedAt ? new Date(row.lastConnectedAt) : null,
      qrCodeGeneratedAt: row.qrCodeGeneratedAt ? new Date(row.qrCodeGeneratedAt) : null,
      filterType: row.filterType as 'prefix' | 'keyword' | null,
      filterValue: row.filterValue,
      processFromSelf: Boolean(row.processFromSelf),
      processGroups: Boolean(row.processGroups),
      processPrivateChats:
        row.processPrivateChats === null ? true : Boolean(row.processPrivateChats),
      allowedGroupJids: Array.isArray(row.allowedGroupJids) ? row.allowedGroupJids : [],
      allowedPrivateJids: Array.isArray(row.allowedPrivateJids) ? row.allowedPrivateJids : [],
      markOnlineOnConnect: Boolean(row.markOnlineOnConnect),
      autoApprovalMode:
        (row.autoApprovalMode as 'auto_approve' | 'auto_deny' | 'manual') || 'auto_approve',
      exceptionsEnabled: Boolean(row.exceptionsEnabled),
      exceptionContacts: Array.isArray(row.exceptionContacts) ? row.exceptionContacts : [],
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}

export const whatsappConnectionRepository = new WhatsAppConnectionRepository();
