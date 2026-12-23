import type { Repository } from './repository.js';

export const loginMethods = ['password', 'passkey'] as const;
export type LoginMethod = typeof loginMethods[number];

export function effectiveLoginMethods(config: { loginMethods?: string[] } | null | undefined): LoginMethod[] {
  return loginMethods.filter((method) => !config?.loginMethods || config.loginMethods.includes(method));
}

export function assertLoginMethod(config: { loginMethods?: string[] } | null | undefined, method: LoginMethod) {
  if (!effectiveLoginMethods(config).includes(method)) {
    throw Object.assign(new Error('This login method is disabled'), { statusCode: 403 });
  }
}

export function registrationIsOpen(config: { initializedAt?: Date | null; allowRegistration: boolean; loginMethods?: string[] } | null) {
  return Boolean(config?.initializedAt && config.allowRegistration && effectiveLoginMethods(config).includes('password'));
}

export function ownerLoginAvailability(user: { passwordHash: string }, passkeys: number) {
  return { ownerPasswordAvailable: Boolean(user.passwordHash), ownerPasskeyAvailable: passkeys > 0 };
}

export function assertOwnerLogin(methods: readonly LoginMethod[], available: ReturnType<typeof ownerLoginAvailability>) {
  if (methods.includes('password') && available.ownerPasswordAvailable || methods.includes('passkey') && available.ownerPasskeyAvailable) return;
  throw Object.assign(new Error('The site owner must retain a verified login method'), { statusCode: 409 });
}

export async function readLoginPolicy(repo: Repository, ownerId: number) {
  const [config, owner, passkeys] = await Promise.all([repo.getConfig(), repo.findUserById(ownerId), repo.listPasskeys(ownerId)]);
  if (!owner?.isOwner) throw Object.assign(new Error('Site owner required'), { statusCode: 403 });
  return { loginMethods: effectiveLoginMethods(config), ...ownerLoginAvailability(owner, passkeys.filter((key) => key.lastUsedAt).length) };
}
