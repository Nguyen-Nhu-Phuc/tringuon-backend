import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export type DriveConfig = {
  folderId?: string;
  accessToken?: string;
  refreshTokenEncrypted?: string;
  driveEmail?: string;
};

export function driveOAuthConfig(config: ConfigService) {
  const clientId = config.get<string>('GOOGLE_DRIVE_CLIENT_ID');
  const clientSecret = config.get<string>('GOOGLE_DRIVE_CLIENT_SECRET');
  const key = Buffer.from(
    config.get<string>('GOOGLE_DRIVE_TOKEN_KEY') || '',
    'base64',
  );
  if (!clientId || !clientSecret || key.length !== 32) {
    throw new Error('Google Drive OAuth is not configured');
  }
  return { clientId, clientSecret, key };
}

export function encryptDriveToken(key: Buffer, context: string, token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([
    cipher.update(token, 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    'base64',
  );
}

function decryptDriveToken(key: Buffer, context: string, value: string) {
  const packed = Buffer.from(value, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(packed.subarray(12, 28));
  return Buffer.concat([
    decipher.update(packed.subarray(28)),
    decipher.final(),
  ]).toString('utf8');
}

export class DriveReconnectRequired extends Error {
  constructor() {
    super('Google Drive authorization expired. Reconnect Google Drive.');
  }
}

export async function refreshDriveAccess(
  config: ConfigService,
  connectorId: string,
  encryptedToken: string,
) {
  const { clientId, clientSecret, key } = driveOAuthConfig(config);
  const refreshToken = decryptDriveToken(key, connectorId, encryptedToken);
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const result = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    error?: string;
  };
  if (result.error === 'invalid_grant') throw new DriveReconnectRequired();
  if (!response.ok || !result.access_token)
    throw new Error('Google Drive token refresh failed');
  return {
    accessToken: result.access_token,
    encryptedRefreshToken: result.refresh_token
      ? encryptDriveToken(key, connectorId, result.refresh_token)
      : undefined,
  };
}
