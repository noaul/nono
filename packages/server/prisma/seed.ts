import { hashPassword } from '../src/utils/crypto.js';
import { requiredEnv } from '../src/utils/required-env.js';
import { createPrismaClient } from '../src/services/prisma-client.js';
import { defaultSite } from '../src/services/repository.js';

const prisma = createPrismaClient();

async function main() {
  const passwordHash = await hashPassword(requiredEnv('SEED_ADMIN_PASSWORD'));
  await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT pg_advisory_xact_lock(1313820239)::text`;
    const owner = await transaction.user.findFirst({ where: { isOwner: true } });
    const config = await transaction.appConfig.findUnique({ where: { id: 1 } });
    if (config?.initializedAt) return;
    const username = owner?.username ?? 'admin';
    const admin = await transaction.user.upsert({
      where: { username },
      update: { isOwner: true, ...(!owner?.passwordHash ? { passwordHash } : {}) },
      create: { username, email: 'admin@nono.local', displayName: 'NoNo Admin', passwordHash, role: 'admin', isOwner: true },
    });
    if (admin.role !== 'admin' || !admin.passwordHash) throw new Error('Seed account must be an administrator');

    const site = defaultSite(admin.id, admin.username);
    await transaction.site.upsert({
      where: { userId: admin.id },
      update: {},
      create: {
        userId: admin.id,
        slug: site.slug,
        name: site.name,
        description: site.description,
        backgroundImage: site.backgroundImage,
      },
    });
    await transaction.space.updateMany({ where: { userId: admin.id, ordinal: 1 }, data: { isHome: true } });
    await transaction.appConfig.upsert({
      where: { id: 1 },
      update: { initializedAt: new Date() },
      create: { initializedAt: new Date(), allowRegistration: process.env.ALLOW_REGISTRATION === 'true', defaultRole: 'user', settings: {} },
    });
  });
}

main()
  .finally(async () => prisma.$disconnect())
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
