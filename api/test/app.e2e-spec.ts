import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { reconcilePlatformAdmins } from '../src/admin/reconcile-platform-admins';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';

describe('HealthController (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('/api/v1/health (GET)', () => {
    return request(app.getHttpServer()).get('/api/v1/health').expect(200);
  });
  const itWithTestDatabase = process.env.AKB_TEST_DATABASE_URL ? it : it.skip;

  itWithTestDatabase(
    'registers without privilege and enforces audited Super Admin changes on existing sessions',
    async () => {
      const prisma = app.get(PrismaService);
      const config = app.get(ConfigService);
      const jwt = app.get(JwtService);
      const email = `${randomUUID()}@example.test`;
      const previousEmails = process.env.PLATFORM_ADMIN_EMAILS;
      process.env.PLATFORM_ADMIN_EMAILS = email;
      const userIds: string[] = [];
      const authHeader = (user: { id: string; email: string }) =>
        `Bearer ${jwt.sign({ sub: user.id, email: user.email, typ: 'access' }, { secret: config.getOrThrow('JWT_ACCESS_SECRET') })}`;

      try {
        const registration = await request(app.getHttpServer())
          .post('/api/v1/auth/register')
          .send({
            email,
            name: 'Registration test',
            password: 'Regression-Test-123!',
          })
          .expect(201);
        const ordinary = registration.body.user;
        userIds.push(ordinary.id);
        expect(ordinary.isPlatformAdmin).toBe(false);
        const ordinarySession = `Bearer ${registration.body.accessToken}`;
        await request(app.getHttpServer())
          .get('/api/v1/admin/overview')
          .set('Authorization', ordinarySession)
          .expect(403);
        expect(
          await prisma.organizationMember.count({
            where: { userId: ordinary.id },
          }),
        ).toBe(0);
        const orgRequest = await request(app.getHttpServer())
          .post('/api/v1/organizations')
          .set('Authorization', ordinarySession)
          .send({ name: 'Regression Organization', slug: randomUUID() })
          .expect(201);
        expect(orgRequest.body.status).toBe('pending');

        const admin = await prisma.user.create({
          data: {
            email: `${randomUUID()}@example.test`,
            name: 'Review admin',
            passwordHash: '-',
            isPlatformAdmin: true,
          },
        });
        userIds.push(admin.id);
        const adminSession = authHeader(admin);
        const path = `/api/v1/admin/users/${ordinary.id}`;
        await request(app.getHttpServer())
          .patch(path)
          .set('Authorization', ordinarySession)
          .send({ isPlatformAdmin: true })
          .expect(403);
        await request(app.getHttpServer())
          .patch(path)
          .set('Authorization', adminSession)
          .send({ isPlatformAdmin: true })
          .expect(400);

        const verifiedAt = new Date();
        await prisma.user.update({
          where: { id: ordinary.id },
          data: {
            emailVerifiedAt: verifiedAt,
            adminIdentityVerifiedAt: verifiedAt,
          },
        });
        await request(app.getHttpServer())
          .patch(path)
          .set('Authorization', adminSession)
          .send({ isPlatformAdmin: true })
          .expect(200);
        await request(app.getHttpServer())
          .get('/api/v1/admin/overview')
          .set('Authorization', ordinarySession)
          .expect(200);

        await request(app.getHttpServer())
          .patch(path)
          .set('Authorization', adminSession)
          .send({ isPlatformAdmin: false })
          .expect(200);
        await request(app.getHttpServer())
          .get('/api/v1/admin/overview')
          .set('Authorization', ordinarySession)
          .expect(403);
        await request(app.getHttpServer())
          .patch(path)
          .set('Authorization', adminSession)
          .send({ isPlatformAdmin: true })
          .expect(200);

        const attempts = await Promise.all([
          request(app.getHttpServer())
            .patch(path)
            .set('Authorization', adminSession)
            .send({ isPlatformAdmin: false }),
          request(app.getHttpServer())
            .patch(`/api/v1/admin/users/${admin.id}`)
            .set('Authorization', ordinarySession)
            .send({ status: 'disabled' }),
        ]);
        expect(attempts.map((reply) => reply.status).sort()).toEqual([
          200, 403,
        ]);
        const survivors = await prisma.user.findMany({
          where: {
            id: { in: userIds },
            isPlatformAdmin: true,
            status: 'active',
          },
        });
        expect(survivors).toHaveLength(1);
        const revokedSession =
          survivors[0].id === admin.id ? ordinarySession : adminSession;
        const response = await request(app.getHttpServer())
          .get('/api/v1/admin/overview')
          .set('Authorization', revokedSession);
        expect([401, 403]).toContain(response.status);
        expect(
          await prisma.auditLog.count({
            where: {
              action: 'admin.user.update',
              actorUserId: { in: userIds },
            },
          }),
        ).toBe(4);
      } finally {
        if (previousEmails === undefined)
          delete process.env.PLATFORM_ADMIN_EMAILS;
        else process.env.PLATFORM_ADMIN_EMAILS = previousEmails;
        await prisma.organizationCreateRequest.deleteMany({
          where: { requestedBy: { in: userIds } },
        });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    },
  );

  itWithTestDatabase(
    'previews and atomically reconciles the reviewed account list',
    async () => {
      const prisma = app.get(PrismaService);
      const rollback = new Error('Rollback reconciliation fixture');
      await expect(
        prisma.$transaction(async (tx) => {
          const create = (isPlatformAdmin: boolean) =>
            tx.user.create({
              data: {
                name: 'Reconciliation fixture',
                email: `${randomUUID()}@example.test`,
                passwordHash: '-',
                isPlatformAdmin,
              },
            });
          const reviewed = await create(false);
          const unreviewed = await create(true);
          const wrapper = {
            $transaction: (callback: (client: typeof tx) => Promise<unknown>) =>
              callback(tx),
          } as unknown as PrismaService;
          const preview = await reconcilePlatformAdmins(wrapper, {
            ids: [reviewed.id],
            apply: false,
          });
          expect(preview.revoke).toContain(unreviewed.id);
          expect(
            (await tx.user.findUniqueOrThrow({ where: { id: reviewed.id } }))
              .isPlatformAdmin,
          ).toBe(false);
          await reconcilePlatformAdmins(wrapper, {
            ids: [reviewed.id],
            apply: true,
            operator: 'test-operator',
          });
          expect(
            await tx.user.findMany({
              where: { isPlatformAdmin: true },
              select: { id: true },
            }),
          ).toEqual([{ id: reviewed.id }]);
          expect(
            await tx.auditLog.count({
              where: {
                action: 'admin.user.reconcile',
                resourceId: { in: [reviewed.id, unreviewed.id] },
              },
            }),
          ).toBe(2);
          throw rollback;
        }),
      ).rejects.toThrow(rollback);
    },
  );
});
