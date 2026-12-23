import { mount, RouterLinkStub } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SortableList from '../src/components/admin/SortableList.vue';
import LinksView from '../src/views/admin/LinksView.vue';
import { createMemoryHistory, createRouter } from 'vue-router';

const apiRequest = vi.fn();
const toasts = vi.hoisted(() => ({ notifySuccess: vi.fn(), notifyError: vi.fn(), notifyInfo: vi.fn() }));

vi.mock('@/api/client', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  jsonBody: (value: unknown) => JSON.stringify(value),
}));

const confirmAction = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('@/composables/useConfirm', () => ({
  useConfirm: () => ({ confirm: confirmAction }),
}));

vi.mock('@/composables/useToasts', () => toasts);

function mountLinksView(props: { mode?: 'create' | 'manage' } = {}) {
  return mount(LinksView, {
    props,
    global: {
      stubs: {
        AdminLayout: { template: '<main><slot /></main>', props: ['title'] },
        RouterLink: RouterLinkStub,
      },
    },
  });
}

async function settle(wrapper: ReturnType<typeof mountLinksView>) {
  await vi.dynamicImportSettled();
  await wrapper.vm.$nextTick();
}

describe('LinksView admin workflow', () => {
  beforeEach(() => {
    apiRequest.mockReset();
  });

  it('filters by tag across folders and edits a bookmark’s tags inline', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'GitHub', url: 'https://github.com/', sortOrder: 100, tags: ['dev'] },
        { id: 11, folderId: 1, name: 'MDN', url: 'https://developer.mozilla.org/', sortOrder: 90 },
        { id: 12, folderId: 2, name: 'Vue', url: 'https://vuejs.org/', sortOrder: 80, tags: ['dev', 'frontend'] },
      ]);
    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.get('[data-testid="tag-filter-dev"]').text()).toContain('2');
    await wrapper.get('[data-testid="tag-filter-dev"]').trigger('click');
    expect(wrapper.text()).toContain('Vue');
    expect(wrapper.text()).toContain('GitHub');
    expect(wrapper.find('[data-testid="link-name-11"]').exists()).toBe(false);

    apiRequest.mockResolvedValueOnce({ id: 10, folderId: 1, name: 'GitHub', url: 'https://github.com/', sortOrder: 100, tags: ['dev', 'git'] });
    await wrapper.get('[data-testid="edit-link-10"]').trigger('click');
    await wrapper.get('[data-testid="inline-link-tags-10"]').setValue('dev，git');
    await wrapper.get('[data-testid="save-inline-link-10"]').trigger('click');
    await settle(wrapper);

    expect(JSON.parse(apiRequest.mock.calls.at(-1)![1].body).tags).toEqual(['dev', 'git']);
    expect(wrapper.find('[data-testid="tag-filter-git"]').exists()).toBe(true);
  });

  it('shows the active folder and searches across every folder', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 },
        { id: 11, folderId: 1, name: 'MDN', url: 'https://developer.mozilla.org/', description: 'Web docs', sortOrder: 90 },
        { id: 12, folderId: 2, name: 'Vue', url: 'https://vuejs.org/', sortOrder: 80 },
      ]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.text()).toContain('GitHub');
    expect(wrapper.text()).toContain('MDN');
    expect(wrapper.text()).not.toContain('Vue');

    vi.useFakeTimers();
    apiRequest.mockResolvedValueOnce({ items: [{ id: 12 }, { id: 11 }] });
    await wrapper.get('[data-testid="link-search"]').setValue('docs');
    // Local filter first, across folders.
    expect(wrapper.text()).not.toContain('GitHub');
    expect(wrapper.text()).toContain('MDN');

    await vi.advanceTimersByTimeAsync(250);
    await wrapper.vm.$nextTick();
    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/search?q=docs&limit=100');
    const names = wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text());
    expect(names).toEqual(['Vue', 'MDN']);
    vi.useRealTimers();
  });

  it('removes a deleted link from local state without reloading every list', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: '工具', sortOrder: 100 }])
      .mockResolvedValueOnce([{ id: 10, folderId: 1, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 }])
      .mockResolvedValueOnce({ ok: true });

    const wrapper = mountLinksView();
    await settle(wrapper);

    await wrapper.get('[data-testid="delete-link-10"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenCalledTimes(3);
    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/10', { method: 'DELETE' });
    expect(wrapper.text()).not.toContain('GitHub');
  });

  it('removes the redundant bulk move controls', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: 'Inbox', sortOrder: 100 },
        { id: 2, userId: 1, name: 'Archive', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'One', url: 'https://one.example/', sortOrder: 100 },
        { id: 11, folderId: 1, name: 'Two', url: 'https://two.example/', sortOrder: 90 },
      ]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.find('[data-testid="bulk-folder"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="bulk-move"]').exists()).toBe(false);
  });

  it('keeps search and list tools inside the batch action bar', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Inbox', sortOrder: 100 }])
      .mockResolvedValueOnce([{ id: 10, folderId: 1, name: 'One', url: 'https://one.example/', sortOrder: 100 }]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    const bulkBar = wrapper.get('.bulk-action-bar');
    expect(bulkBar.find('[data-testid="start-link-sort"]').exists()).toBe(true);
    expect(bulkBar.find('[data-testid="load-duplicates"]').exists()).toBe(true);
    expect(bulkBar.find('[data-testid="link-search"]').exists()).toBe(true);
    expect(wrapper.get('.admin-section-head').find('.toolbar').exists()).toBe(false);
  });

  it('edits the active folder above bookmark operations', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, icon: 'folder', description: '旧提示', passwordHint: '旧说明', sortOrder: 90 },
        { id: 3, userId: 1, name: '生活', parentId: null, sortOrder: 80 },
      ])
      .mockResolvedValueOnce([{ id: 10, folderId: 2, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 }])
      .mockResolvedValueOnce({ id: 2, userId: 1, name: '工程', parentId: 3, visibility: 'public', icon: 'rocket', description: '工程资料', passwordHint: '仅限工作', sortOrder: 90 });

    const wrapper = mountLinksView();
    await settle(wrapper);

    const folderManager = wrapper.get('[data-testid="folder-management"]');
    const bookmarkTools = wrapper.get('#bookmark-tools');
    expect(folderManager.element.compareDocumentPosition(bookmarkTools.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(wrapper.find('.folder-management-head').exists()).toBe(false);
    expect(wrapper.get('[data-testid="create-folder"]').element.compareDocumentPosition(folderManager.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(folderManager.get('[data-testid="active-folder-name"]').classes()).toContain('folder-summary-name');

    await folderManager.get('[data-testid="edit-active-folder"]').trigger('click');
    await folderManager.get('[data-testid="folder-editor-name"]').setValue('工程');
    await folderManager.get('[data-testid="folder-editor-category"]').setValue('3');
    await folderManager.get('[data-testid="folder-editor-visibility"]').setValue('public');
    await folderManager.get('[data-testid="folder-editor-hint"]').setValue('仅限工作');
    await folderManager.get('[data-testid="folder-editor-description"]').setValue('工程资料');
    await folderManager.get('[data-testid="save-folder-editor"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/folders/2', {
      method: 'PUT',
      body: JSON.stringify({
        parentId: 3,
        visibility: 'public',
        name: '工程',
        icon: 'folder',
        description: '工程资料',
        passwordHint: '仅限工作',
      }),
    });
    expect(wrapper.get('[data-testid="link-category-3"]').attributes('aria-pressed')).toBe('true');
    expect(wrapper.get('[data-testid="active-folder-name"]').text()).toBe('工程');
    expect(wrapper.get('[data-testid="active-folder-visibility"]').text()).toBe('公开');
  });

  it('creates and deletes folders without leaving bookmark management', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, sortOrder: 90 },
      ])
      .mockResolvedValueOnce([{ id: 10, folderId: 2, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 }])
      .mockResolvedValueOnce({ id: 3, userId: 1, name: '资料', parentId: 1, icon: '', description: '', passwordHint: '', sortOrder: 80 })
      .mockResolvedValueOnce({ ok: true });

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.findAll('.admin-tab').map((tab) => tab.text())).toEqual(['NoTab 管理', '文件夹及书签管理', '导入导出', '回收站']);
    await wrapper.get('[data-testid="create-folder"]').trigger('click');
    await wrapper.get('[data-testid="folder-editor-name"]').setValue('资料');
    await wrapper.get('[data-testid="save-folder-editor"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/folders', {
      method: 'POST',
      body: JSON.stringify({
        parentId: 1,
        visibility: 'inherited',
        name: '资料',
        icon: '',
        description: '',
        passwordHint: '',
      }),
    });
    expect(wrapper.get('[data-testid="active-folder-name"]').text()).toBe('资料');

    await wrapper.get('[data-testid="delete-active-folder"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/folders/3', { method: 'DELETE' });
    expect(wrapper.find('[data-testid="sortable-folder-pill-3"]').exists()).toBe(false);
  });

  it('saves folder order by dragging the pills in the folder row', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, sortOrder: 90 },
        { id: 3, userId: 1, name: '设计', parentId: 1, sortOrder: 80 },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce({ ok: true });

    const wrapper = mountLinksView();
    await settle(wrapper);

    const sorter = wrapper.getComponent({ name: 'SortableFolderPills' });
    expect(wrapper.findAll('[data-testid^="sortable-folder-pill-"]').map((pill) => pill.attributes('data-testid'))).toEqual([
      'sortable-folder-pill-2',
      'sortable-folder-pill-3',
    ]);

    sorter.vm.$emit('reorder', [3, 2]);
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/folders/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids: [3, 2] }),
    });
    expect(wrapper.findAll('[data-testid^="sortable-folder-pill-"]').map((pill) => pill.attributes('data-testid'))).toEqual([
      'sortable-folder-pill-3',
      'sortable-folder-pill-2',
    ]);
  });

  it('sorts only direct child folders while keeping nested folders selectable', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, sortOrder: 90 },
        { id: 3, userId: 1, name: '前端', parentId: 2, sortOrder: 80 },
        { id: 4, userId: 1, name: '设计', parentId: 1, sortOrder: 70 },
      ])
      .mockResolvedValueOnce([]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.findAll('[data-testid^="sortable-folder-pill-"]').map((pill) => pill.attributes('data-testid'))).toEqual([
      'sortable-folder-pill-2',
      'sortable-folder-pill-4',
    ]);
    expect(wrapper.get('[data-testid="nested-folder-pill-3"]').text()).toContain('前端');

    await wrapper.get('[data-testid="nested-folder-pill-3"]').trigger('click');
    expect(wrapper.get('[data-testid="nested-folder-pill-3"]').attributes('aria-pressed')).toBe('true');
    expect(wrapper.get('[data-testid="active-folder-name"]').text()).toBe('前端');
  });

  it('supports keyboard folder reordering and exposes the root selection state', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, sortOrder: 90 },
        { id: 3, userId: 1, name: '设计', parentId: 1, sortOrder: 80 },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce({ ok: true });

    const wrapper = mountLinksView();
    await settle(wrapper);

    const rootPill = wrapper.get('[data-testid="root-folder-pill"]');
    expect(rootPill.attributes('aria-pressed')).toBe('false');
    expect(wrapper.get('[data-testid="sortable-folder-pill-2"]').attributes('aria-keyshortcuts')).toBe('Alt+ArrowLeft Alt+ArrowRight');

    await wrapper.get('[data-testid="sortable-folder-pill-2"]').trigger('keydown', { altKey: true, key: 'ArrowRight' });
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/folders/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids: [3, 2] }),
    });

    await rootPill.trigger('click');
    expect(wrapper.get('[data-testid="root-folder-pill"]').attributes('aria-pressed')).toBe('true');
  });

  it('filters bookmarks by category then folder and saves inline changes', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, sortOrder: 90 },
        { id: 3, userId: 1, name: '生活', parentId: null, sortOrder: 80 },
        { id: 4, userId: 1, name: '旅行', parentId: 3, sortOrder: 70 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 2, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 },
        { id: 11, folderId: 4, name: 'Maps', url: 'https://maps.example/', sortOrder: 90 },
      ])
      .mockResolvedValueOnce({ id: 10, folderId: 4, name: 'GitHub Home', url: 'https://github.com/home', sortOrder: 100 });

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.get('[data-testid="link-category-1"]').attributes('aria-pressed')).toBe('true');
    expect(wrapper.text()).toContain('GitHub');
    expect(wrapper.text()).not.toContain('Maps');

    await wrapper.get('[data-testid="edit-link-10"]').trigger('click');
    await wrapper.get('[data-testid="inline-link-name-10"]').setValue('GitHub Home');
    await wrapper.get('[data-testid="inline-link-url-10"]').setValue('https://github.com/home');
    await wrapper.get('[data-testid="inline-link-category-10"]').setValue('3');
    await wrapper.get('[data-testid="inline-link-folder-10"]').setValue('4');
    await wrapper.get('[data-testid="save-inline-link-10"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/10', {
      method: 'PUT',
      body: JSON.stringify({
        name: 'GitHub Home',
        url: 'https://github.com/home',
        folderId: 4,
        tags: [],
      }),
    });

    await wrapper.get('[data-testid="link-category-3"]').trigger('click');
    expect(wrapper.text()).toContain('GitHub Home');
    expect(wrapper.text()).toContain('Maps');
  });

  it('edits folder and notab only after entering edit mode', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, sortOrder: 90 },
        { id: 3, userId: 1, name: '设计', parentId: 1, sortOrder: 80 },
        { id: 4, userId: 1, name: '生活', parentId: null, sortOrder: 70 },
        { id: 5, userId: 1, name: '旅行', parentId: 4, sortOrder: 60 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 2, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 },
        { id: 11, folderId: 2, name: 'MDN', url: 'https://developer.mozilla.org/', sortOrder: 90 },
      ]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.get('.bookmark-table .admin-table-head').text()).toContain('文件夹NoTab状态');
    expect(wrapper.find('[data-testid="link-folder-10"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="link-notab-10"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="link-name-10"]').element.tagName).toBe('SPAN');
    await wrapper.get('[data-testid="edit-link-10"]').trigger('click');
    expect(wrapper.get('[data-testid="inline-link-folder-10"]').element).toBeInstanceOf(HTMLSelectElement);
    expect(wrapper.get('[data-testid="inline-link-category-10"]').element).toBeInstanceOf(HTMLSelectElement);
  });

  it('creates a bookmark from the add row after choosing NoTab and folder', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, sortOrder: 90 },
        { id: 3, userId: 1, name: '生活', parentId: null, sortOrder: 80 },
        { id: 4, userId: 1, name: '旅行', parentId: 3, sortOrder: 70 },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce({ id: 20, folderId: 4, name: 'Maps', url: 'https://maps.example/', description: '', icon: '', sortOrder: -10 });

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.text()).not.toContain('书签导入导出');
    expect(wrapper.find('[data-testid="preview-bookmarks"]').exists()).toBe(false);
    await wrapper.get('[data-testid="add-link-row"]').trigger('click');
    await wrapper.get('[data-testid="new-link-category"]').setValue('3');
    expect(wrapper.get('[data-testid="new-link-folder"]').findAll('option').map((option) => option.text())).toEqual(['生活', '旅行']);
    await wrapper.get('[data-testid="new-link-folder"]').setValue('4');
    await wrapper.get('[data-testid="new-link-name"]').setValue('Maps');
    await wrapper.get('[data-testid="new-link-url"]').setValue('https://maps.example/');
    await wrapper.get('[data-testid="save-new-link"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links', {
      method: 'POST',
      body: JSON.stringify({
        folderId: 4,
        name: 'Maps',
        url: 'https://maps.example/',
        icon: '',
        description: '',
      }),
    });
    expect(wrapper.get('[data-testid="link-row-20"]').text()).toContain('Maps');
  });

  it('points at the existing bookmark instead of adding a duplicate row', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工作', parentId: null, sortOrder: 100 },
        { id: 2, userId: 1, name: '开发', parentId: 1, sortOrder: 90 },
      ])
      .mockResolvedValueOnce([{ id: 20, folderId: 2, name: 'Maps', url: 'https://maps.example/', description: '', icon: '', sortOrder: 10 }])
      .mockResolvedValueOnce({ id: 20, folderId: 2, name: 'Maps', url: 'https://maps.example/', description: '', icon: '', sortOrder: 10, existing: true });
    toasts.notifySuccess.mockClear();
    toasts.notifyInfo.mockClear();

    const wrapper = mountLinksView();
    await settle(wrapper);
    await wrapper.get('[data-testid="add-link-row"]').trigger('click');
    await wrapper.get('[data-testid="new-link-name"]').setValue('Maps again');
    await wrapper.get('[data-testid="new-link-url"]').setValue('https://maps.example/');
    await wrapper.get('[data-testid="save-new-link"]').trigger('click');
    await settle(wrapper);

    expect(wrapper.findAll('[data-testid="link-row-20"]')).toHaveLength(1);
    expect(toasts.notifySuccess).not.toHaveBeenCalled();
    expect(toasts.notifyInfo).toHaveBeenCalledWith(expect.stringContaining('Maps'));
  });

  it('selects all visible bookmarks for batch deletion', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Inbox', sortOrder: 100 }])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'One', url: 'https://one.example/', sortOrder: 100 },
        { id: 11, folderId: 1, name: 'Two', url: 'https://two.example/', sortOrder: 90 },
      ])
      .mockResolvedValueOnce({ deleted: 2 });

    const wrapper = mountLinksView();
    await settle(wrapper);
    await wrapper.get('[data-testid="select-all-links"]').trigger('click');
    expect(wrapper.text()).toContain('已选择 2 个书签');
    await wrapper.get('[data-testid="bulk-delete"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids: [10, 11] }),
    });
    expect(wrapper.text()).not.toContain('One');
    expect(wrapper.text()).not.toContain('Two');
  });

  it('cancels batch deletion if a pending response hides a selected bookmark during confirmation', async () => {
    let approve!: (confirmed: boolean) => void;
    confirmAction.mockReturnValueOnce(new Promise<boolean>(resolve => { approve = resolve; }));
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Inbox', sortOrder: 100 }])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'Docs A', url: 'https://a.example/', sortOrder: 100 },
        { id: 11, folderId: 1, name: 'Docs B', url: 'https://b.example/', sortOrder: 90 },
      ])
      .mockResolvedValueOnce({ items: [{ id: 11 }] });
    const wrapper = mountLinksView();
    await settle(wrapper);
    vi.useFakeTimers();
    try {
      await wrapper.get('[data-testid="link-search"]').setValue('docs');
      await wrapper.get('[data-testid="select-all-links"]').trigger('click');
      await wrapper.get('[data-testid="bulk-delete"]').trigger('click');
      await vi.advanceTimersByTimeAsync(250);
      expect(wrapper.find('[data-testid="link-row-10"]').exists()).toBe(false);
      approve(true);
      await wrapper.vm.$nextTick();
      expect(apiRequest).toHaveBeenCalledTimes(3);
      expect(wrapper.find('[data-testid="link-row-11"]').exists()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads and displays duplicate link groups', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Tools', sortOrder: 100 }])
      .mockResolvedValueOnce([{ id: 10, folderId: 1, name: 'GitHub A', url: 'https://github.com/', sortOrder: 100 }])
      .mockResolvedValueOnce({
        groups: [
          {
            url: 'https://github.com/',
            links: [
              { id: 10, folderId: 1, name: 'GitHub A', url: 'https://github.com/', sortOrder: 100 },
              { id: 11, folderId: 1, name: 'GitHub B', url: 'https://github.com/', sortOrder: 90 },
            ],
          },
        ],
      });

    const wrapper = mountLinksView();
    await settle(wrapper);
    await wrapper.get('[data-testid="load-duplicates"]').trigger('click');
    await settle(wrapper);

    expect(wrapper.text()).toContain('重复链接');
    expect(wrapper.text()).toContain('GitHub B');
  });

  it('checks selected link health and writes the result into the status column', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Tools', sortOrder: 100 }])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'OK', url: 'https://ok.example/', sortOrder: 100 },
        { id: 11, folderId: 1, name: 'Broken', url: 'https://broken.example/', sortOrder: 90 },
      ])
      .mockResolvedValueOnce({
        summary: { total: 1, ok: 0, broken: 1, timeout: 0, invalid: 0 },
        results: [{ id: 11, name: 'Broken', url: 'https://broken.example/', status: 'broken', statusCode: 404, checkedAt: '2026-06-04T10:00:00.000Z' }],
      });

    const wrapper = mountLinksView();
    await settle(wrapper);
    await wrapper.get('[data-testid="select-link-11"]').setValue(true);
    await wrapper.get('[data-testid="check-link-health"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/health-check', expect.objectContaining({ method: 'POST' }));
    expect(wrapper.get('[data-testid="link-health-11"]').text()).toContain('异常');
    expect(wrapper.get('[data-testid="link-health-11"]').attributes('title')).toContain('404');
    expect(wrapper.find('.health-check-panel').exists()).toBe(false);
  });

  it('restores persisted link health after the page reloads', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Tools', sortOrder: 100 }])
      .mockResolvedValueOnce([{
        id: 10,
        folderId: 1,
        name: 'Broken',
        url: 'https://broken.example/',
        sortOrder: 100,
        healthStatus: 'broken',
        healthStatusCode: 503,
        healthReason: 'Service unavailable',
        healthCheckedAt: '2026-07-18T08:00:00.000Z',
      }]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.get('[data-testid="link-health-10"]').text()).toContain('异常');
    expect(wrapper.get('[data-testid="link-health-10"]').attributes('title')).toContain('503');
    expect(wrapper.get('[data-testid="link-health-10"]').attributes('title')).toContain('Service unavailable');
    expect(wrapper.find('.health-check-panel').exists()).toBe(false);
  });

  it('shows an explicit unchecked state in the health column', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Tools', sortOrder: 100 }])
      .mockResolvedValueOnce([{
        id: 10,
        folderId: 1,
        name: 'Unchecked',
        url: 'https://unchecked.example/',
        sortOrder: 100,
      }]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    expect(wrapper.get('[data-testid="link-health-10"]').text()).toBe('未检测');
  });

  it('uses drag handles and saves bookmark ordering only once', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Tools', sortOrder: 100 }])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'First', url: 'https://first.example/', sortOrder: 100 },
        { id: 11, folderId: 1, name: 'Second', url: 'https://second.example/', sortOrder: 90 },
      ])
      .mockResolvedValueOnce({ ok: true });

    const wrapper = mountLinksView();
    await settle(wrapper);
    await wrapper.get('[data-testid="start-link-sort"]').trigger('click');
    const sortable = wrapper.findComponent(SortableList);
    expect(sortable.attributes('item-ids')).toBeUndefined();

    sortable.vm.$emit('reorder', [11, 10]);
    sortable.vm.$emit('reorder', [10, 11]);
    sortable.vm.$emit('reorder', [11, 10]);
    await wrapper.vm.$nextTick();

    expect(apiRequest).toHaveBeenCalledTimes(2);
    expect(wrapper.get('[data-testid="link-row-11"]').find('.drag-handle').exists()).toBe(true);
    expect(wrapper.get('[data-testid="link-search"]').attributes('disabled')).toBeDefined();

    await wrapper.get('[data-testid="save-link-sort"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenCalledTimes(3);
    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids: [11, 10] }),
    });
  });

  it('ignores repeated bookmark save clicks while a reorder request is pending', async () => {
    let resolveSave: (value: unknown) => void = () => {};
    const pendingSave = new Promise((resolve) => {
      resolveSave = resolve;
    });
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Tools', sortOrder: 100 }])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'First', url: 'https://first.example/', sortOrder: 100 },
        { id: 11, folderId: 1, name: 'Second', url: 'https://second.example/', sortOrder: 90 },
      ])
      .mockReturnValueOnce(pendingSave);

    const wrapper = mountLinksView();
    await settle(wrapper);
    await wrapper.get('[data-testid="start-link-sort"]').trigger('click');

    const saveButton = wrapper.get('[data-testid="save-link-sort"]').element;
    saveButton.dispatchEvent(new MouseEvent('click'));
    saveButton.dispatchEvent(new MouseEvent('click'));
    await wrapper.vm.$nextTick();

    expect(apiRequest).toHaveBeenCalledTimes(3);

    resolveSave({ ok: true });
    await settle(wrapper);
  });

  it('keeps the bookmark draft order available after a save failure', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: 'Tools', sortOrder: 100 }])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'First', url: 'https://first.example/', sortOrder: 100 },
        { id: 11, folderId: 1, name: 'Second', url: 'https://second.example/', sortOrder: 90 },
      ])
      .mockRejectedValueOnce(new Error('network unavailable'));

    const wrapper = mountLinksView();
    await settle(wrapper);
    await wrapper.get('[data-testid="start-link-sort"]').trigger('click');
    wrapper.findComponent(SortableList).vm.$emit('reorder', [11, 10]);
    await wrapper.vm.$nextTick();

    await wrapper.get('[data-testid="save-link-sort"]').trigger('click');
    await settle(wrapper);

    const rows = wrapper.findAll('[data-testid^="link-row-"]');
    expect(rows.map((row) => row.attributes('data-testid'))).toEqual(['link-row-11', 'link-row-10']);
    expect(wrapper.get('[data-testid="save-link-sort"]').attributes('disabled')).toBeUndefined();
  });

  it('opens a prefilled new bookmark row from an Android share link', async () => {
    apiRequest
      .mockResolvedValueOnce([{ id: 1, userId: 1, name: '工具', sortOrder: 100 }])
      .mockResolvedValueOnce([]);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/links', component: { template: '<div />' } }] });
    await router.push('/admin/links?share_url=https%3A%2F%2Fexample.com%2Fpost&share_title=Example%20post');
    await router.isReady();
    const wrapper = mount(LinksView, {
      global: { plugins: [router], stubs: { AdminLayout: { template: '<main><slot /></main>', props: ['title'] }, RouterLink: RouterLinkStub } },
    });
    await settle(wrapper);
    await vi.waitFor(() => expect(router.currentRoute.value.query.share_url).toBeUndefined());

    expect((wrapper.get('[data-testid="new-link-url"]').element as HTMLInputElement).value).toBe('https://example.com/post');
    expect((wrapper.get('[data-testid="new-link-name"]').element as HTMLInputElement).value).toBe('Example post');
    expect(router.currentRoute.value.hash).toBe('#new-bookmark');
  });

  it('opens the bookmark named by a notification link for inline editing', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 },
        { id: 12, folderId: 2, name: 'Vue', url: 'https://vuejs.org/', sortOrder: 80 },
      ]);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/links', component: { template: '<div />' } }] });
    await router.push('/admin/links?edit=12');
    await router.isReady();
    const wrapper = mount(LinksView, {
      global: { plugins: [router], stubs: { AdminLayout: { template: '<main><slot /></main>', props: ['title'] }, RouterLink: RouterLinkStub } },
    });
    await settle(wrapper);
    await vi.waitFor(() => expect(router.currentRoute.value.query.edit).toBeUndefined());

    expect((wrapper.get('[data-testid="inline-link-name-12"]').element as HTMLInputElement).value).toBe('Vue');
  });

  it('opens enabled bookmark issues across folders and clears the deep link without dropping other parameters', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/links', component: { template: '<div />' } }] });
    await router.push('/admin/links?health=issues&from=today#bookmark-tools');
    const statuses = ['ok', 'broken', 'invalid', 'timeout', 'restricted', 'redirected', null, 'broken'];
    apiRequest
      .mockResolvedValueOnce([{ id: 1, name: 'Home', sortOrder: 100 }, { id: 2, name: 'Work', sortOrder: 90 }])
      .mockResolvedValueOnce(statuses.map((healthStatus, i) => ({
        id: i + 1, folderId: i ? 2 : 1, name: `Docs ${i}`, url: `https://docs.test/${i}`,
        sortOrder: 10 - i, healthStatus, healthCheckEnabled: i !== 7,
      })));
    const wrapper = mount(LinksView, { global: { plugins: [router] } });
    await settle(wrapper);
    const rows = () => wrapper.findAll('[data-testid^="link-name-"]').map(row => row.text());
    expect(rows()).toEqual(['Docs 1', 'Docs 2', 'Docs 3']);
    expect(apiRequest).toHaveBeenCalledTimes(2);
    await wrapper.get('[data-testid="clear-link-filters"]').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/admin/links?from=today#bookmark-tools'));
    expect(rows()).toEqual(['Docs 0']);
    await router.push('/admin/links?health=timeout');
    expect(rows()).toEqual(['Docs 3']);
    await router.push('/admin/links?health=unknown');
    expect(rows()).toEqual(['Docs 0']);
    wrapper.unmount();
  });

  it('ignores a failed check without deleting the bookmark and can resume checking it', async () => {
    const link = { id: 10, folderId: 1, name: 'Docs', url: 'https://docs.test/', sortOrder: 10, healthStatus: 'broken', healthStatusCode: 404 };
    const ignored = { ...link, healthStatus: null, healthStatusCode: null, healthCheckEnabled: false };
    apiRequest.mockResolvedValueOnce([{ id: 1, name: 'Work', sortOrder: 100 }])
      .mockResolvedValueOnce([link, { ...ignored, id: 11, url: 'http://192.168.1.1/', healthCheckUnavailable: true }])
      .mockRejectedValueOnce(new Error('Update failed'))
      .mockResolvedValueOnce(ignored)
      .mockResolvedValueOnce({ ...ignored, healthCheckEnabled: true });
    const wrapper = mountLinksView();
    await settle(wrapper);
    await wrapper.get('[data-testid="link-health-filter"]').setValue('issues');
    const toggle = () => wrapper.get('[data-testid="toggle-health-10"]');
    await toggle().trigger('click');
    await settle(wrapper);
    expect(toasts.notifyError).toHaveBeenCalledWith('Update failed');
    expect(toggle().text()).toBe('忽略');
    await toggle().trigger('click');
    await settle(wrapper);
    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/10', { method: 'PUT', body: JSON.stringify({ healthCheckEnabled: false }) });
    expect(wrapper.find('[data-testid="link-row-10"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="health-quick-broken"]').exists()).toBe(false);
    await wrapper.get('[data-testid="health-quick-ignored"]').trigger('click');
    expect(wrapper.get('[data-testid="link-health-10"]').text()).toContain('已忽略');
    expect(wrapper.get('[data-testid="check-link-health"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-testid="toggle-health-11"]').exists()).toBe(false);
    expect(toggle().text()).toBe('恢复');
    await toggle().trigger('click');
    await settle(wrapper);
    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/10', { method: 'PUT', body: JSON.stringify({ healthCheckEnabled: true }) });
    await wrapper.get('[data-testid="health-quick-unchecked"]').trigger('click');
    expect(wrapper.get('[data-testid="link-health-10"]').text()).toBe('未检测');
    expect(wrapper.find('[data-testid="toggle-health-10"]').exists()).toBe(false);
  });

  it('filters by health status across folders, distinguishes unchecked from broken, and clears back to the active folder', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'Healthy', url: 'https://ok.example/', sortOrder: 100, healthStatus: 'ok', healthStatusCode: 200 },
        { id: 11, folderId: 1, name: 'Unchecked', url: 'https://unchecked.example/', sortOrder: 90, healthStatus: null },
        { id: 12, folderId: 2, name: 'Broken Docs', url: 'https://broken.example/', sortOrder: 80, healthStatus: 'broken', healthStatusCode: 404 },
        { id: 13, folderId: 2, name: 'Slow Docs', url: 'https://slow.example/', sortOrder: 70, healthStatus: 'timeout' },
      ]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    const healthSelect = wrapper.get('[data-testid="link-health-filter"]');
    expect(healthSelect.element).toBeInstanceOf(HTMLSelectElement);
    expect(healthSelect.findAll('option').map((option) => option.attributes('value'))).toEqual([
      '',
      'issues',
      'unchecked',
      'ok',
      'redirected',
      'restricted',
      'broken',
      'timeout',
      'invalid',
      'ignored',
    ]);
    expect(wrapper.find('[data-testid="clear-link-filters"]').exists()).toBe(false);

    // Filter by broken across folders without calling remote search or health-check.
    await healthSelect.setValue('broken');
    await wrapper.vm.$nextTick();

    expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Broken Docs']);
    expect(wrapper.get('[data-testid="link-scope-summary"]').text()).toContain('跨文件夹');
    expect(wrapper.get('[data-testid="link-scope-summary"]').text()).toContain('1');
    expect(wrapper.find('[data-testid="clear-link-filters"]').exists()).toBe(true);
    expect(apiRequest).toHaveBeenCalledTimes(2);

    // Filter by unchecked matches only null/undefined healthStatus, not broken/timeout/ok.
    await healthSelect.setValue('unchecked');
    await wrapper.vm.$nextTick();

    expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Unchecked']);
    expect(wrapper.get('[data-testid="link-health-11"]').text()).toBe('未检测');
    expect(apiRequest).toHaveBeenCalledTimes(2);

    // Clear filters restores the original active folder without side-effect requests.
    await wrapper.get('[data-testid="clear-link-filters"]').trigger('click');
    await wrapper.vm.$nextTick();

    expect((healthSelect.element as HTMLSelectElement).value).toBe('');
    expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Healthy', 'Unchecked']);
    expect(wrapper.find('[data-testid="clear-link-filters"]').exists()).toBe(false);
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });

  it('sends tag and health params to remote search and omits health when set to all', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'Docs High', url: 'https://high.example/', sortOrder: 100, tags: ['work'], healthStatus: 'ok' },
        { id: 11, folderId: 2, name: 'Docs Low', url: 'https://low.example/', sortOrder: 80, tags: ['work'], healthStatus: 'broken', healthStatusCode: 500 },
        { id: 12, folderId: 2, name: 'Docs Other', url: 'https://other.example/', sortOrder: 70, tags: ['personal'], healthStatus: 'broken' },
      ]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    vi.useFakeTimers();
    try {
      apiRequest.mockResolvedValueOnce({ items: [{ id: 11 }] });
      await wrapper.get('[data-testid="tag-filter-work"]').trigger('click');
      await wrapper.get('[data-testid="link-health-filter"]').setValue('broken');
      await wrapper.get('[data-testid="link-search"]').setValue('docs');

      await vi.advanceTimersByTimeAsync(250);
      await wrapper.vm.$nextTick();

      expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/search?q=docs&limit=100&tag=work&health=broken');
      expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Docs Low']);

      // Switching health back to all ('') omits the health param.
      apiRequest.mockResolvedValueOnce({ items: [{ id: 10 }, { id: 11 }] });
      await wrapper.get('[data-testid="link-health-filter"]').setValue('');

      await vi.advanceTimersByTimeAsync(250);
      await wrapper.vm.$nextTick();

      expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/search?q=docs&limit=100&tag=work');
      expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Docs High', 'Docs Low']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores stale remote search responses after filter switches or clearing', async () => {
    let resolveFirst: (value: { items: Array<{ id: number }> }) => void = () => {};
    let resolveSecond: (value: { items: Array<{ id: number }> }) => void = () => {};
    const firstResponse = new Promise<{ items: Array<{ id: number }> }>((resolve) => {
      resolveFirst = resolve;
    });
    const secondResponse = new Promise<{ items: Array<{ id: number }> }>((resolve) => {
      resolveSecond = resolve;
    });

    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'Folder One OK', url: 'https://one.example/', sortOrder: 100, healthStatus: 'ok' },
        { id: 11, folderId: 2, name: 'Docs Broken', url: 'https://broken.example/', sortOrder: 90, healthStatus: 'broken' },
        { id: 12, folderId: 2, name: 'Docs Timeout', url: 'https://timeout.example/', sortOrder: 80, healthStatus: 'timeout' },
      ])
      .mockReturnValueOnce(firstResponse)
      .mockReturnValueOnce(secondResponse);

    const wrapper = mountLinksView();
    await settle(wrapper);

    vi.useFakeTimers();
    try {
      await wrapper.get('[data-testid="link-health-filter"]').setValue('broken');
      await wrapper.get('[data-testid="link-search"]').setValue('docs');
      await vi.advanceTimersByTimeAsync(250);

      // Rapidly switch to timeout before first response settles.
      await wrapper.get('[data-testid="link-health-filter"]').setValue('timeout');
      await vi.advanceTimersByTimeAsync(250);

      resolveSecond({ items: [{ id: 12 }] });
      await Promise.resolve();
      await wrapper.vm.$nextTick();
      expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Docs Timeout']);

      // Stale first response arrives later and must not overwrite timeout results.
      resolveFirst({ items: [{ id: 11 }] });
      await Promise.resolve();
      await wrapper.vm.$nextTick();
      expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Docs Timeout']);

      // Clearing while another request is in-flight also discards the late response.
      let resolveThird: (value: { items: Array<{ id: number }> }) => void = () => {};
      const thirdResponse = new Promise<{ items: Array<{ id: number }> }>((resolve) => {
        resolveThird = resolve;
      });
      apiRequest.mockReturnValueOnce(thirdResponse);
      await wrapper.get('[data-testid="link-search"]').setValue('broken');
      await vi.advanceTimersByTimeAsync(250);

      await wrapper.get('[data-testid="clear-link-filters"]').trigger('click');
      await wrapper.vm.$nextTick();

      resolveThird({ items: [{ id: 11 }] });
      await Promise.resolve();
      await wrapper.vm.$nextTick();

      expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Folder One OK']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to local combined filtering when remote search fails', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'Docs Good', url: 'https://good.example/', sortOrder: 100, tags: ['ops'], healthStatus: 'ok' },
        { id: 11, folderId: 2, name: 'Docs Down', url: 'https://down.example/', sortOrder: 90, tags: ['ops'], healthStatus: 'broken' },
        { id: 12, folderId: 2, name: 'Docs Other', url: 'https://other.example/', sortOrder: 80, tags: ['dev'], healthStatus: 'broken' },
      ])
      .mockRejectedValueOnce(new Error('network down'));

    const wrapper = mountLinksView();
    await settle(wrapper);

    vi.useFakeTimers();
    try {
      await wrapper.get('[data-testid="tag-filter-ops"]').trigger('click');
      await wrapper.get('[data-testid="link-health-filter"]').setValue('broken');
      await wrapper.get('[data-testid="link-search"]').setValue('docs');

      await vi.advanceTimersByTimeAsync(250);
      await Promise.resolve();
      await wrapper.vm.$nextTick();

      expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Docs Down']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('removes recovered links from filtered results after recheck and prunes hidden selections', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'Recovered Link', url: 'https://recovered.example/', sortOrder: 100, healthStatus: 'broken', healthStatusCode: 502 },
        { id: 11, folderId: 2, name: 'Still Broken', url: 'https://still-broken.example/', sortOrder: 90, healthStatus: 'broken', healthStatusCode: 404 },
      ])
      .mockResolvedValueOnce({
        summary: { total: 2, ok: 1, redirected: 0, restricted: 0, broken: 1, timeout: 0, invalid: 0 },
        results: [
          { id: 10, name: 'Recovered Link', url: 'https://recovered.example/', status: 'ok', statusCode: 200, checkedAt: '2026-12-14T10:00:00.000Z' },
          { id: 11, name: 'Still Broken', url: 'https://still-broken.example/', status: 'broken', statusCode: 404, checkedAt: '2026-12-14T10:00:00.000Z' },
        ],
      })
      .mockResolvedValueOnce({ deleted: 1 });

    const wrapper = mountLinksView();
    await settle(wrapper);

    await wrapper.get('[data-testid="link-health-filter"]').setValue('broken');
    await wrapper.get('[data-testid="select-all-links"]').trigger('click');
    expect(wrapper.text()).toContain('已选择 2 个书签');

    await wrapper.get('[data-testid="check-link-health"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenNthCalledWith(3, '/api/admin/links/health-check', {
      method: 'POST',
      body: JSON.stringify({ ids: [10, 11] }),
    });
    // Link 10 recovered to ok, so it is removed from the broken filter AND pruned from selection.
    expect(wrapper.findAll('[data-testid^="link-name-"]').map((node) => node.text())).toEqual(['Still Broken']);
    expect(wrapper.text()).toContain('已选择 1 个书签');

    await wrapper.get('[data-testid="bulk-delete"]').trigger('click');
    await settle(wrapper);

    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids: [11] }),
    });
  });

  it('excludes hidden selections on filter changes and blocks empty-ID health checks', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'Healthy One', url: 'https://one.example/', sortOrder: 100, healthStatus: 'ok' },
        { id: 11, folderId: 1, name: 'Broken One', url: 'https://broken.example/', sortOrder: 90, healthStatus: 'broken' },
      ])
      .mockResolvedValueOnce({
        summary: { total: 1, ok: 0, redirected: 0, restricted: 0, broken: 1, timeout: 0, invalid: 0 },
        results: [{ id: 11, name: 'Broken One', url: 'https://broken.example/', status: 'broken', statusCode: 404, checkedAt: '2026-12-14T10:00:00.000Z' }],
      });

    const wrapper = mountLinksView();
    await settle(wrapper);

    // Select both in folder 1, then filter to broken so link 10 becomes hidden.
    await wrapper.get('[data-testid="select-all-links"]').trigger('click');
    expect(wrapper.text()).toContain('已选择 2 个书签');

    await wrapper.get('[data-testid="link-health-filter"]').setValue('broken');
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('已选择 1 个书签');
    await wrapper.get('[data-testid="check-link-health"]').trigger('click');
    await settle(wrapper);
    expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/health-check', {
      method: 'POST',
      body: JSON.stringify({ ids: [11] }),
    });

    // Filter to a status with zero matches: show empty state and prevent any health-check call.
    await wrapper.get('[data-testid="link-health-filter"]').setValue('invalid');
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-testid="links-empty-state"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="check-link-health"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-testid="bulk-delete"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-testid="select-all-links"]').attributes('disabled')).toBeDefined();

    wrapper.get('[data-testid="check-link-health"]').element.dispatchEvent(new MouseEvent('click'));
    await settle(wrapper);
    expect(apiRequest).toHaveBeenCalledTimes(3);
  });

  it('restricts sorting to the full active folder and disables health filtering while sorting', async () => {
    apiRequest
      .mockResolvedValueOnce([
        { id: 1, userId: 1, name: '工具', sortOrder: 100 },
        { id: 2, userId: 1, name: '文档', sortOrder: 90 },
      ])
      .mockResolvedValueOnce([
        { id: 10, folderId: 1, name: 'First', url: 'https://first.example/', sortOrder: 100, healthStatus: 'ok' },
        { id: 11, folderId: 1, name: 'Second', url: 'https://second.example/', sortOrder: 90, healthStatus: 'broken' },
        { id: 12, folderId: 2, name: 'Other Broken', url: 'https://other.example/', sortOrder: 80, healthStatus: 'broken' },
      ]);

    const wrapper = mountLinksView();
    await settle(wrapper);

    await wrapper.get('[data-testid="link-health-filter"]').setValue('broken');
    await wrapper.vm.$nextTick();

    // Cannot enter sort mode while viewing a filtered cross-folder subset.
    expect(wrapper.get('[data-testid="start-link-sort"]').attributes('disabled')).toBeDefined();

    // Clearing filters re-enables sorting on the full active folder.
    await wrapper.get('[data-testid="clear-link-filters"]').trigger('click');
    await wrapper.vm.$nextTick();

    expect(wrapper.get('[data-testid="start-link-sort"]').attributes('disabled')).toBeUndefined();
    await wrapper.get('[data-testid="start-link-sort"]').trigger('click');
    await wrapper.vm.$nextTick();

    expect(wrapper.get('[data-testid="link-health-filter"]').attributes('disabled')).toBeDefined();
    expect(wrapper.findAll('[data-testid^="link-row-"]').map((row) => row.attributes('data-testid'))).toEqual([
      'link-row-10',
      'link-row-11',
    ]);
  });
});
