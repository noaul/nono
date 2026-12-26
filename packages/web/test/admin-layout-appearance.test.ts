import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { routeLocationKey } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardLayout from '../src/components/DashboardLayout.vue';
import AdminLayout from '../src/components/AdminLayout.vue';
import { useAuthStore } from '../src/stores/auth';
import { apiRequest } from '../src/api/client';

vi.mock('../src/api/client', () => ({
  apiRequest: vi.fn(),
}));

const mockedApiRequest = vi.mocked(apiRequest);

describe('AdminLayout and DashboardLayout appearance settings', () => {
  beforeEach(() => {
    mockedApiRequest.mockReset();
    setActivePinia(createPinia());
  });

  it('uses a fixed personal dashboard surface without loading public appearance settings', async () => {
    mockedApiRequest.mockResolvedValue({ items: [], unreadCount: 0, generatedAt: '2026-07-18T08:00:00.000Z' });
    const pinia = createPinia();
    setActivePinia(pinia);
    const wrapper = mount(DashboardLayout, {
      props: { title: '站点配置' },
      global: {
        stubs: { RouterLink: RouterLinkStub },
        plugins: [pinia],
        provide: {
          [routeLocationKey as symbol]: reactive({ path: '/dashboard/links', meta: {}, query: {}, hash: '' }),
        },
      },
    });

    await flushPromises();

    expect(mockedApiRequest).toHaveBeenCalledTimes(1);
    expect(mockedApiRequest).toHaveBeenCalledWith('/api/admin/notifications?limit=5');
    expect(wrapper.get('.admin-shell').attributes('style')).toBeUndefined();
    expect(wrapper.findAllComponents(RouterLinkStub)[0].props('to')).toBe('/');
    expect(wrapper.get('.workbench-sidebar').text()).toContain('内容管理');
    expect(wrapper.get('.admin-nav').text()).toContain('NoTab 管理');
    expect(wrapper.get('.admin-nav').findAll('.nav-button').filter((item) => item.text() === '内容管理')).toHaveLength(0);
    expect(wrapper.get('.admin-nav').text()).not.toContain('新增书签');
    expect(wrapper.get('.admin-nav').text()).not.toContain('NoDesk');
    for (const child of ['导入导出', '回收站']) expect(wrapper.get('.admin-nav').text()).toContain(child);
    expect(wrapper.get('.admin-nav').text()).not.toContain('通知中心');
    expect(wrapper.get('.admin-shell').classes()).toEqual(['admin-shell']);
  });

  it('uses a dedicated platform console layout for /admin', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().user = { id: 1, username: 'nono', email: 'nono@example.test', displayName: 'NoNo', role: 'admin', isOwner: true };
    const wrapper = mount(AdminLayout, {
      props: { title: '平台概览' },
      global: {
        stubs: { RouterLink: RouterLinkStub },
        plugins: [pinia],
        provide: {
          [routeLocationKey as symbol]: reactive({ path: '/admin/users', meta: {}, query: {}, hash: '' }),
        },
      },
    });

    await flushPromises();

    expect(wrapper.get('.admin-shell').classes()).toEqual(['admin-shell']);
    expect(wrapper.get('.admin-nav').text()).toContain('用户管理');
    expect(wrapper.get('.admin-nav').text()).toContain('用户组');
    expect(wrapper.get('.admin-nav').text()).toContain('VIP 与方案');
    expect(wrapper.get('.admin-nav').text()).not.toContain('注册管理');
    expect(wrapper.get('.admin-nav').text()).not.toContain('登录策略');
    expect(wrapper.get('.admin-nav').text()).not.toContain('审计日志');
    expect(wrapper.find('[data-testid="switch-to-personal"]').exists()).toBe(true);
  });
});
