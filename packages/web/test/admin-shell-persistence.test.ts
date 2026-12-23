import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (relativePath: string) => fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');

describe('persistent admin and dashboard shells', () => {
  it('mounts DashboardLayout for /dashboard and AdminLayout for /admin once each', () => {
    const router = read('src/router/index.ts');
    const dashboardLayout = read('src/components/DashboardLayout.vue');
    const adminLayout = read('src/components/AdminLayout.vue');

    expect(router).toContain("const DashboardLayout = () => import('@/components/DashboardLayout.vue')");
    expect(router).toContain("const AdminLayout = () => import('@/components/AdminLayout.vue')");
    expect(router).toMatch(/path:\s*'\/dashboard',[\s\S]*?component:\s*DashboardLayout,[\s\S]*?children:\s*\[/);
    expect(router).toMatch(/path:\s*'\/admin',[\s\S]*?component:\s*AdminLayout,[\s\S]*?children:\s*\[/);
    for (const layout of [dashboardLayout, adminLayout]) {
      expect(layout).toMatch(/<RouterView\b/);
      expect(layout.match(/class="workbench-sidebar/g)).toHaveLength(1);
      expect(layout.match(/class="workbench-topbar/g)).toHaveLength(1);
    }
  });

  it('keeps page views focused on page content instead of remounting the shell', () => {
    const views = [
      'admin/AccountView.vue',
      'admin/AdminDashboard.vue',
      'admin/LinksView.vue',
      'admin/ImportView.vue',
      'admin/NotabsView.vue',
      'admin/SiteConfigView.vue',
      'platform/PlatformOverviewView.vue',
      'platform/PlatformUsersView.vue',
      'platform/PlatformGroupsView.vue',
      'platform/PlatformPlansView.vue',
      'platform/PlatformAttributesView.vue',
      'platform/PlatformPermissionsView.vue',
      'platform/PlatformRegistrationView.vue',
      'platform/PlatformLoginPolicyView.vue',
    ];

    for (const view of views) {
      const source = read(`src/views/${view}`);
      expect(source).not.toContain("import AdminLayout from '@/components/AdminLayout.vue'");
      expect(source).not.toContain("import DashboardLayout from '@/components/DashboardLayout.vue'");
      expect(source).not.toContain('<AdminLayout');
      expect(source).not.toContain('<DashboardLayout');
    }
  });
});
