import type { FastifyInstance } from 'fastify';
import { hasLinkIssue } from '../../services/repository.js';
import { spaceSite } from '../../services/space-site.service.js';
import { isLinkHealthCheckEnabled } from '../../utils/site-settings.js';
import type { AppServices } from '../../types.js';
import { requireAdminSession, selectedSpace } from '../../plugins/auth.js';
import { sendOk } from '../../plugins/responses.js';

type Block<T> = { state: 'ok'; data: T } | { state: 'unavailable'; error: string };

async function block<T>(load: () => Promise<T>): Promise<Block<T>> {
  try {
    return { state: 'ok', data: await load() };
  } catch (error) {
    return { state: 'unavailable', error: error instanceof Error ? error.message : 'Unavailable' };
  }
}

export async function overviewRoutes(app: FastifyInstance, services: AppServices) {
  app.get('/api/admin/overview', async (request, reply) => {
    const user = await requireAdminSession(request, reply, services);
    if (!user) return;
    const space = await selectedSpace(request, services, user);
    const [notifications, links, backup] = await Promise.all([
      block(async () => {
        const feed = await services.notificationService.list(user, { limit: 1 });
        return { unread: feed.unreadCount, urgent: feed.urgentUnreadCount };
      }),
      block(async () => {
        const [all, site] = await Promise.all([
          services.repo.listLinks({ userId: user.id, spaceId: space.id }),
          spaceSite(services.repo, space, user.username),
        ]);
        const healthCheckEnabled = services.deploymentTarget !== 'cloudflare' && isLinkHealthCheckEnabled(site.settings);
        if (!healthCheckEnabled) {
          return { total: all.length, healthCheckEnabled: false, unchecked: 0, broken: 0, examples: [] };
        }
        const broken = all.filter(hasLinkIssue);
        const unchecked = all.filter((link) => link.healthCheckEnabled !== false && link.healthStatus == null).length;
        return { total: all.length, healthCheckEnabled: true, unchecked, broken: broken.length, examples: broken.slice(0, 3).map((link) => ({ id: link.id, name: link.name, url: link.url })) };
      }),
      block(async () => {
        const automation = await services.backupAutomationService.get();
        return { enabled: automation.settings.enabled, ...automation.status };
      }),
    ]);
    return sendOk(reply, { generatedAt: new Date().toISOString(), notifications, links, backup });
  });
}
