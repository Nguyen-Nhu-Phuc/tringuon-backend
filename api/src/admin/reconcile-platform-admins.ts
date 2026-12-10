import { PrismaClient } from '@prisma/client';
import { isUUID } from 'class-validator';
import { parseArgs } from 'node:util';
import { lockPlatformAdminChanges } from './platform-admin-lock';

export async function reconcilePlatformAdmins(
  prisma: PrismaClient,
  {
    ids,
    apply,
    operator,
  }: { ids: string[]; apply: boolean; operator?: string },
) {
  const reviewed = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (!reviewed.length || reviewed.some((id) => !isUUID(id))) {
    throw new Error('Provide at least one reviewed account UUID using --id');
  }
  if (apply && !operator?.trim()) {
    throw new Error('--operator is required when applying changes');
  }
  return prisma.$transaction(async (tx) => {
    await lockPlatformAdminChanges(tx);
    const targets = await tx.user.findMany({
      where: { id: { in: reviewed }, status: 'active', deletedAt: null },
      select: { id: true, isPlatformAdmin: true },
    });
    if (targets.length !== reviewed.length) {
      throw new Error('All reviewed accounts must exist and be active');
    }
    const former = await tx.user.findMany({
      where: { isPlatformAdmin: true, id: { notIn: reviewed } },
      select: { id: true },
    });
    const grant = targets
      .filter((user) => !user.isPlatformAdmin)
      .map(({ id }) => id);
    const revoke = former.map(({ id }) => id);
    if (apply) {
      await tx.user.updateMany({
        where: { id: { in: grant } },
        data: { isPlatformAdmin: true },
      });
      await tx.user.updateMany({
        where: { id: { in: revoke } },
        data: { isPlatformAdmin: false },
      });
      const changes = [
        ...grant.map((id) => ({ id, isPlatformAdmin: true })),
        ...revoke.map((id) => ({ id, isPlatformAdmin: false })),
      ];
      if (changes.length) {
        await tx.auditLog.createMany({
          data: changes.map(({ id, isPlatformAdmin }) => ({
            action: 'admin.user.reconcile',
            resourceType: 'user',
            resourceId: id,
            metadata: {
              operator: operator!.trim(),
              previousIsPlatformAdmin: !isPlatformAdmin,
              isPlatformAdmin,
            },
          })),
        });
      }
    }
    return { applied: apply, reviewed, grant, revoke };
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      id: { type: 'string', multiple: true },
      apply: { type: 'boolean', default: false },
      operator: { type: 'string' },
    },
  });
  const prisma = new PrismaClient();
  try {
    console.log(
      JSON.stringify(
        await reconcilePlatformAdmins(prisma, {
          ids: values.id ?? [],
          apply: values.apply,
          operator: values.operator,
        }),
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
