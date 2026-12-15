import React, { useEffect, useMemo, useCallback, useRef, useState } from 'react';
import { AppShell } from './components/AppShell';
import { DebugModeIndicator } from './components/DebugModeIndicator';
import { BackToTop } from './components/BackToTop';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useAppStore } from './store/useAppStore';
import { copy } from './i18n';
import { logger } from './services/logger';
import { backend } from './services/backendAdapter';
import { restoreServerManagedToken, syncFromBackend, startAutoSync, stopAutoSync } from './services/autoSync';
import { getStorageScope, setStorageScope } from './services/storageScope';
import { applyColorMode, watchColorMode } from './utils/colorMode';
import { htmlLang, watchLocale } from './utils/locale';
import { nostarReturnPath, parseDeepLink, stripDeepLinkParams } from './utils/deepLink';

const GitHubConnectScreen = React.lazy(() => import('./components/GitHubConnectScreen').then((module) => ({ default: module.GitHubConnectScreen })));
const RepositoriesView = React.lazy(() => import('./views/RepositoriesView'));
const GistView = React.lazy(() => import('./components/GistView').then((module) => ({ default: module.GistView })));
const ReleaseTimeline = React.lazy(() => import('./components/ReleaseTimeline').then((module) => ({ default: module.ReleaseTimeline })));
const ForkTimeline = React.lazy(() => import('./components/ForkTimeline').then((module) => ({ default: module.ForkTimeline })));
const DiscoveryView = React.lazy(() => import('./components/DiscoveryView').then((module) => ({ default: module.DiscoveryView })));
const SettingsPanel = React.lazy(() => import('./components/SettingsPanel').then((module) => ({ default: module.SettingsPanel })));

function ViewFallback() {
  return (
    <div className="flex min-h-[520px] items-center justify-center" aria-label="Loading view">
      <div className="h-7 w-7 animate-spin rounded-full border-2 border-gray-300 border-t-brand-indigo dark:border-gray-700 dark:border-t-brand-indigo" />
    </div>
  );
}

function App() {
  const [nonoSession, setNonoSession] = useState<'loading' | 'authenticated' | 'redirecting' | 'error'>('loading');
  // The connect screen waits until we know whether the server already holds the GitHub token.
  const [tokenRestoreDone, setTokenRestoreDone] = useState(false);
  const {
    isAuthenticated,
    currentView,
    selectedCategory,
    theme,
    displayPreferences,
    language,
    hasHydrated,
    searchResults,
    searchFilters,
    repositories,
    setSelectedCategory,
  } = useAppStore();

  useEffect(() => {
    document.documentElement.dataset.nostarFont = displayPreferences.fontSize;
    document.documentElement.dataset.nostarReducedMotion = String(displayPreferences.reducedMotion);
    return () => { delete document.documentElement.dataset.nostarFont; delete document.documentElement.dataset.nostarReducedMotion; };
  }, [displayPreferences.fontSize, displayPreferences.reducedMotion]);

  useEffect(() => {
    let cancelled = false;

    const loadSession = async () => {
      try {
        const response = await fetch('/api/auth/session', { credentials: 'same-origin' });
        if (!response.ok) throw new Error(`Session request failed: ${response.status}`);
        const payload = await response.json() as { data?: { authenticated?: boolean; user?: { id?: number } } };
        if (cancelled) return;
        if (payload.data?.authenticated) {
          const userId = payload.data.user?.id;
          if (userId && getStorageScope() !== String(userId)) {
            if (setStorageScope(userId)) {
              window.location.reload();
              return;
            }
            useAppStore.getState().logout();
          }
          setNonoSession('authenticated');
          return;
        }
        setNonoSession('redirecting');
        window.location.replace(`/login?next=${encodeURIComponent(nostarReturnPath(window.location.search))}`);
      } catch (error) {
        logger.error('app', 'Failed to load NoNo session', error);
        if (!cancelled) setNonoSession('error');
      }
    };

    loadSession();
    return () => {
      cancelled = true;
    };
  }, []);

  // Restore persisted frontend debug level at startup so capture is active
  // app-wide, not only after DiagnosticLogsPanel mounts.
  useEffect(() => {
    if (sessionStorage.getItem('gsm:frontend-debug') === 'true') {
      logger.setLevel('debug');
    }
  }, []);

  // Colour mode and language are shared with the other NoNo apps (`nono:color-mode`,
  // `nono:locale`). The store mirrors them; these effects apply them and follow outside changes.
  useEffect(() => {
    applyColorMode(theme);
  }, [theme]);

  useEffect(() => watchColorMode((mode) => useAppStore.setState({ theme: mode })), []);

  useEffect(() => {
    document.documentElement.lang = htmlLang(language);
  }, [language]);

  useEffect(() => watchLocale((locale) => useAppStore.setState({ language: locale })), []);

  // Links like `?view=releases&show=unread` apply once, after the session is confirmed and the
  // persisted store has loaded (earlier writes would be overwritten by rehydration). The consumed
  // parameters are then removed so refreshing or switching views by hand is not overridden again.
  const deepLinkHandled = useRef(false);
  useEffect(() => {
    if (nonoSession !== 'authenticated' || !hasHydrated || deepLinkHandled.current) return;
    deepLinkHandled.current = true;
    const link = parseDeepLink(window.location.search);
    if (link) {
      const state = useAppStore.getState();
      if (state.currentView !== link.view) state.setCurrentView(link.view);
      if (link.releaseShowMode && state.releaseShowMode !== link.releaseShowMode) {
        state.setReleaseShowMode(link.releaseShowMode);
      }
    }
    const cleanPath = stripDeepLinkParams(window.location.href);
    if (cleanPath !== null) window.history.replaceState(window.history.state, '', cleanPath);
  }, [nonoSession, hasHydrated]);

  useEffect(() => {
    if (nonoSession !== 'authenticated' || !hasHydrated) return;
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;

    const initBackend = async () => {
      try {
        await backend.init();
        if (backend.isAvailable && !cancelled) {
          await restoreServerManagedToken();
          if (cancelled) return;
          setTokenRestoreDone(true);
          await syncFromBackend();
          if (!cancelled) {
            unsubscribe = startAutoSync();
          }
        }
      } catch (err) {
        logger.errorFromError('app', 'Failed to initialize backend', err);
      } finally {
        if (!cancelled) setTokenRestoreDone(true);
      }
    };

    initBackend();

    return () => {
      cancelled = true;
      if (unsubscribe) {
        stopAutoSync(unsubscribe);
      }
    };
  }, [nonoSession, hasHydrated]);

  const handleCategorySelect = useCallback((category: string) => {
    // 相似仓库视图下点击分类 = 离开相似视图并切换到该分类，避免交互歧义
    if (useAppStore.getState().similarView?.active) {
      useAppStore.getState().exitSimilarView();
    }
    setSelectedCategory(category);
  }, [setSelectedCategory]);

  const currentViewContent = useMemo(() => {
    switch (currentView) {
      case 'repositories':
        return (
          <RepositoriesView
            repositories={repositories}
            searchResults={searchResults}
            searchFilters={searchFilters}
            selectedCategory={selectedCategory}
            onCategorySelect={handleCategorySelect}
          />
        );
      case 'gists':
        return <GistView />;
      case 'releases':
        return <ReleaseTimeline />;
      case 'forks':
        return <ForkTimeline />;
      case 'subscription':
        // Nested inside AppShell, whose topbar owns the page h1.
        return (
          <ErrorBoundary headingLevel="h2">
            <DiscoveryView />
          </ErrorBoundary>
        );
      case 'settings':
        return <SettingsPanel />;
      default:
        return null;
    }
  }, [currentView, repositories, searchResults, searchFilters, selectedCategory, handleCategorySelect]);

  if (nonoSession === 'error') {
    return (
      <div className="min-h-screen bg-light-bg dark:bg-marketing-black flex items-center justify-center p-6">
        <button
          type="button"
          className="rounded-lg bg-brand-indigo px-4 py-2 font-medium text-white"
          onClick={() => window.location.reload()}
        >
          {copy('重新连接', 'Reconnect')}
        </button>
      </div>
    );
  }

  // Wait for both the NoNo session and the local NoStar store before rendering private data.
  if (nonoSession !== 'authenticated' || !hasHydrated || (!isAuthenticated && !tokenRestoreDone)) {
    return (
      <div className="min-h-screen bg-light-bg dark:bg-marketing-black flex items-center justify-center">
        <div className="text-gray-900 dark:text-text-primary text-lg font-medium animate-pulse">
          Loading...
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <React.Suspense fallback={<ViewFallback />}>
        <GitHubConnectScreen />
      </React.Suspense>
    );
  }

  return (
    <AppShell>
      <React.Suspense fallback={<ViewFallback />}>
        {currentViewContent}
      </React.Suspense>
      <BackToTop />
      <DebugModeIndicator />
    </AppShell>
  );
}

export default App;
