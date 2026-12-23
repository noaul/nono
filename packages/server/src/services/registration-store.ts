import type { Prisma, PrismaClient, RegistrationCode, RegistrationInvite } from '../generated/prisma/client.js';
import { cooldown, invalidCode, invalidInvite, type RegistrationProof } from './registration-policy.js';

type NewInvite = Pick<RegistrationInvite, 'digest' | 'email' | 'expiresAt'>;
type NewCode = Omit<RegistrationCode, 'attempts'>;
type CodeProof = Pick<RegistrationCode, 'addressHash' | 'digest'>;
const validInvite = (digest: string, email: string) => ({
  digest, OR: [{ email: null }, { email }], usedAt: null, revokedAt: null, expiresAt: { gt: new Date() },
});

export function prismaRegistrationStore(db: PrismaClient) {
  return {
    async list() { return db.registrationInvite.findMany({ orderBy: { id: 'desc' }, take: 100 }); },
    async issue(input: NewInvite) { return db.registrationInvite.create({ data: input }); },
    async revoke(id: number) {
      await db.registrationInvite.updateMany({ where: { id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    },
    async checkInvite(digest: string, email: string) {
      if (!await db.registrationInvite.findFirst({ where: validInvite(digest, email) })) invalidInvite();
    },
    async reserve(code: NewCode) {
      await db.registrationCode.deleteMany({ where: { expiresAt: { lte: new Date() } } });
      const changed = await db.$executeRaw`
        INSERT INTO "RegistrationCode" ("addressHash","digest","sentAt","expiresAt")
        VALUES (${code.addressHash}, ${code.digest}, ${code.sentAt}, ${code.expiresAt})
        ON CONFLICT ("addressHash") DO UPDATE SET "digest" = EXCLUDED."digest",
          "sentAt" = EXCLUDED."sentAt", "expiresAt" = EXCLUDED."expiresAt", "attempts" = 0
        WHERE "RegistrationCode"."sentAt" <= EXCLUDED."sentAt" - interval '60 seconds'`;
      if (!changed) cooldown();
    },
    async cancel(proof: CodeProof) { await db.registrationCode.deleteMany({ where: proof }); },
    async attempt(proof: CodeProof) {
      // Count failures outside account creation so a rollback cannot reset the attempt budget.
      const rows = await db.registrationCode.updateManyAndReturn({
        where: { addressHash: proof.addressHash, expiresAt: { gt: new Date() }, attempts: { lt: 5 } },
        data: { attempts: { increment: 1 } }, select: { digest: true },
      });
      if (rows[0]?.digest !== proof.digest) invalidCode();
    },
  };
}

export async function consumeRegistration(tx: Prisma.TransactionClient, email: string, proof: RegistrationProof) {
  if (proof.inviteDigest) {
    const used = await tx.registrationInvite.updateMany({ where: validInvite(proof.inviteDigest, email), data: { usedAt: new Date() } });
    if (used.count !== 1) invalidInvite();
  }
  if (proof.digest) {
    const used = await tx.registrationCode.deleteMany({ where: {
      addressHash: proof.addressHash, digest: proof.digest, expiresAt: { gt: new Date() },
    } });
    if (used.count !== 1) invalidCode();
  }
}

export class MemoryRegistrationStore {
  private codes = new Map<string, RegistrationCode>();
  private invites: RegistrationInvite[] = [];
  async list() { return this.invites.slice(-100).reverse(); }
  async issue(input: NewInvite) {
    const row = { ...input, id: this.invites.length + 1, createdAt: new Date(), usedAt: null, revokedAt: null };
    this.invites.push(row);
    return row;
  }
  async revoke(id: number) {
    const row = this.invites.find(item => item.id === id);
    if (row && !row.usedAt && !row.revokedAt) row.revokedAt = new Date();
  }
  private find(digest: string, email: string) {
    const invite = this.invites.find(i => i.digest === digest && (!i.email || i.email === email) && !i.usedAt && !i.revokedAt && i.expiresAt > new Date());
    if (!invite) invalidInvite();
    return invite;
  }
  async checkInvite(digest: string, email: string) { this.find(digest, email); }
  async reserve(code: NewCode) {
    const last = this.codes.get(code.addressHash);
    if (last && code.sentAt.getTime() - last.sentAt.getTime() < 60_000) cooldown();
    this.codes.set(code.addressHash, { ...code, attempts: 0 });
  }
  async cancel(proof: CodeProof) {
    if (this.codes.get(proof.addressHash)?.digest === proof.digest) this.codes.delete(proof.addressHash);
  }
  async attempt(proof: CodeProof) {
    const row = this.codes.get(proof.addressHash);
    if (!row || row.expiresAt <= new Date() || row.attempts++ >= 5 || row.digest !== proof.digest) invalidCode();
  }
  consume(email: string, proof: RegistrationProof) {
    const invite = proof.inviteDigest ? this.find(proof.inviteDigest, email) : null;
    if (proof.digest && proof.addressHash) {
      const row = this.codes.get(proof.addressHash);
      if (!row || row.expiresAt <= new Date() || row.digest !== proof.digest) invalidCode();
      this.codes.delete(proof.addressHash);
    }
    if (invite) invite.usedAt = new Date();
  }
}
