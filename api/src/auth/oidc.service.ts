import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';
import * as bcrypt from 'bcryptjs';
import { Request, Response } from 'express';
import { OAuthFlowService, safeAppPath } from './oauth-flow.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { lockPlatformAdminChanges } from '../admin/platform-admin-lock';
import { AuthService } from './auth.service';

type OidcProvider = 'google' | 'microsoft';

@Injectable()
export class OidcService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly flow: OAuthFlowService,
  ) {}

  private providerConfig(provider: OidcProvider) {
    if (provider === 'google') {
      return {
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        userInfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
        clientId: this.config.get<string>('OIDC_GOOGLE_CLIENT_ID') || '',
        clientSecret:
          this.config.get<string>('OIDC_GOOGLE_CLIENT_SECRET') || '',
        scope: 'openid email profile',
      };
    }
    return {
      authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      userInfoUrl: 'https://graph.microsoft.com/oidc/userinfo',
      clientId: this.config.get<string>('OIDC_MICROSOFT_CLIENT_ID') || '',
      clientSecret:
        this.config.get<string>('OIDC_MICROSOFT_CLIENT_SECRET') || '',
      scope: 'openid email profile',
    };
  }

  googleAvailability() {
    const { clientId, clientSecret } = this.providerConfig('google');
    return { available: Boolean(clientId.trim() && clientSecret.trim()) };
  }

  async begin(provider: OidcProvider, res: Response, next?: string, userId?: string) {
    if (provider !== 'google' && provider !== 'microsoft') {
      throw new BadRequestException('Unsupported sign-in provider');
    }
    const cfg = this.providerConfig(provider);
    if (!cfg.clientId || !cfg.clientSecret) {
      throw new BadRequestException({
        code: 'OIDC_NOT_CONFIGURED', message: 'Sign-in provider is not configured',
      });
    }
    const url = new URL(cfg.authUrl);
    url.searchParams.set('client_id', cfg.clientId);
    url.searchParams.set('redirect_uri', this.flow.callbackUrl('auth/oidc/callback'));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', cfg.scope);
    return this.flow.begin('login', {
      provider, next: safeAppPath(next), ...(userId ? { userId } : {}),
    }, res, url);
  }

  async callback(
    code: string,
    state: string,
    req: Request,
    res: Response,
    meta: { ip?: string | null; userAgent?: string | null },
  ) {
    let failure = this.flow.webUrl('/login?google=failed');
    try {
      const { verifier, payload } = await this.flow.consume<{
        provider: OidcProvider; next: string; userId?: string;
      }>(state, ['login'], req, res);
      const { provider, next, userId } = payload;
      if (userId) failure = this.flow.webUrl('/app/settings?google=failed');
      if (!code) return res.redirect(303, failure.toString());
      const cfg = this.providerConfig(provider);
      const { accessToken } = await this.flow.exchange(cfg.tokenUrl, {
        code,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: this.flow.callbackUrl('auth/oidc/callback'),
        grant_type: 'authorization_code',
        code_verifier: verifier,
      });
      const infoRes = await fetch(cfg.userInfoUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!infoRes.ok) throw new UnauthorizedException('Could not verify identity');
      const info = await infoRes.json() as {
        sub?: string; email?: string; email_verified?: boolean; name?: string;
      };
      if (!info.sub || !info.email || (provider === 'google' && info.email_verified !== true)) {
        throw new UnauthorizedException('Provider did not verify the email address');
      }
      if (userId) {
        await this.linkGoogle(userId, info.sub, info.email);
        return res.redirect(303, this.flow.webUrl('/app/settings?google=linked').toString());
      }
      await this.loginFromProfile(
        provider, info.sub, info.email, info.name || info.email.split('@')[0],
        res, meta, { verifiedEmail: info.email_verified === true },
      );
      const redirect = this.flow.webUrl('/login');
      redirect.searchParams.set('google', 'complete');
      redirect.searchParams.set('next', safeAppPath(next));
      return res.redirect(303, redirect.toString());
    } catch (error) {
      if (error instanceof UnauthorizedException && error.message === 'GOOGLE_LINK_REQUIRED') {
        failure.searchParams.set('google', 'link-required');
      }
      return res.redirect(303, failure.toString());
    }
  }

  async googleLinkStatus(userId: string) {
    const identity = await this.prisma.oidcIdentity.findFirst({
      where: { userId, provider: 'google' },
      select: { email: true },
    });
    return { linked: !!identity, email: identity?.email ?? null };
  }

  private async linkGoogle(userId: string, subject: string, email: string) {
    await this.prisma.$transaction(async (tx) => {
      await lockPlatformAdminChanges(tx);
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user || user.status !== 'active' || user.deletedAt ||
          user.email.toLowerCase() !== email.toLowerCase()) {
        throw new UnauthorizedException('Google email must match the active TriNguồn account');
      }
      const existing = await tx.oidcIdentity.findFirst({
        where: { provider: 'google', OR: [{ subject }, { userId }] },
      });
      if (existing) {
        if (existing.subject !== subject || existing.userId !== userId) {
          throw new UnauthorizedException('Google identity is already linked');
        }
        return;
      }
      await tx.oidcIdentity.create({ data: { userId, provider: 'google', subject, email } });
    });
    await this.audit.log({
      actorUserId: userId, action: 'auth.oidc_link', resourceType: 'user',
      resourceId: userId, metadata: { provider: 'google' },
    });
  }

  /** Dev/stub: link email as OIDC without real IdP (for local demos). */
  async stubLogin(
    provider: OidcProvider,
    email: string,
    name: string,
    res: Response,
    meta: { ip?: string | null; userAgent?: string | null },
  ) {
    if (
      this.config.get('NODE_ENV') === 'production' ||
      this.config.get('OIDC_ALLOW_STUB') !== 'true'
    ) {
      throw new BadRequestException({
        code: 'OIDC_STUB_DISABLED',
        message: 'Set OIDC_ALLOW_STUB=true for local OIDC stub',
      });
    }
    const subject = createHash('sha256')
      .update(`${provider}:${email.toLowerCase()}`)
      .digest('hex')
      .slice(0, 32);
    return this.loginFromProfile(provider, subject, email, name, res, meta, {
      stub: true,
    });
  }

  private async loginFromProfile(
    provider: string,
    subject: string,
    email: string,
    name: string,
    res: Response,
    meta: { ip?: string | null; userAgent?: string | null },
    identity: { verifiedEmail?: boolean; stub?: boolean },
  ) {
    const user = await this.prisma.$transaction(async (tx) => {
      await lockPlatformAdminChanges(tx);
      const existingIdentity = await tx.oidcIdentity.findUnique({
        where: { provider_subject: { provider, subject } },
        include: { user: true },
      });

      let user = existingIdentity?.user;
      if (!user) {
        user =
          (await tx.user.findUnique({
            where: { email: email.toLowerCase() },
          })) || undefined;
        if (user && provider === 'google' && !identity.stub) {
          throw new UnauthorizedException('GOOGLE_LINK_REQUIRED');
        }
        if (user?.isPlatformAdmin || user?.adminIdentityVerifiedAt) {
          throw new UnauthorizedException(
            'An existing verified account cannot link another identity during sign-in',
          );
        }
        if (!user) {
          user = await tx.user.create({
            data: {
              email: email.toLowerCase(),
              name,
              passwordHash: await bcrypt.hash(
                randomBytes(32).toString('hex'),
                10,
              ),
              emailVerifiedAt: identity.verifiedEmail ? new Date() : null,
              adminIdentityVerifiedAt: identity.verifiedEmail
                ? new Date()
                : null,
            },
          });
        }
        await tx.oidcIdentity.create({
          data: {
            userId: user.id,
            provider,
            subject,
            email: email.toLowerCase(),
          },
        });
      }

      if (identity.stub && user.isPlatformAdmin)
        throw new UnauthorizedException(
          'Super Admin cannot sign in using the development stub',
        );
      return user;
    });

    await this.audit.log({
      actorUserId: user.id,
      action: 'auth.oidc_login',
      resourceType: 'user',
      resourceId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      metadata: { provider },
    });

    return this.auth.loginWithUser(user, res, meta);
  }
}
