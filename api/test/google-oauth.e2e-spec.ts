import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { OAuthFlowService, safeAppPath } from '../src/auth/oauth-flow.service';
import { OidcService } from '../src/auth/oidc.service';
import { ConnectorsService } from '../src/connectors/connectors.service';
import { refreshDriveAccess } from '../src/connectors/drive-credentials';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Google OAuth redirect', () => {
  it('accepts a deep link inside the app and rejects external URLs', () => {
    expect(safeAppPath('/app/chat?kbId=test')).toBe('/app/chat?kbId=test');
    expect(safeAppPath('//example.com')).toBe('/app');
    expect(safeAppPath('/app/../../login')).toBe('/app');
  });
});

const databaseUrl = process.env.AKB_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)(
  'Google OAuth and Drive integration',
  () => {
    const config = new ConfigService({
      WEB_ORIGIN: 'http://127.0.0.1:3000',
      OIDC_GOOGLE_CLIENT_ID: 'test-login',
      OIDC_GOOGLE_CLIENT_SECRET: 'test-login-secret',
      GOOGLE_DRIVE_CLIENT_ID: 'test-drive',
      GOOGLE_DRIVE_CLIENT_SECRET: 'test-drive-secret',
      GOOGLE_DRIVE_TOKEN_KEY: randomBytes(32).toString('base64'),
    });
    let prisma: PrismaService;

    beforeAll(async () => {
      prisma = new PrismaService({ datasourceUrl: databaseUrl });
      await prisma.$connect();
    });

    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => prisma.$disconnect());

    function browser() {
      const req = { cookies: {} } as Request;
      const res = {
        cookie: jest.fn((name, value) => {
          req.cookies[name] = value;
        }),
        clearCookie: jest.fn(),
        redirect: jest.fn(),
      } as unknown as Response;
      return { req, res };
    }

    it('binds the PKCE attempt to the same browser, purpose and expiry and consumes it once', async () => {
      const flow = new OAuthFlowService(prisma, config);
      const { req, res } = browser();
      const start = async () =>
        new URL(
          (
            await flow.begin(
              'drive',
              { orgId: 'test' },
              res,
              new URL('https://accounts.google.com/o/oauth2/v2/auth'),
            )
          ).authorizationUrl,
        );
      const url = await start();
      const state = url.searchParams.get('state')!;
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('code_challenge')).toHaveLength(43);
      await expect(flow.consume(state, ['login'], req, res)).rejects.toThrow();
      await expect(
        flow.consume(state, ['drive'], browser().req, res),
      ).rejects.toThrow();
      const results = await Promise.allSettled([
        flow.consume(state, ['drive'], req, res),
        flow.consume(state, ['drive'], req, res),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const expired = (await start()).searchParams.get('state')!;
      await prisma.oAuthAttempt.update({
        where: { id: expired },
        data: { expiresAt: new Date(0) },
      });
      await expect(
        flow.consume(expired, ['drive'], req, res),
      ).rejects.toThrow();
    });

    it('requires explicit linking for existing accounts and signs in a linked Google subject', async () => {
      const auth = { loginWithUser: jest.fn() };
      const oidc = new OidcService(
        prisma,
        config,
        { log: jest.fn() } as never,
        auth as never,
        new OAuthFlowService(prisma, config),
      );
      const email = `${randomUUID()}@example.test`;
      const user = await prisma.user.create({
        data: { email, name: 'Local', passwordHash: '-' },
      });
      const profile = { sub: randomUUID(), email, email_verified: true };
      const fetchMock = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async (url) =>
          ResponseForTest(
            String(url).includes('/token')
              ? { access_token: 'temporary' }
              : profile,
          ),
        );
      const { req, res } = browser();
      async function callback(userId?: string) {
        const url = new URL(
          (await oidc.begin('google', res, '/app/chat', userId))
            .authorizationUrl,
        );
        await oidc.callback(
          'test-code',
          url.searchParams.get('state')!,
          req,
          res,
          {},
        );
      }
      await callback();
      expect(res.redirect).toHaveBeenLastCalledWith(
        303,
        expect.stringContaining('link-required'),
      );
      expect(auth.loginWithUser).not.toHaveBeenCalled();
      await callback(user.id);
      expect(await oidc.googleLinkStatus(user.id)).toEqual({
        linked: true,
        email,
      });
      await callback();
      expect(auth.loginWithUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: user.id }),
        res,
        {},
      );
      expect(res.redirect).toHaveBeenLastCalledWith(
        303,
        expect.stringContaining('google=complete'),
      );
      expect(
        (fetchMock.mock.calls[0][1]?.body as URLSearchParams).get(
          'code_verifier',
        ),
      ).toHaveLength(43);
      profile.sub = randomUUID();
      profile.email = `${randomUUID()}@example.test`;
      await callback();
      expect(
        await prisma.user.findUnique({ where: { email: profile.email } }),
      ).toMatchObject({ isPlatformAdmin: false });
      profile.sub = randomUUID();
      profile.email = `${randomUUID()}@example.test`;
      profile.email_verified = false;
      await callback();
      expect(
        await prisma.user.findUnique({ where: { email: profile.email } }),
      ).toBeNull();
    });

    it('upgrades an existing connector, coalesces sync requests and pauses revoked access', async () => {
      const user = await prisma.user.create({
        data: {
          email: `${randomUUID()}@example.test`,
          name: 'Drive',
          passwordHash: '-',
        },
      });
      const org = await prisma.organization.create({
        data: { name: 'Drive', slug: randomUUID() },
      });
      const kb = await prisma.knowledgeBase.create({
        data: { organizationId: org.id, name: 'Drive', createdBy: user.id },
      });
      await prisma.organizationMember.create({
        data: { userId: user.id, organizationId: org.id, role: 'owner' },
      });
      const queue = { enqueue: jest.fn() };
      const connectors = new ConnectorsService(
        prisma,
        config,
        {} as never,
        {} as never,
        queue as never,
      );
      const connector = await connectors.create(
        org.id,
        { ...user },
        {
          knowledgeBaseId: kb.id,
          name: 'Drive test',
          type: 'google_drive',
          config: { folderId: 'folder', accessToken: 'legacy-token' },
        },
      );
      const target = {
        connectorId: connector.id,
        knowledgeBaseId: kb.id,
        name: connector.name,
        folderId: 'folder',
      };
      await connectors.connectDrive(org.id, user.id, target, {
        email: user.email,
        refreshToken: 'test-refresh',
      });
      const stored = await prisma.connector.findUniqueOrThrow({
        where: { id: connector.id },
      });
      expect(stored.nextSyncAt!.getTime() - Date.now()).toBeGreaterThan(
        59 * 60_000,
      );
      expect(JSON.stringify(stored.config)).not.toMatch(
        /legacy-token|test-refresh/,
      );
      expect(JSON.stringify(await connectors.list(org.id))).not.toContain(
        'refreshTokenEncrypted',
      );
      const encrypted = (stored.config as { refreshTokenEncrypted: string })
        .refreshTokenEncrypted;
      const fetchMock = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async () =>
          ResponseForTest({ access_token: 'new-token' }),
        );
      await expect(
        refreshDriveAccess(config, connector.id, encrypted),
      ).resolves.toMatchObject({ accessToken: 'new-token' });
      expect(
        (fetchMock.mock.calls[0][1]?.body as URLSearchParams).get(
          'refresh_token',
        ),
      ).toBe('test-refresh');
      fetchMock.mockImplementation(async () =>
        ResponseForTest({ error: 'invalid_grant' }, 400),
      );
      const [one, two] = await Promise.all([
        connectors.syncNow(org.id, connector.id),
        connectors.syncNow(org.id, connector.id),
      ]);
      expect(one.id).toBe(two.id);
      await connectors.runSync(one.id);
      expect(
        await prisma.connector.findUnique({ where: { id: connector.id } }),
      ).toMatchObject({ status: 'paused', nextSyncAt: null });
      await connectors.disconnectDrive(org.id, connector.id);
      expect(
        await prisma.connector.findUnique({ where: { id: connector.id } }),
      ).toMatchObject({ config: { folderId: 'folder' } });
    });
  },
);

function ResponseForTest(body: unknown, status = 200) {
  return globalThis.Response.json(body, { status });
}
