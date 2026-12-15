import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { Package, Bell, Search, X, RefreshCw, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, LayoutGrid, CalendarDays, ChevronDown, CheckCircle, Filter, Settings } from 'lucide-react';
import { Release } from '../types';
import { useAppStore } from '../store/useAppStore';
import { GitHubApiService } from '../services/githubApi';
import { forceSyncToBackend } from '../services/autoSync';
import { backend } from '../services/backendAdapter';
import { formatRelativeTime } from '../utils/dateTime';
import { evaluateAssetFilter, normalizeAssetFilters, normalizeMatchedLinkName } from '../utils/assetFilters';
import { findReleasesWithChangedAssets } from '../utils/releaseAssets';
import { AssetFilterManager } from './AssetFilterManager';
import { PRESET_FILTERS } from '../constants/presetFilters';
import ReleaseCard from './ReleaseCard';
import { ReleaseSourceSettingsModal } from './ReleaseSourceSettingsModal';
import { useDialog } from '../hooks/useDialog';
import {
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  CUSTOM_RELEASE_SOURCE_ID,
  getReleaseSourceLabel,
  getSourcesForReleaseRepository,
  normalizeRepoKey,
  releaseBelongsToResolvedSources,
  resolveReleaseSources,
} from '../utils/releaseSources';

export const ReleaseTimeline: React.FC = () => {
  const {
    releases,
    repositories,
    releaseSubscriptions,
    releaseSourceSettings,
    readReleases,
    githubToken,
    language,
    assetFilters,
    addReleases,
    markReleaseAsRead,
    markAllReleasesAsRead,
    batchUnsubscribeReleases,
    removeReleasesByRepoFullName,
    updateRepository,
    removeReleaseSourceRepository,
    updateReleaseSourceRepository,
    // Release Timeline View State from global store
    releaseViewMode,
    releaseSelectedFilters,
    releaseSearchQuery,
    releaseExpandedRepositories,
    releaseIsRefreshing,
    setReleaseViewMode,
    toggleReleaseSelectedFilter,
    clearReleaseSelectedFilters,
    setReleaseSearchQuery,
    toggleReleaseExpandedRepository,
    setReleaseIsRefreshing,
    includePreRelease,
    setIncludePreRelease,
    releaseShowMode,
    setReleaseShowMode,
    releaseLatestMode,
    setReleaseLatestMode,
  } = useAppStore();

  const { toast, confirm } = useDialog();

  const [lastRefreshTime, setLastRefreshTime] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(20);
  // 独立的展开状态：下载资产和更新日志分开控制（本地状态，不持久化）
  const [expandedAssets, setExpandedAssets] = useState<Set<number>>(new Set());
  const [expandedReleaseNotes, setExpandedReleaseNotes] = useState<Set<number>>(new Set());
  const [fullContentReleases, setFullContentReleases] = useState<Set<number>>(new Set());
  // 视图切换下拉菜单状态（本地UI状态）
  const [isViewDropdownOpen, setIsViewDropdownOpen] = useState(false);
  const [isLatestModeDropdownOpen, setIsLatestModeDropdownOpen] = useState(false);
  const [isReleaseSourceSettingsOpen, setIsReleaseSourceSettingsOpen] = useState(false);
  const [isMarkingAllRead, setIsMarkingAllRead] = useState(false);

  // 使用全局状态的别名，保持代码一致性
  const viewMode = releaseViewMode;
  const selectedFilters = releaseSelectedFilters;
  const searchQuery = releaseSearchQuery;
  const expandedRepositories = releaseExpandedRepositories;

  // In the unread list, releases the user reads here stay listed until the list mode changes, so a
  // card never disappears under the pointer. Reads from elsewhere (backend sync, another device)
  // drop out immediately because the list follows the live read state.
  const [acknowledgedIds, setAcknowledgedIds] = useState<Set<number>>(() => new Set());
  const acknowledgedScope = `${releaseShowMode}|${releaseLatestMode}`;
  const [acknowledgedFor, setAcknowledgedFor] = useState(acknowledgedScope);
  if (acknowledgedFor !== acknowledgedScope) {
    setAcknowledgedFor(acknowledgedScope);
    setAcknowledgedIds(new Set());
  }
  const acknowledge = useCallback((ids: Iterable<number>) => {
    setAcknowledgedIds(prev => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next.size === prev.size ? prev : next;
    });
  }, []);
  const readRelease = useCallback((releaseId: number) => {
    if (!useAppStore.getState().readReleases.has(releaseId)) acknowledge([releaseId]);
    markReleaseAsRead(releaseId);
  }, [acknowledge, markReleaseAsRead]);

  const resolvedReleaseSources = useMemo(() => resolveReleaseSources({
    repositories,
    releaseSubscriptions,
    releaseSourceSettings,
  }), [repositories, releaseSubscriptions, releaseSourceSettings]);
  const activeReleaseRepoCount = resolvedReleaseSources.repositories.length;

  // Format file size helper function
  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  const activeFilters = useMemo(() => {
    const stored = normalizeAssetFilters(assetFilters);
    // An edited preset replaces its default rules.
    const storedIds = new Set(stored.map(filter => filter.id));
    return [...stored, ...PRESET_FILTERS.filter(filter => !storedIds.has(filter.id))]
      .filter(filter => selectedFilters.includes(filter.id));
  }, [assetFilters, selectedFilters]);

  // Toggle assets expansion for a specific release
  const toggleAssets = (releaseId: number) => {
    setExpandedAssets(prev => {
      const newSet = new Set(prev);
      if (newSet.has(releaseId)) {
        newSet.delete(releaseId);
      } else {
        newSet.add(releaseId);
      }
      return newSet;
    });
    // Expanding the assets counts as reading the release.
    if (!expandedAssets.has(releaseId)) readRelease(releaseId);
  };

  // Toggle release notes expansion for a specific release
  const toggleReleaseNotes = (releaseId: number) => {
    setExpandedReleaseNotes(prev => {
      const newSet = new Set(prev);
      if (newSet.has(releaseId)) {
        newSet.delete(releaseId);
      } else {
        newSet.add(releaseId);
      }
      return newSet;
    });
    // Expanding the release notes counts as reading the release.
    if (!expandedReleaseNotes.has(releaseId)) readRelease(releaseId);
  };

  // Toggle full content view
  const toggleFullContent = (releaseId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setFullContentReleases(prev => {
      const newSet = new Set(prev);
      if (newSet.has(releaseId)) {
        newSet.delete(releaseId);
      } else {
        newSet.add(releaseId);
      }
      return newSet;
    });
  };

  const getDownloadLinks = useCallback((release: Release) => {
    const links: Array<{ name: string; url: string; size: number; downloadCount: number; isSourceCode?: boolean }> = [];
    
    if (release.assets && release.assets.length > 0) {
      release.assets.forEach(asset => {
        links.push({
          name: asset.name,
          url: asset.browser_download_url,
          size: asset.size,
          downloadCount: asset.download_count
        });
      });
    }

    if (release.zipball_url) {
      links.push({
        name: `Source code (${release.tag_name}.zip)`,
        url: release.zipball_url,
        size: 0,
        downloadCount: 0,
        isSourceCode: true
      });
    }

    if (release.tarball_url) {
      links.push({
        name: `Source code (${release.tag_name}.tar.gz)`,
        url: release.tarball_url,
        size: 0,
        downloadCount: 0,
        isSourceCode: true
      });
    }

    const bodyText = release.body || '';
    const downloadRegex = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
    let match;
    while ((match = downloadRegex.exec(bodyText)) !== null) {
      const [, name, url] = match;
      if (url.includes('/download/') || url.includes('/releases/') || 
          name.toLowerCase().includes('download') ||
          /\.(exe|dmg|deb|rpm|apk|ipa|zip|tar\.gz|msi|pkg|appimage)$/i.test(url)) {
        if (!links.some(link => link.url === url || link.name === name)) {
          links.push({ name, url, size: 0, downloadCount: 0 });
        }
      }
    }

    return links;
  }, []);

  const subscribedReleases = useMemo(() =>
    releases.filter(release =>
      releaseBelongsToResolvedSources(release, resolvedReleaseSources) &&
      (includePreRelease || !release.prerelease)
    ),
    [releases, resolvedReleaseSources, includePreRelease]
  );

  // 预计算每个 release 的下载链接和过滤后的链接
  const releasesWithLinks = useMemo(() => {
    return subscribedReleases.map(release => {
      const allLinks = getDownloadLinks(release);
      const linkNames = allLinks.map(link => normalizeMatchedLinkName(link.name.toLowerCase(), !!link.isSourceCode));
      const assetNames = (release.assets ?? []).map(asset => asset.name.toLowerCase());
      const evaluations = activeFilters.map(filter => evaluateAssetFilter(filter, release.repository.full_name, linkNames, assetNames));
      const matchedIndexes = new Set(evaluations.flatMap(result => [...result.matchedLinkIndexes]));
      const filteredLinks = selectedFilters.length > 0 ? allLinks.filter((_, index) => matchedIndexes.has(index)) : allLinks;
      return {
        release,
        allLinks,
        filteredLinks,
        hasMatchingAssets: selectedFilters.length === 0 || evaluations.some(result => result.matchesRelease)
      };
    });
  }, [subscribedReleases, getDownloadLinks, selectedFilters, activeFilters]);

  const preUnreadFilteredReleases = useMemo(() => {
    let filtered = releasesWithLinks;

    // 搜索过滤
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(({ release }) =>
        release.repository.name.toLowerCase().includes(query) ||
        release.repository.full_name.toLowerCase().includes(query) ||
        release.tag_name.toLowerCase().includes(query) ||
        (release.name || '').toLowerCase().includes(query) ||
        (release.body || '').toLowerCase().includes(query)
      );
    }

    // 资产类型过滤 - 只显示包含匹配资产的 release
    if (selectedFilters.length > 0) {
      filtered = filtered.filter(({ hasMatchingAssets }) => hasMatchingAssets);
    }

    return filtered
      .sort((a, b) =>
        new Date(b.release.published_at).getTime() - new Date(a.release.published_at).getTime()
      )
      .map(({ release, allLinks, filteredLinks }) => ({
        release,
        // 如果有过滤器，只显示匹配的资产；否则显示全部
        displayLinks: selectedFilters.length > 0 ? filteredLinks : allLinks
      }));
  }, [releasesWithLinks, searchQuery, selectedFilters]);

  // 仅最新模式过滤：每个仓库只保留最新的 release
  const latestModeReleases = useMemo(() => {
    if (releaseLatestMode !== 'latest') return preUnreadFilteredReleases;

    const repoMap = new Map<number, typeof preUnreadFilteredReleases[0]>();
    for (const item of preUnreadFilteredReleases) {
      const repoId = item.release.repository.id;
      const existing = repoMap.get(repoId);
      if (!existing || item.release.published_at > existing.release.published_at) {
        repoMap.set(repoId, item);
      }
    }
    return Array.from(repoMap.values());
  }, [preUnreadFilteredReleases, releaseLatestMode]);

  // 未读模式：当前未读，加上本次在此处读过的（见 acknowledgedIds）
  const filteredReleases = useMemo(() => {
    if (releaseShowMode === 'unread') {
      return latestModeReleases.filter(({ release }) => !readReleases.has(release.id) || acknowledgedIds.has(release.id));
    }
    return latestModeReleases;
  }, [latestModeReleases, releaseShowMode, readReleases, acknowledgedIds]);

  // All unread releases from the enabled sources, regardless of search and filters.
  const unreadCount = useMemo(() => {
    return subscribedReleases.filter(r => !readReleases.has(r.id)).length;
  }, [subscribedReleases, readReleases]);
  // Unread releases the current search, asset filters and latest-only setting still show.
  const visibleUnreadCount = useMemo(() => {
    return latestModeReleases.filter(({ release }) => !readReleases.has(release.id)).length;
  }, [latestModeReleases, readReleases]);
  const hiddenUnreadCount = unreadCount - visibleUnreadCount;
  const hasSearchOrAssetFilters = searchQuery.trim() !== '' || selectedFilters.length > 0;
  const hasActiveFilters = hasSearchOrAssetFilters || releaseLatestMode === 'latest';

  // 按仓库分组的 Release 数据
  const repositoryGroups = useMemo(() => {
    const groups = new Map<number, {
      repository: Release['repository'];
      releases: typeof filteredReleases;
      latestRelease: Release;
    }>();

    filteredReleases.forEach(({ release, displayLinks }) => {
      const repoId = release.repository.id;
      if (!groups.has(repoId)) {
        groups.set(repoId, {
          repository: release.repository,
          releases: [],
          latestRelease: release,
        });
      }
      const group = groups.get(repoId)!;
      group.releases.push({ release, displayLinks });
      // 更新最新发布
      if (new Date(release.published_at) > new Date(group.latestRelease.published_at)) {
        group.latestRelease = release;
      }
    });

    // 按最新发布时间排序仓库组
    return Array.from(groups.values()).sort((a, b) =>
      new Date(b.latestRelease.published_at).getTime() - new Date(a.latestRelease.published_at).getTime()
    );
  }, [filteredReleases]);

  // 根据视图模式计算分页
  const totalPages = viewMode === 'timeline'
    ? Math.ceil(filteredReleases.length / itemsPerPage)
    : Math.ceil(repositoryGroups.length / itemsPerPage);
  const clampedPage = Math.max(1, Math.min(currentPage, totalPages || 1));
  const startIndex = (clampedPage - 1) * itemsPerPage;
  const paginatedReleases = filteredReleases.slice(startIndex, startIndex + itemsPerPage);
  const paginatedRepositoryGroups = repositoryGroups.slice(startIndex, startIndex + itemsPerPage);

  // 同步 currentPage 状态，确保始终在有效范围内
  useEffect(() => {
    const maxPage = Math.max(totalPages, 1);
    if (currentPage < 1 || currentPage > maxPage) {
      setCurrentPage(Math.min(Math.max(currentPage, 1), maxPage));
    }
  }, [totalPages, currentPage]);



  // Filter handlers - 使用全局状态
  const handleFilterToggle = (filterId: string) => {
    toggleReleaseSelectedFilter(filterId);
    setCurrentPage(1); // Reset to first page when filtering
  };

  const handleClearFilters = () => {
    clearReleaseSelectedFilters();
    setCurrentPage(1);
  };

  const handleClearSearch = () => {
    setReleaseSearchQuery('');
    setCurrentPage(1);
  };

  // Clears the narrowing the user typed or picked; the latest-only display setting has its own chip.
  const handleClearSearchAndFilters = () => {
    setReleaseSearchQuery('');
    clearReleaseSelectedFilters();
    setCurrentPage(1);
  };

  const handleRefresh = async () => {
    if (!githubToken) {
      toast(language === 'zh' ? 'GitHub token 未找到，请重新登录。' : 'GitHub token not found. Please login again.', 'error');
      return;
    }

    const state = useAppStore.getState();
    const resolvedSources = resolveReleaseSources(state);
    const subscribedRepos = resolvedSources.repositories;

    if (resolvedSources.enabledSourceIds.length === 0) {
      toast(language === 'zh' ? '没有启用的 Release 来源。' : 'No release sources enabled.', 'error');
      return;
    }

    if (subscribedRepos.length === 0) {
      toast(language === 'zh' ? '所选来源中没有可检查的仓库。' : 'No repositories to check in the selected sources.', 'error');
      return;
    }

    setReleaseIsRefreshing(true);
    try {
      const githubApi = new GitHubApiService(githubToken);

      const { releases: newReleases, latestReleases, failedRepos } = await githubApi.getMultipleRepositoryReleases(
        subscribedRepos,
        { includePreRelease }
      );

      // Update repository sync metadata only for repos that succeeded
      const now = new Date().toISOString();
      const failedRepoIds = new Set(failedRepos.map(repo => repo.repoId));
      for (const entry of resolvedSources.entries) {
        const repo = entry.repository;
        if (failedRepoIds.has(repo.id)) {
          continue;
        }
        if (entry.sources.includes(STARRED_RELEASE_SOURCE_ID)) {
          const starredRepo = state.repositories.find(item => normalizeRepoKey(item.full_name) === normalizeRepoKey(repo.full_name));
          if (starredRepo) {
            updateRepository({
              ...starredRepo,
              has_fetched_releases: true,
              last_release_fetch_time: now,
            });
          }
        }
        if (entry.sources.includes(WATCH_CUSTOM_RELEASE_SOURCE_ID)) {
          updateReleaseSourceRepository(WATCH_CUSTOM_RELEASE_SOURCE_ID, repo.full_name, {
            has_fetched_releases: true,
            last_release_fetch_time: now,
          });
        }
        if (entry.sources.includes(CUSTOM_RELEASE_SOURCE_ID)) {
          updateReleaseSourceRepository(CUSTOM_RELEASE_SOURCE_ID, repo.full_name, {
            has_fetched_releases: true,
            last_release_fetch_time: now,
          });
        }
      }

      // Add new releases and update changed content from the fetched first page
      const existingIds = new Set(useAppStore.getState().releases.map(r => r.id));
      const actuallyNewReleases = newReleases.filter(r => !existingIds.has(r.id));
      const actuallyNewCount = actuallyNewReleases.length;
      const changedReleases = findReleasesWithChangedAssets(latestReleases, useAppStore.getState().releases);

      if (actuallyNewReleases.length > 0 || changedReleases.length > 0) {
        addReleases([...actuallyNewReleases, ...changedReleases]);
      }

      setLastRefreshTime(now);

      // Build success message with failed repos info
      let message: string;
      if (failedRepos.length > 0) {
        message = language === 'zh'
          ? `刷新完成！发现 ${actuallyNewCount} 个新Release，更新 ${changedReleases.length} 个已有Release，${failedRepos.length} 个仓库刷新失败。`
          : `Refresh completed! Found ${actuallyNewCount} new releases, updated ${changedReleases.length} existing releases, ${failedRepos.length} repos failed.`;
      } else {
        message = language === 'zh'
          ? `刷新完成！发现 ${actuallyNewCount} 个新Release，更新 ${changedReleases.length} 个已有Release。`
          : `Refresh completed! Found ${actuallyNewCount} new releases, updated ${changedReleases.length} existing releases.`;
      }

      toast(message, actuallyNewCount + changedReleases.length > 0 ? 'success' : 'info');
    } catch (error) {
      console.error('Refresh failed:', error);
      const errorMessage = language === 'zh'
        ? 'Release刷新失败，请检查网络连接。'
        : 'Release refresh failed. Please check your network connection.';
      toast(errorMessage, 'error');
    } finally {
      setReleaseIsRefreshing(false);
    }
  };

  const handleShowModeChange = (mode: 'all' | 'unread') => {
    if (mode !== releaseShowMode) setReleaseShowMode(mode);
    setCurrentPage(1);
  };

  const handleLatestModeChange = (mode: 'all' | 'latest') => {
    setReleaseLatestMode(mode);
    setCurrentPage(1);
    setIsLatestModeDropdownOpen(false);
  };

  const handleMarkAllRead = async () => {
    setIsMarkingAllRead(true);
    try {
      // Keep what was just marked on screen in the unread list, as for single reads.
      acknowledge(subscribedReleases.filter(release => !readReleases.has(release.id)).map(release => release.id));
      markAllReleasesAsRead();
      await backend.markAllReleasesAsRead();
      toast(t('已全部标记为已读', 'All marked as read'), 'success');
    } catch {
      toast(t('标记全部已读失败', 'Failed to mark all as read'), 'error');
    } finally {
      setIsMarkingAllRead(false);
    }
  };

  const handlePageChange = (page: number) => {
    setCurrentPage(Math.max(1, Math.min(page, totalPages)));
  };

  const getPageNumbers = () => {
    const delta = 2;
    const range = [];
    const rangeWithDots = [];
    const activePage = clampedPage;

    for (let i = Math.max(2, activePage - delta); i <= Math.min(totalPages - 1, activePage + delta); i++) {
      range.push(i);
    }

    if (activePage - delta > 2) {
      rangeWithDots.push(1, '...');
    } else {
      rangeWithDots.push(1);
    }

    rangeWithDots.push(...range);

    if (activePage + delta < totalPages - 1) {
      rangeWithDots.push('...', totalPages);
    } else if (totalPages > 1) {
      rangeWithDots.push(totalPages);
    }

    return rangeWithDots;
  };

  const t = useCallback((zh: string, en: string) => language === 'zh' ? zh : en, [language]);

  const isReleaseUnread = useCallback((releaseId: number) => {
    return !readReleases.has(releaseId);
  }, [readReleases]);

  const getTruncatedBody = useCallback((body: string, maxLength = 300) => {
    if (body.length <= maxLength) return body;

    const lines = body.split(/\n\n|\r\n\r\n|\n|\r\n/);
    let result = '';
    for (const line of lines) {
      if ((result + line).length > maxLength) break;
      result += (result ? '\n\n' : '') + line;
    }

    if (result.length < maxLength * 0.3) {
      let cutPoint = maxLength;
      const safeBreakpoints = ['\n', ' ', ')', ']', '`', '*', '_', '.', ',', ';', '!', '?'];

      for (let i = maxLength; i >= maxLength * 0.5; i--) {
        if (safeBreakpoints.includes(body[i])) {
          cutPoint = i + 1;
          break;
        }
      }

      const beforeCut = body.substring(0, cutPoint);
      const openBrackets = (beforeCut.match(/\[/g) || []).length - (beforeCut.match(/\]/g) || []).length;
      const openParens = (beforeCut.match(/\(/g) || []).length - (beforeCut.match(/\)/g) || []).length;
      const openBackticks = (beforeCut.match(/`/g) || []).length;

      if (openBrackets > 0 || openParens > 0) {
        const lastOpenBracket = beforeCut.lastIndexOf('[');
        const lastOpenParen = beforeCut.lastIndexOf('(');
        const validIndices = [lastOpenBracket, lastOpenParen].filter(i => i >= 0);
        if (validIndices.length > 0) {
          const minIndex = Math.min(...validIndices);
          if (minIndex > maxLength * 0.5) {
            cutPoint = minIndex;
          }
        }
      }

      if (openBackticks % 2 !== 0) {
        const lastBacktick = beforeCut.lastIndexOf('`');
        if (lastBacktick > maxLength * 0.5) {
          cutPoint = lastBacktick;
        }
      }

      result = body.substring(0, cutPoint).trimEnd();
    }

    return result + '...';
  }, []);

  const releasesTruncatedBody = useMemo(() => {
    const map = new Map<number, string>();
    paginatedReleases.forEach(({ release }) => {
      map.set(release.id, getTruncatedBody(release.body || '', 500));
    });
    paginatedRepositoryGroups.forEach(({ releases }) => {
      releases.forEach(({ release }) => {
        if (!map.has(release.id)) {
          map.set(release.id, getTruncatedBody(release.body || '', 500));
        }
      });
    });
    return map;
  }, [paginatedReleases, paginatedRepositoryGroups, getTruncatedBody]);

  const handleUnsubscribeRelease = async (repoId: number) => {
    const release = releases.find(item => item.repository.id === repoId);
    const releaseRepo = release?.repository;
    if (!releaseRepo) {
      toast(t('仓库信息不完整，无法取消订阅。', 'Repository information missing. Cannot unsubscribe.'), 'error');
      return;
    }

    const stateBeforeConfirm = useAppStore.getState();
    const repoKey = normalizeRepoKey(releaseRepo.full_name);
    const starredRepo = stateBeforeConfirm.repositories.find(item => normalizeRepoKey(item.full_name) === repoKey);
    const sourcesToRemove = getSourcesForReleaseRepository(stateBeforeConfirm, releaseRepo);
    const isOrphanRelease = sourcesToRemove.length === 0;
    const sourceLabels = sourcesToRemove.map(sourceId => getReleaseSourceLabel(sourceId, language));

    let confirmMessage: string;
    if (isOrphanRelease) {
      confirmMessage = language === 'zh'
        ? `"${releaseRepo.full_name}" 当前不在任何 Release 来源中。确认后仅移除本地已缓存的 Release 记录。`
        : `"${releaseRepo.full_name}" is not in any release source. Confirming will only remove locally cached releases.`;
    } else if (sourcesToRemove.length > 1) {
      confirmMessage = language === 'zh'
        ? `"${releaseRepo.full_name}" 同时来自多个 Release 来源：${sourceLabels.join('、')}。确认后将从这些来源中一并取消订阅。`
        : `"${releaseRepo.full_name}" comes from multiple release sources: ${sourceLabels.join(', ')}. Confirming will unsubscribe it from all of these sources.`;
    } else if (sourcesToRemove[0] === WATCH_CUSTOM_RELEASE_SOURCE_ID) {
      confirmMessage = language === 'zh'
        ? `确定取消订阅 "${releaseRepo.full_name}" 吗？确认后将一并取消 Watch 仓库来源。`
        : `Unsubscribe from "${releaseRepo.full_name}"? This will also remove it from Watch repositories.`;
    } else if (sourcesToRemove[0] === CUSTOM_RELEASE_SOURCE_ID) {
      confirmMessage = language === 'zh'
        ? `确定取消订阅 "${releaseRepo.full_name}" 吗？确认后将从自定义仓库列表中移除。`
        : `Unsubscribe from "${releaseRepo.full_name}"? This will remove it from the custom repository list.`;
    } else {
      confirmMessage = language === 'zh'
        ? `确定取消订阅 "${releaseRepo.full_name}" 的 Release 吗？`
        : `Unsubscribe from releases for "${releaseRepo.full_name}"?`;
    }

    const confirmed = await confirm(
      t('取消订阅确认', 'Unsubscribe Confirmation'),
      confirmMessage,
      { type: 'warning' }
    );
    if (!confirmed) {
      return;
    }

    const rollbackState = {
      repositories: stateBeforeConfirm.repositories,
      searchResults: stateBeforeConfirm.searchResults,
      releaseSubscriptions: new Set(stateBeforeConfirm.releaseSubscriptions),
      releaseSourceSettings: stateBeforeConfirm.releaseSourceSettings,
      releases: stateBeforeConfirm.releases,
      readReleases: new Set(stateBeforeConfirm.readReleases),
      releaseExpandedRepositories: new Set(stateBeforeConfirm.releaseExpandedRepositories),
    };

    if (sourcesToRemove.includes(STARRED_RELEASE_SOURCE_ID) && starredRepo) {
      updateRepository({ ...starredRepo, subscribed_to_releases: false });
      batchUnsubscribeReleases([starredRepo.id]);
    }
    if (sourcesToRemove.includes(WATCH_CUSTOM_RELEASE_SOURCE_ID)) {
      removeReleaseSourceRepository(WATCH_CUSTOM_RELEASE_SOURCE_ID, releaseRepo.full_name);
    }
    if (sourcesToRemove.includes(CUSTOM_RELEASE_SOURCE_ID)) {
      removeReleaseSourceRepository(CUSTOM_RELEASE_SOURCE_ID, releaseRepo.full_name);
    }

    const stateAfterRemoval = useAppStore.getState();
    const stillActive = resolveReleaseSources(stateAfterRemoval).entries
      .some(entry => normalizeRepoKey(entry.repository.full_name) === repoKey);
    if (!stillActive) {
      removeReleasesByRepoFullName(releaseRepo.full_name);
    }

    try {
      await forceSyncToBackend();
    } catch (error) {
      console.error('Failed to unsubscribe release:', error);
      useAppStore.setState(rollbackState);
      toast(t('取消订阅失败，请检查后端连接。', 'Failed to unsubscribe. Please check backend connection.'), 'error');
      return;
    }

    toast(t('已取消订阅该仓库的 Release。', 'Unsubscribed from repository releases.'), 'success');
  };

  if (subscribedReleases.length === 0) {
    const subscribedRepoCount = activeReleaseRepoCount;

    return (
      <>
      <div className="text-center py-12">
               <Package className="w-16 h-16 text-gray-500 dark:text-quaternary mx-auto mb-4" />
         <h3 className="text-lg font-medium text-gray-900 dark:text-text-primary mb-2">
          {subscribedRepoCount === 0 ? t('没有Release订阅', 'No Release Subscriptions') : t('没有最近的Release', 'No Recent Releases')}
        </h3>
             <p className="text-gray-500 dark:text-text-tertiary mb-6 max-w-md mx-auto">
               {subscribedRepoCount === 0
                 ? t('从仓库页面订阅仓库Release以在此查看更新。', 'Subscribe to repository releases from the Repositories tab to see updates here.')
                 : t(`您已订阅 ${subscribedRepoCount} 个仓库，但没有找到最近的Release。点击下方刷新按钮获取最新更新。`, `You're subscribed to ${subscribedRepoCount} repositories, but no recent releases were found. Click the refresh button below to get the latest updates.`)
               }
             </p>
        
        {/* Pre-release toggle + Refresh button */}
        {subscribedRepoCount > 0 && (
           <div className="mb-6 flex flex-col items-center gap-3">
             {/* Pre-release toggle */}
             <label className="flex items-center gap-2 cursor-pointer select-none">
               <button
                 type="button"
                 role="switch"
                 aria-checked={includePreRelease}
                 onClick={() => setIncludePreRelease(!includePreRelease)}
                 className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${includePreRelease ? 'bg-brand-indigo' : 'bg-gray-300 dark:bg-gray-600'}`}
               >
                 <span
                   className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${includePreRelease ? 'translate-x-[18px]' : 'translate-x-[2px]'}`}
                 />
               </button>
               <span className="text-sm text-gray-600 dark:text-text-secondary">
                 {t('包含 Pre-release', 'Include Pre-release')}
               </span>
             </label>

             <div className="flex flex-wrap items-center justify-center gap-2">
               {/* Refresh button */}
               <button
                 onClick={handleRefresh}
                 disabled={releaseIsRefreshing}
                 className="flex items-center space-x-2 px-6 py-3 bg-brand-indigo text-white rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
               >
                 <RefreshCw className={`w-5 h-5 ${releaseIsRefreshing ? 'animate-spin' : ''}`} />
                 <span>{releaseIsRefreshing ? t('刷新中...', 'Refreshing...') : t('刷新Release', 'Refresh Releases')}</span>
               </button>
               <button
                 onClick={() => setIsReleaseSourceSettingsOpen(true)}
                 className="flex items-center space-x-2 px-4 py-3 bg-light-surface text-gray-700 dark:bg-white/[0.04] dark:text-text-secondary rounded-lg hover:bg-gray-200 dark:hover:bg-white/[0.08] transition-colors"
                 title={t('Release 来源设置', 'Release Source Settings')}
               >
                 <Settings className="w-5 h-5" />
                 <span>{t('来源设置', 'Sources')}</span>
               </button>
             </div>
            {lastRefreshTime && (
              <p className="text-sm text-gray-500 dark:text-text-tertiary">
                {t('上次刷新:', 'Last refresh:')} {formatRelativeTime(lastRefreshTime, language)}
              </p>
            )}
          </div>
        )}

        {subscribedRepoCount === 0 && (
          <div className="bg-light-surface dark:bg-white/[0.02] border border-black/[0.06] dark:border-white/[0.04] rounded-xl p-6 max-w-lg mx-auto">
            <div className="flex items-start space-x-4">
              <div className="flex-shrink-0 w-12 h-12 bg-brand-indigo/20 rounded-full flex items-center justify-center">
                <Bell className="w-6 h-6 text-brand-violet " />
              </div>
              <div className="flex-1">
                <h3 className="font-semibold text-gray-700 dark:text-text-secondary mb-2">
                  {t('订阅仓库Release', 'Subscribe to Repository Releases')}
                </h3>
                <p className="text-sm text-gray-700 dark:text-text-secondary mb-3 leading-relaxed">
                  {t('订阅后，您可以在这里查看所有关注仓库的最新发布版本，第一时间获取更新动态。', 'Subscribe to receive the latest release updates from your favorite repositories in one place.')}
                </p>
                <div className="bg-white/60 dark:bg-panel-dark/60 rounded-lg p-3 text-sm">
                  <div className="flex items-center space-x-2 text-gray-700 dark:text-text-secondary font-medium mb-2">
                    <span className="w-5 h-5 bg-brand-violet text-white rounded-full flex items-center justify-center text-xs">1</span>
                    <span>{t('前往仓库页面', 'Go to Repositories')}</span>
                  </div>
                  <div className="flex items-center space-x-2 text-gray-700 dark:text-text-secondary font-medium">
                    <span className="w-5 h-5 bg-brand-violet text-white rounded-full flex items-center justify-center text-xs">2</span>
                    <span>{t('点击仓库卡片上的铃铛图标', 'Click the bell icon on any repository card')}</span>
                  </div>
                </div>
                <div className="mt-4 rounded-lg bg-white/60 dark:bg-panel-dark/60 p-3 text-sm text-gray-700 dark:text-text-secondary">
                  <p className="mb-3">
                    {t('也可以通过 Watch 仓库同步或自定义仓库列表作为 Release 来源。', 'You can also use Watch repository sync or a custom repository list as release sources.')}
                  </p>
                  <button
                    onClick={() => setIsReleaseSourceSettingsOpen(true)}
                    className="inline-flex items-center space-x-2 rounded-lg bg-brand-indigo px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
                    title={t('Release 来源设置', 'Release Source Settings')}
                  >
                    <Settings className="w-4 h-4" />
                    <span>{t('配置 Release 来源', 'Configure Release Sources')}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
      <ReleaseSourceSettingsModal
        isOpen={isReleaseSourceSettingsOpen}
        onClose={() => setIsReleaseSourceSettingsOpen(false)}
      />
      </>
    );
  }

  return (
    <div className="max-w-full mx-auto px-2 sm:px-4">
      {/* Header */}
      <div className="mb-6 sm:mb-8">
        <div className="flex flex-col gap-4 mb-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-bold text-gray-900 dark:text-text-primary">
                {t('Release时间线', 'Release Timeline')}
              </h2>
              <span
                data-testid="release-unread-total"
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  unreadCount > 0
                    ? 'bg-brand-indigo/10 text-brand-indigo dark:bg-brand-indigo/20 dark:text-brand-violet'
                    : 'bg-light-surface text-gray-600 dark:bg-white/[0.06] dark:text-text-tertiary'
                }`}
              >
                {unreadCount > 0 ? t(`${unreadCount} 个未读`, `${unreadCount} unread`) : t('全部已读', 'All read')}
              </span>
            </div>
            <p className="text-gray-700 dark:text-text-tertiary">
              {t(`来自您的 ${activeReleaseRepoCount} 个订阅仓库的最新Release`, `Latest releases from your ${activeReleaseRepoCount} subscribed repositories`)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {/* Last Refresh Time */}
            {lastRefreshTime && (
              <span className="w-full text-sm text-gray-500 dark:text-text-tertiary lg:w-auto">
                {t('上次刷新:', 'Last refresh:')} {formatRelativeTime(lastRefreshTime, language)}
              </span>
            )}

            {/* Pre-release toggle */}
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <button
                type="button"
                role="switch"
                aria-checked={includePreRelease}
                onClick={() => setIncludePreRelease(!includePreRelease)}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${includePreRelease ? 'bg-brand-indigo' : 'bg-gray-300 dark:bg-gray-600'}`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${includePreRelease ? 'translate-x-[18px]' : 'translate-x-[2px]'}`}
                />
              </button>
              <span className="text-xs text-gray-600 dark:text-text-secondary hidden sm:inline">
                {t('Pre', 'Pre')}
              </span>
            </label>

            {/* Refresh Button */}
            <button
              onClick={handleRefresh}
              disabled={releaseIsRefreshing}
              className="flex items-center space-x-2 px-4 py-2 bg-brand-indigo text-white rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-4 h-4 ${releaseIsRefreshing ? 'animate-spin' : ''}`} />
              <span>{releaseIsRefreshing ? t('刷新中...', 'Refreshing...') : t('刷新', 'Refresh')}</span>
            </button>
            <button
              onClick={() => setIsReleaseSourceSettingsOpen(true)}
              className="flex items-center space-x-2 px-3 py-2 bg-light-surface dark:bg-white/[0.04] rounded-lg hover:bg-gray-200 dark:hover:bg-white/10 transition-all"
              title={t('Release 来源设置', 'Release Source Settings')}
            >
              <Settings className="w-4 h-4 text-gray-700 dark:text-text-tertiary" />
              <span className="text-sm font-medium text-gray-900 dark:text-text-secondary">{t('来源', 'Sources')}</span>
            </button>
          </div>
        </div>

        {/* Search and Filters */}
        <div className="bg-white dark:bg-panel-dark rounded-xl border border-black/[0.06] dark:border-white/[0.04] p-3 mb-4">
          {/* Search Bar */}
          <div className="relative mb-3">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-text-quaternary w-5 h-5" />
            <input
              type="text"
              placeholder={t('搜索Release...', 'Search releases...')}
              value={searchQuery}
              onChange={(e) => {
                setReleaseSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full pl-10 pr-10 py-2 border border-black/[0.06] dark:border-white/[0.04] rounded-lg focus:ring-2 focus:ring-brand-violet focus:border-transparent bg-white dark:bg-white/[0.04] text-gray-900 dark:text-text-primary"
            />
            {searchQuery && (
              <button
                onClick={() => {
                  setReleaseSearchQuery('');
                  setCurrentPage(1);
                }}
                className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-text-quaternary hover:text-gray-700 dark:hover:text-gray-300"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Filters and View Toggle Row */}
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div className="flex-1">
              <AssetFilterManager
                selectedFilters={selectedFilters}
                onFilterToggle={handleFilterToggle}
                onClearFilters={handleClearFilters}
              />
            </div>

            {/* View Mode Toggle Dropdown */}
            <div className="relative">
              <button
                onClick={() => {
                  setIsViewDropdownOpen(!isViewDropdownOpen);
                  setIsLatestModeDropdownOpen(false);
                }}
                className="flex items-center space-x-2 px-3 py-2 bg-light-surface dark:bg-white/[0.04] rounded-lg hover:bg-gray-200 dark:hover:bg-white/10 transition-all"
                title={viewMode === 'timeline' ? t('按日期排序视图', 'Timeline View') : t('仓库分类视图', 'Repository View')}
              >
                {viewMode === 'timeline' ? (
                  <CalendarDays className="w-4 h-4 text-gray-700 dark:text-text-tertiary" />
                ) : (
                  <LayoutGrid className="w-4 h-4 text-gray-700 dark:text-text-tertiary" />
                )}
                <span className="text-sm font-medium text-gray-900 dark:text-text-secondary">
                  {viewMode === 'timeline' ? t('按日期', 'Timeline') : t('按仓库', 'Repository')}
                </span>
                <ChevronDown className={`w-4 h-4 text-gray-500 dark:text-text-tertiary transition-transform ${isViewDropdownOpen ? 'rotate-180' : ''}`} />
              </button>

              {/* Dropdown Menu */}
              {isViewDropdownOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setIsViewDropdownOpen(false)}
                  />
                  <div className="absolute right-0 mt-2 w-48 bg-white dark:bg-panel-dark rounded-lg shadow-lg border border-black/[0.06] dark:border-white/[0.04] z-50 py-1">
                    <button
                      onClick={() => {
                        setReleaseViewMode('timeline');
                        setIsViewDropdownOpen(false);
                        setCurrentPage(1);
                      }}
                      className={`w-full flex items-center space-x-3 px-4 py-2.5 text-left hover:bg-light-surface dark:hover:bg-white/10 transition-colors ${
                        viewMode === 'timeline' ? 'bg-gray-100 dark:bg-white/[0.08] text-gray-900 dark:text-text-primary font-medium' : 'text-gray-700 dark:text-text-secondary'
                      }`}
                    >
                      <CalendarDays className={`w-4 h-4 ${viewMode === 'timeline' ? 'text-gray-900 dark:text-text-primary' : 'text-gray-500 dark:text-text-tertiary'}`} />
                      <div>
                        <div className="text-sm font-medium">{t('按日期排序', 'Timeline View')}</div>
                        <div className="text-xs text-gray-500 dark:text-text-tertiary">{t('按发布时间排序', 'Sort by publish date')}</div>
                      </div>
                    </button>
                    <button
                      onClick={() => {
                        setReleaseViewMode('repository');
                        setIsViewDropdownOpen(false);
                        setCurrentPage(1);
                      }}
                      className={`w-full flex items-center space-x-3 px-4 py-2.5 text-left hover:bg-light-surface dark:hover:bg-white/10 transition-colors ${
                        viewMode === 'repository' ? 'bg-gray-100 dark:bg-white/[0.08] text-gray-900 dark:text-text-primary font-medium' : 'text-gray-700 dark:text-text-secondary'
                      }`}
                    >
                      <LayoutGrid className={`w-4 h-4 ${viewMode === 'repository' ? 'text-gray-900 dark:text-text-primary' : 'text-gray-500 dark:text-text-tertiary'}`} />
                      <div>
                        <div className="text-sm font-medium">{t('仓库分类', 'Repository View')}</div>
                        <div className="text-xs text-gray-500 dark:text-text-tertiary">{t('按仓库分组折叠', 'Group by repository')}</div>
                      </div>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Results Info and Controls */}
        <div className="flex flex-col gap-3 mb-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2 sm:gap-4">
            {/* All / Unread switch */}
            <div
              role="group"
              aria-label={t('显示范围', 'Show')}
              className="inline-flex shrink-0 rounded-lg bg-light-surface p-0.5 dark:bg-white/[0.04]"
            >
              {([
                { mode: 'all' as const, label: t('全部', 'All'), count: latestModeReleases.length },
                { mode: 'unread' as const, label: t('未读', 'Unread'), count: visibleUnreadCount },
              ]).map(({ mode, label, count }) => {
                const active = releaseShowMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleShowModeChange(mode)}
                    className={`flex min-h-9 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                      active
                        ? 'bg-white text-gray-900 shadow-sm dark:bg-white/[0.12] dark:text-text-primary'
                        : 'text-gray-600 hover:text-gray-900 dark:text-text-tertiary dark:hover:text-text-primary'
                    }`}
                  >
                    <span>{label}</span>
                    <span
                      className={`min-w-[1.5rem] rounded-full px-1.5 text-center text-xs tabular-nums ${
                        mode === 'unread' && count > 0
                          ? 'bg-brand-indigo text-white'
                          : 'bg-black/[0.06] text-gray-600 dark:bg-white/[0.08] dark:text-text-tertiary'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            <span className="text-sm text-gray-700 dark:text-text-tertiary">
              {(() => {
                const total = viewMode === 'timeline' ? filteredReleases.length : repositoryGroups.length;
                const range = total === 0 ? '0' : `${startIndex + 1}-${Math.min(startIndex + itemsPerPage, total)}`;
                if (viewMode === 'timeline') {
                  return releaseShowMode === 'unread'
                    ? t(`显示 ${range}，共 ${total} 个未读 Release`, `Showing ${range} of ${total} unread releases`)
                    : t(`显示 ${range}，共 ${total} 个 Release`, `Showing ${range} of ${total} releases`);
                }
                return releaseShowMode === 'unread'
                  ? t(`显示 ${range}，共 ${total} 个有未读的仓库`, `Showing ${range} of ${total} repositories with unread releases`)
                  : t(`显示 ${range}，共 ${total} 个仓库`, `Showing ${range} of ${total} repositories`);
              })()}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Latest Mode Dropdown */}
            <div className="relative">
              <button
                onClick={() => {
                  setIsLatestModeDropdownOpen(!isLatestModeDropdownOpen);
                  setIsViewDropdownOpen(false);
                }}
                className="flex items-center space-x-2 px-3 py-2 bg-light-surface dark:bg-white/[0.04] rounded-lg hover:bg-gray-200 dark:hover:bg-white/10 transition-all"
                title={releaseLatestMode === 'all' ? t('显示全部', 'Show All') : t('仅显示最新', 'Latest Only')}
              >
                <Package className="w-4 h-4 text-gray-700 dark:text-text-tertiary" />
                <span className="text-sm font-medium text-gray-900 dark:text-text-secondary">
                  {releaseLatestMode === 'all' ? t('全部版本', 'All Versions') : t('仅最新', 'Latest')}
                </span>
                <ChevronDown className={`w-4 h-4 text-gray-500 dark:text-text-tertiary transition-transform ${isLatestModeDropdownOpen ? 'rotate-180' : ''}`} />
              </button>

              {isLatestModeDropdownOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setIsLatestModeDropdownOpen(false)} />
                  <div className="absolute left-0 mt-2 w-48 bg-white dark:bg-panel-dark rounded-lg shadow-lg border border-black/[0.06] dark:border-white/[0.04] z-50 py-1">
                    <button
                      onClick={() => handleLatestModeChange('all')}
                      className={`w-full flex items-center space-x-3 px-4 py-2.5 text-left hover:bg-light-surface dark:hover:bg-white/10 transition-colors ${
                        releaseLatestMode === 'all' ? 'bg-gray-100 dark:bg-white/[0.08] text-gray-900 dark:text-text-primary font-medium' : 'text-gray-700 dark:text-text-secondary'
                      }`}
                    >
                      <Package className={`w-4 h-4 ${releaseLatestMode === 'all' ? 'text-gray-900 dark:text-text-primary' : 'text-gray-500 dark:text-text-tertiary'}`} />
                      <div>
                        <div className="text-sm font-medium">{t('显示全部版本', 'Show All Versions')}</div>
                        <div className="text-xs text-gray-500 dark:text-text-tertiary">{t('显示所有Release记录', 'Show all release records')}</div>
                      </div>
                    </button>
                    <button
                      onClick={() => handleLatestModeChange('latest')}
                      className={`w-full flex items-center space-x-3 px-4 py-2.5 text-left hover:bg-light-surface dark:hover:bg-white/10 transition-colors ${
                        releaseLatestMode === 'latest' ? 'bg-gray-100 dark:bg-white/[0.08] text-gray-900 dark:text-text-primary font-medium' : 'text-gray-700 dark:text-text-secondary'
                      }`}
                    >
                      <Package className={`w-4 h-4 ${releaseLatestMode === 'latest' ? 'text-gray-900 dark:text-text-primary' : 'text-gray-500 dark:text-text-tertiary'}`} />
                      <div>
                        <div className="text-sm font-medium">{t('仅显示最新版本', 'Latest Version Only')}</div>
                        <div className="text-xs text-gray-500 dark:text-text-tertiary">{t('每个仓库仅显示最新Release', 'Show only the latest release per repo')}</div>
                      </div>
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Items per page selector */}
            <div className="flex items-center space-x-2">
              <span className="text-sm text-gray-700 dark:text-text-tertiary">{t('每页:', 'Per page:')}</span>
              <select
                value={itemsPerPage}
                onChange={(e) => {
                  setItemsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="px-3 py-1 border border-black/[0.06] dark:border-white/[0.04] rounded-sm bg-white dark:bg-white/[0.04] text-gray-900 dark:text-text-primary text-sm"
              >
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={200}>200</option>
              </select>
            </div>

            {/* Mark All Read button */}
            <button
              onClick={handleMarkAllRead}
              disabled={isMarkingAllRead || unreadCount === 0}
              className="flex items-center space-x-2 px-3 py-2 bg-light-surface dark:bg-white/[0.04] rounded-lg hover:bg-gray-200 dark:hover:bg-white/10 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              title={t('全部标记为已读', 'Mark all as read')}
            >
              {isMarkingAllRead ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
              <span className="text-sm font-medium text-gray-900 dark:text-text-secondary">{t('全部已读', 'Mark All Read')}</span>
            </button>
          </div>
        </div>

        {/* Active filters: what narrows the list, each removable on its own */}
        {hasActiveFilters && (
          <div
            data-testid="release-filter-feedback"
            className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-black/[0.06] bg-white px-3 py-2 dark:border-white/[0.04] dark:bg-panel-dark"
          >
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 dark:text-text-tertiary">
              <Filter className="h-3.5 w-3.5" aria-hidden="true" />
              {t('当前筛选', 'Filters')}
            </span>
            {searchQuery.trim() !== '' && (
              <button
                type="button"
                onClick={handleClearSearch}
                aria-label={t(`移除搜索：${searchQuery.trim()}`, `Remove search: ${searchQuery.trim()}`)}
                className="inline-flex min-h-8 items-center gap-1 rounded-full border border-brand-indigo/20 bg-brand-indigo/5 px-2.5 py-1 text-xs font-medium text-gray-800 hover:bg-brand-indigo/10 dark:border-brand-violet/30 dark:bg-brand-indigo/10 dark:text-text-secondary dark:hover:bg-brand-indigo/20"
              >
                <span className="max-w-[12rem] truncate">{t('搜索', 'Search')}: {searchQuery.trim()}</span>
                <X className="h-3 w-3 shrink-0" aria-hidden="true" />
              </button>
            )}
            {selectedFilters.length > 0 && (
              <button
                type="button"
                onClick={handleClearFilters}
                aria-label={t(`移除 ${selectedFilters.length} 个资产筛选`, `Remove ${selectedFilters.length} asset filters`)}
                className="inline-flex min-h-8 items-center gap-1 rounded-full border border-brand-indigo/20 bg-brand-indigo/5 px-2.5 py-1 text-xs font-medium text-gray-800 hover:bg-brand-indigo/10 dark:border-brand-violet/30 dark:bg-brand-indigo/10 dark:text-text-secondary dark:hover:bg-brand-indigo/20"
              >
                <span>{t(`资产筛选 ${selectedFilters.length}`, `Asset filters ${selectedFilters.length}`)}</span>
                <X className="h-3 w-3 shrink-0" aria-hidden="true" />
              </button>
            )}
            {releaseLatestMode === 'latest' && (
              <button
                type="button"
                onClick={() => handleLatestModeChange('all')}
                aria-label={t('移除筛选：每个仓库仅最新版本', 'Remove filter: latest version per repository')}
                className="inline-flex min-h-8 items-center gap-1 rounded-full border border-brand-indigo/20 bg-brand-indigo/5 px-2.5 py-1 text-xs font-medium text-gray-800 hover:bg-brand-indigo/10 dark:border-brand-violet/30 dark:bg-brand-indigo/10 dark:text-text-secondary dark:hover:bg-brand-indigo/20"
              >
                <span>{t('每个仓库仅最新', 'Latest per repo')}</span>
                <X className="h-3 w-3 shrink-0" aria-hidden="true" />
              </button>
            )}
            <span role="status" className="text-xs text-gray-600 dark:text-text-tertiary">
              {hiddenUnreadCount > 0
                ? t(`另有 ${hiddenUnreadCount} 个未读版本未显示`, `${hiddenUnreadCount} more unread hidden by these filters`)
                : t(`共 ${subscribedReleases.length} 个版本，筛选后 ${latestModeReleases.length} 个`, `${latestModeReleases.length} of ${subscribedReleases.length} releases match`)}
            </span>
          </div>
        )}
      </div>

       {/* Releases List */}
       <div className="space-y-2">
         {paginatedReleases.length === 0 ? (
           <div
            data-testid="release-empty-state"
            className="text-center py-12 px-4 bg-light-bg dark:bg-panel-dark/50 rounded-xl border-2 border-dashed border-black/[0.06] dark:border-white/[0.04]"
          >
            {releaseShowMode === 'unread' && unreadCount === 0 ? (
              <CheckCircle className="w-12 h-12 text-status-emerald mx-auto mb-3" aria-hidden="true" />
            ) : (
              <Package className="w-12 h-12 text-gray-400 dark:text-text-secondary mx-auto mb-3" aria-hidden="true" />
            )}
            <h3 className="text-lg font-medium text-gray-900 dark:text-text-secondary mb-1">
              {releaseShowMode === 'unread'
                ? unreadCount === 0
                  ? t('全部已读', 'You are all caught up')
                  : t('当前筛选下没有未读版本', 'No unread releases match these filters')
                : t('无符合条件的结果', 'No matching results')}
            </h3>
            <p className="text-sm text-gray-500 dark:text-text-tertiary">
              {releaseShowMode === 'unread'
                ? unreadCount === 0
                  ? t('已启用来源中的 Release 都已读过。', 'Every release from your enabled sources has been read.')
                  : t(`另有 ${hiddenUnreadCount} 个未读版本被当前筛选隐藏。`, `${hiddenUnreadCount} unread releases are hidden by the current filters.`)
                : selectedFilters.length > 0
                  ? t('当前过滤器没有匹配到任何资产，请尝试其他过滤条件', 'No assets match the current filters. Try different filter criteria.')
                  : t('没有找到匹配的 Release', 'No matching releases found.')}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {hasSearchOrAssetFilters && (
                <button
                  type="button"
                  onClick={handleClearSearchAndFilters}
                  className="px-4 py-2 bg-brand-indigo text-white rounded-lg hover:bg-brand-hover transition-colors text-sm"
                >
                  {t('清除搜索和筛选', 'Clear search and filters')}
                </button>
              )}
              {releaseShowMode === 'unread' && !hasSearchOrAssetFilters && releaseLatestMode === 'latest' && hiddenUnreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => handleLatestModeChange('all')}
                  className="px-4 py-2 bg-brand-indigo text-white rounded-lg hover:bg-brand-hover transition-colors text-sm"
                >
                  {t('显示全部版本', 'Show all versions')}
                </button>
              )}
              {releaseShowMode === 'unread' && (
                <button
                  type="button"
                  onClick={() => handleShowModeChange('all')}
                  className="px-4 py-2 bg-light-surface text-gray-800 dark:bg-white/[0.06] dark:text-text-secondary rounded-lg hover:bg-gray-200 dark:hover:bg-white/10 transition-colors text-sm"
                >
                  {t('查看全部 Release', 'Show all releases')}
                </button>
              )}
            </div>
          </div>
        ) : viewMode === 'timeline' ? (
          // 按日期排序视图
          paginatedReleases.map(({ release, displayLinks }) => {
            const isUnread = isReleaseUnread(release.id);
            const isAssetsExpanded = expandedAssets.has(release.id);
            const isReleaseNotesExpanded = expandedReleaseNotes.has(release.id);
            const isFullContent = fullContentReleases.has(release.id);
            const truncatedBody = releasesTruncatedBody.get(release.id) || release.body || '';

            return (
              <ReleaseCard
                key={release.id}
                release={release}
                downloadLinks={displayLinks}
                isUnread={isUnread}
                isAssetsExpanded={isAssetsExpanded}
                isReleaseNotesExpanded={isReleaseNotesExpanded}
                isFullContent={isFullContent}
                truncatedBody={truncatedBody}
                matchesActiveFilters={name => displayLinks.some(link => link.name === name)}
                selectedFilters={selectedFilters}
                onToggleAssets={() => toggleAssets(release.id)}
                onToggleReleaseNotes={() => toggleReleaseNotes(release.id)}
                onToggleFullContent={(e) => toggleFullContent(release.id, e)}
                onUnsubscribe={() => handleUnsubscribeRelease(release.repository.id)}
                onMarkAsRead={() => readRelease(release.id)}
                language={language}
                formatFileSize={formatFileSize}
              />
            );
          })
        ) : (
          // 仓库分类视图
          paginatedRepositoryGroups.map(({ repository, releases }) => {
            const isExpanded = expandedRepositories.has(repository.id);
            const groupUnreadCount = releases.filter(({ release }) => isReleaseUnread(release.id)).length;
            const latestRelease = releases[0]?.release;

            return (
              <div key={repository.id} className="bg-light-bg dark:bg-panel-dark rounded-xl border border-black/[0.06] dark:border-white/[0.04] overflow-hidden">
                {/* Repository Header */}
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => toggleReleaseExpandedRepository(repository.id)}
                  className="w-full flex items-center justify-between p-2 hover:bg-light-bg dark:hover:bg-white/10 transition-colors"
                >
                  <div className="flex items-center space-x-2">

                    <div className="flex items-center justify-center w-6 h-6 bg-brand-indigo/20 rounded-sm flex-shrink-0">
                      <LayoutGrid className="w-3.5 h-3.5 text-brand-violet" />
                    </div>
                    <div className="text-left">
                      <h3 className="font-semibold text-sm text-gray-900 dark:text-text-primary">
                        {repository.name}
                      </h3>
                      <p className="text-xs text-gray-500 dark:text-text-tertiary">
                        {repository.full_name}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center space-x-2">
                    {groupUnreadCount > 0 && (
                      <span className="rounded-full bg-brand-indigo px-2 py-0.5 text-xs font-semibold tabular-nums text-white">
                        {t(`${groupUnreadCount} 未读`, `${groupUnreadCount} unread`)}
                      </span>
                    )}
                    <div className="text-right hidden sm:block">
                      <p className="text-xs text-gray-500 dark:text-text-tertiary">
                        {releases.length} {t('个版本', 'releases')}
                      </p>
                      {latestRelease && (
                        <p className="text-xs text-gray-400 dark:text-text-tertiary">
                          {t('最新:', 'Latest:')} {latestRelease.tag_name}
                        </p>
                      )}
                    </div>
                    <div className={`transform transition-transform ${isExpanded ? 'rotate-180' : ''}`}>
                      <ChevronDown className="w-4 h-4 text-gray-400 dark:text-text-quaternary" />
                    </div>
                  </div>
                </button>

                {/* Repository Releases (Collapsible) */}
                <div
                  className="grid transition-[grid-template-rows] duration-300 ease-in-out"
                  style={{ gridTemplateRows: isExpanded ? '1fr' : '0fr' }}
                >
                  <div className="overflow-hidden min-h-0">
                    <div className="border-t border-black/[0.06] dark:border-white/[0.04] bg-light-bg dark:bg-panel-dark/50">
                      <div className="p-1.5 space-y-1.5">
                      {releases.map(({ release, displayLinks }) => {
                        const isUnread = isReleaseUnread(release.id);
                        const isAssetsExpanded = expandedAssets.has(release.id);
                        const isReleaseNotesExpanded = expandedReleaseNotes.has(release.id);
                        const isFullContent = fullContentReleases.has(release.id);
                        const truncatedBody = releasesTruncatedBody.get(release.id) || release.body || '';

                        return (
                          <ReleaseCard
                            key={release.id}
                            release={release}
                            downloadLinks={displayLinks}
                            isUnread={isUnread}
                            isAssetsExpanded={isAssetsExpanded}
                            isReleaseNotesExpanded={isReleaseNotesExpanded}
                            isFullContent={isFullContent}
                            truncatedBody={truncatedBody}
                            matchesActiveFilters={name => displayLinks.some(link => link.name === name)}
                            selectedFilters={selectedFilters}
                            onToggleAssets={() => toggleAssets(release.id)}
                            onToggleReleaseNotes={() => toggleReleaseNotes(release.id)}
                            onToggleFullContent={(e) => toggleFullContent(release.id, e)}
                            onUnsubscribe={() => handleUnsubscribeRelease(release.repository.id)}
                            onMarkAsRead={() => readRelease(release.id)}
                            language={language}
                            formatFileSize={formatFileSize}
                          />
                        );
                      })}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center mt-8">
          <div className="flex items-center space-x-1">
            <button
              onClick={() => handlePageChange(1)}
              disabled={clampedPage === 1}
              className="p-2 rounded-lg bg-light-surface text-gray-700 dark:bg-white/[0.04] dark:text-text-tertiary hover:bg-gray-200 dark:hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronsLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => handlePageChange(clampedPage - 1)}
              disabled={clampedPage === 1}
              className="p-2 rounded-lg bg-light-surface text-gray-700 dark:bg-white/[0.04] dark:text-text-tertiary hover:bg-gray-200 dark:hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            
            {getPageNumbers().map((page, index) => (
              <button
                key={index}
                onClick={() => typeof page === 'number' ? handlePageChange(page) : undefined}
                disabled={typeof page !== 'number'}
                className={`px-3 py-2 rounded-lg text-sm ${
                  page === clampedPage
                    ? 'bg-brand-indigo text-white'
                    : typeof page === 'number'
                    ? 'bg-light-surface text-gray-700 dark:bg-white/[0.04] dark:text-text-tertiary hover:bg-gray-200 dark:hover:bg-white/10'
                    : 'text-gray-400 cursor-default'
                }`}
              >
                {page}
              </button>
            ))}
            
            <button
              onClick={() => handlePageChange(clampedPage + 1)}
              disabled={clampedPage === totalPages}
              className="p-2 rounded-lg bg-light-surface text-gray-700 dark:bg-white/[0.04] dark:text-text-tertiary hover:bg-gray-200 dark:hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              onClick={() => handlePageChange(totalPages)}
              disabled={clampedPage === totalPages}
              className="p-2 rounded-lg bg-light-surface text-gray-700 dark:bg-white/[0.04] dark:text-text-tertiary hover:bg-gray-200 dark:hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
      <ReleaseSourceSettingsModal
        isOpen={isReleaseSourceSettingsOpen}
        onClose={() => setIsReleaseSourceSettingsOpen(false)}
      />
    </div>
  );
};
