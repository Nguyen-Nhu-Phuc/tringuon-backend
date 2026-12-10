import type { Prisma } from '@prisma/client';

export async function lockPlatformAdminChanges(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(92341, 1)`;
}
