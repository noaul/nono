import { describe, expect, it } from 'vitest';
import { requiresDocumentNavigation, resolveInternalRedirect } from '@/utils/redirect';

describe('login redirect', () => {
  it('returns to an internal application path after login', () => {
    expect(resolveInternalRedirect('/dashboard/links', '/dashboard')).toBe('/dashboard/links');
    expect(resolveInternalRedirect('/admin/users?status=active', '/dashboard')).toBe('/admin/users?status=active');
  });

  it('rejects external and protocol-relative redirects', () => {
    expect(resolveInternalRedirect('https://example.com', '/dashboard')).toBe('/dashboard');
    expect(resolveInternalRedirect('//example.com', '/dashboard')).toBe('/dashboard');
    expect(resolveInternalRedirect('/\\example.com', '/dashboard')).toBe('/dashboard');
  });

  it('uses a document navigation for applications mounted outside the Vue router', () => {
    expect(requiresDocumentNavigation('/nodesk')).toBe(true);
    expect(requiresDocumentNavigation('/nodesk/')).toBe(true);
    expect(requiresDocumentNavigation('/dashboard/account')).toBe(false);
    expect(requiresDocumentNavigation('/admin/users')).toBe(false);
  });
});
