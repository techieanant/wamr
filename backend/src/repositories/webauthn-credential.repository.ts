import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { webauthnCredentials } from '../db/schema.js';
import type { CredentialDeviceType } from '@simplewebauthn/server';

export interface WebAuthnCredentialRecord {
  id: number;
  adminUserId: number;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[] | null;
  deviceType: CredentialDeviceType;
  backedUp: boolean;
  name: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
}

interface WebAuthnCredentialRow {
  id: number;
  adminUserId: number;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string | null;
  deviceType: CredentialDeviceType;
  backedUp: number;
  name: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

function toRecord(row: WebAuthnCredentialRow): WebAuthnCredentialRecord {
  return {
    id: row.id,
    adminUserId: row.adminUserId,
    credentialId: row.credentialId,
    publicKey: row.publicKey,
    counter: row.counter,
    transports: row.transports ? (JSON.parse(row.transports) as string[]) : null,
    deviceType: row.deviceType,
    backedUp: row.backedUp === 1,
    name: row.name,
    createdAt: new Date(row.createdAt),
    lastUsedAt: row.lastUsedAt ? new Date(row.lastUsedAt) : null,
  };
}

export class WebAuthnCredentialRepository {
  async findByCredentialId(credentialId: string): Promise<WebAuthnCredentialRecord | undefined> {
    const rows = await db
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.credentialId, credentialId))
      .limit(1);
    return rows[0] ? toRecord(rows[0] as WebAuthnCredentialRow) : undefined;
  }

  async listByAdmin(adminUserId: number): Promise<WebAuthnCredentialRecord[]> {
    const rows = await db
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.adminUserId, adminUserId));
    return rows.map((row) => toRecord(row as WebAuthnCredentialRow));
  }

  async create(data: {
    adminUserId: number;
    credentialId: string;
    publicKey: string;
    counter: number;
    transports: string[] | null;
    deviceType: CredentialDeviceType;
    backedUp: boolean;
    name: string;
  }): Promise<WebAuthnCredentialRecord> {
    const rows = await db
      .insert(webauthnCredentials)
      .values({
        adminUserId: data.adminUserId,
        credentialId: data.credentialId,
        publicKey: data.publicKey,
        counter: data.counter,
        transports: data.transports ? JSON.stringify(data.transports) : null,
        deviceType: data.deviceType,
        backedUp: data.backedUp ? 1 : 0,
        name: data.name,
      })
      .returning();
    return toRecord(rows[0] as WebAuthnCredentialRow);
  }

  async updateCounter(id: number, counter: number, backedUp: boolean): Promise<void> {
    await db
      .update(webauthnCredentials)
      .set({ counter, backedUp: backedUp ? 1 : 0, lastUsedAt: new Date().toISOString() })
      .where(eq(webauthnCredentials.id, id));
  }

  async updateName(id: number, name: string): Promise<void> {
    await db.update(webauthnCredentials).set({ name }).where(eq(webauthnCredentials.id, id));
  }

  async delete(id: number, adminUserId: number): Promise<boolean> {
    const rows = await db
      .delete(webauthnCredentials)
      .where(and(eq(webauthnCredentials.id, id), eq(webauthnCredentials.adminUserId, adminUserId)))
      .returning({ id: webauthnCredentials.id });
    return rows.length > 0;
  }
}

export const webauthnCredentialRepository = new WebAuthnCredentialRepository();
