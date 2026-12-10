import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';

const TTL = 10 * 60_000;

export function safeAppPath(path?: string): string {
  if (!path || /[\\\u0000-\u001f\u007f]/.test(path)) return '/app';
  if (!/^\/app(?:\/|\?|$)/.test(path)) return '/app';
  const url = new URL(path, 'https://local.invalid');
  return /^\/app(?:\/|$)/.test(url.pathname) ? path : '/app';
}

@Injectable()
export class OAuthFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  webUrl(path: string) {
    return new URL(
      path,
      this.config.get('WEB_ORIGIN', 'http://127.0.0.1:3000'),
    );
  }

  callbackUrl(path: string) {
    return this.webUrl(
      `/${this.config.get('API_PREFIX', 'api/v1')}/${path}`,
    ).toString();
  }

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: this.webUrl('/').protocol === 'https:',
      sameSite: 'lax' as const,
      path: '/',
    };
  }

  private cookieName(state: string) {
    const prefix = this.cookieOptions().secure ? '__Host-' : '';
    return `${prefix}akb-oauth-${state}`;
  }

  private hash(value: string) {
    return createHash('sha256').update(value).digest('base64url');
  }

  async begin(
    purpose: string,
    payload: Prisma.InputJsonObject,
    res: Response,
    url: URL,
  ) {
    const state = randomBytes(32).toString('base64url');
    const binding = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    await this.prisma.oAuthAttempt.deleteMany({
      where: { expiresAt: { lte: new Date() } },
    });
    await this.prisma.oAuthAttempt.create({
      data: {
        id: state,
        bindingHash: this.hash(binding),
        verifier,
        purpose,
        payload,
        expiresAt: new Date(Date.now() + TTL),
      },
    });
    res.cookie(this.cookieName(state), binding, {
      ...this.cookieOptions(),
      maxAge: TTL,
    });
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', this.hash(verifier));
    url.searchParams.set('code_challenge_method', 'S256');
    return { authorizationUrl: url.toString() };
  }

  async consume<T>(
    state: string,
    purposes: string[],
    req: Request,
    res: Response,
  ) {
    if (typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) {
      throw new BadRequestException('Invalid OAuth state');
    }
    const cookie = this.cookieName(state);
    const binding = req.cookies?.[cookie];
    res.clearCookie(cookie, this.cookieOptions());
    if (typeof binding !== 'string')
      throw new BadRequestException('Missing OAuth session');
    const [attempt] = await this.prisma.$queryRaw<
      Array<{
        verifier: string;
        purpose: string;
        payload: Prisma.JsonValue;
      }>
    >`
      DELETE FROM oauth_attempts
      WHERE id = ${state} AND binding_hash = ${this.hash(binding)}
        AND purpose IN (${Prisma.join(purposes)}) AND expires_at > now()
      RETURNING verifier, purpose, payload
    `;
    if (!attempt)
      throw new BadRequestException('Expired or invalid OAuth session');
    return { ...attempt, payload: attempt.payload as T };
  }

  async exchange(url: string, params: Record<string, string>) {
    const response = await fetch(url, {
      method: 'POST',
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(15_000),
    });
    const tokens = (await response.json().catch(() => ({}))) as {
      error?: string;
      access_token?: string;
      refresh_token?: string;
    };
    if (!response.ok || !tokens.access_token) {
      if (tokens.error === 'invalid_grant')
        throw new UnauthorizedException('Google authorization expired');
      throw new Error('OAuth token exchange failed');
    }
    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
    };
  }
}
