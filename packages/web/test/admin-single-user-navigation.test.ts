import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (relativePath: string) => fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');

describe('dual-console administration navigation and registration', () => {
  it('mounts personal workbench at /dashboard, platform console at /admin, and restores /register', () => {
    const router = read('src/router/index.ts');
    const dashboardLayout = read('src/components/DashboardLayout.vue');
    const adminLayout = read('src/components/AdminLayout.vue');
    const dashboard = read('src/views/admin/AdminDashboard.vue');

    expect(router).toContain("import('@/views/RegisterView.vue')");
    expect(router).toContain("path: '/register'");
    expect(router).toContain("path: '/dashboard'");
    expect(router).toContain("path: '/admin'");
    expect(router).toContain("path: '/admin/users'");
    expect(router).toContain("path: '/admin/groups'");
    expect(router).toContain("path: '/admin/plans'");
    expect(router).toContain("path: '/admin/attributes'");
    expect(router).toContain("path: '/admin/permissions'");
    expect(router).toContain("path: '/admin/registration'");
    expect(router).toContain("path: '/admin/login'");
    expect(router).toContain("path: '/admin/audit'");
    expect(router).toContain("path: '/admin/links', redirect: forwardTo('/dashboard/links')");
    expect(router).toContain("path: '/dashboard/tokens', redirect: '/dashboard/account#api-tokens'");

    expect(dashboardLayout).toContain("to: '/dashboard'");
    expect(dashboardLayout).toContain("to: '/dashboard/account'");
    expect(dashboardLayout).toContain('to="/admin"');

    expect(adminLayout).toContain("to: '/admin/users'");
    expect(adminLayout).toContain("to: '/admin/groups'");
    expect(adminLayout).toContain("to: '/admin/plans'");
    expect(adminLayout).toContain("to: '/admin/attributes'");
    expect(adminLayout).toContain("to: '/admin/permissions'");
    expect(adminLayout).toContain("to: '/admin/registration'");
    expect(adminLayout).toContain("to: '/admin/login'");
    expect(adminLayout).toContain('to="/dashboard"');

    expect(dashboard).toContain("to: '/dashboard/account#api-tokens'");
    expect(dashboard).not.toContain('NoMoney');
    expect(dashboard).not.toContain('NoStar');
  });
});
