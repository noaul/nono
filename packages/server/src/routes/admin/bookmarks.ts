import type { FastifyInstance } from 'fastify';
import type { AppServices } from '../../types.js';
import { requireBookmarkSpace } from '../../plugins/auth.js';
import { sendOk } from '../../plugins/responses.js';
import { exportBookmarksHtml, importBookmarks, previewBookmarksImport } from '../../services/bookmark.service.js';
import { setAuditContext } from '../../plugins/audit.js';

export async function bookmarkRoutes(app: FastifyInstance, services: AppServices) {
  app.post('/api/admin/bookmarks/preview', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const html = String((request.body as any)?.html || '');
    if (!html.trim()) throw Object.assign(new Error('Bookmark HTML is required'), { statusCode: 400 });
    return sendOk(reply, await previewBookmarksImport(services.repo, context, html));
  });

  app.post('/api/admin/bookmarks/import', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const body = request.body as any;
    const html = String(body?.html || '');
    if (!html.trim()) throw Object.assign(new Error('Bookmark HTML is required'), { statusCode: 400 });
    const result = await importBookmarks(services.repo, context, html, body?.selection, services);
    setAuditContext(request, { action: 'import', resourceType: 'bookmark', resourceLabel: '浏览器书签导入', details: { result } });
    return sendOk(reply, result);
  });

  app.get('/api/admin/bookmarks/export', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const folders = await services.repo.listFolders(context);
    const links = await services.repo.listLinks(context);
    return reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-disposition', 'attachment; filename="nono-bookmarks.html"')
      .send(exportBookmarksHtml(folders, links));
  });
}
