'use client'

import { setNodeskBackHandler } from '@/lib/nodesk-mobile'

import { AnimatePresence, motion, useMotionValue, useReducedMotion, useSpring } from 'motion/react'
import {
	AlertTriangle,
	ArrowUpRight,
	AppWindow,
	Bell,
	Bookmark,
	CalendarDays,
	Check,
	CheckCircle2,
	Circle,
	CloudSun,
	ExternalLink,
	Globe2,
	HardDrive,
	LayoutGrid,
	Link2,
	ListTodo,
	LogIn,
	Maximize2,
	Minimize2,
	Moon,
	Pause,
	Play,
	Plus,
	RefreshCw,
	RotateCcw,
	Search,
	ServerCog,
	Settings,
	Star,
	SunMedium,
	Sunrise,
	Timer,
	Trash2,
	WalletCards,
	X
} from 'lucide-react'
import { Github } from '@/components/github-icon'
import { toast } from 'sonner'
import { Children, FormEvent, KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'

import {
	bookmarkSearchResults,
	mergeWorkbenchResults,
	focusSecondsLeft,
	formatFocusDuration,
	nextFocusDuration,
	restoreFocus,
	normalizeEvents,
	normalizeTasks,
	getShanghaiClockParts,
	selectUpcomingItems,
	shanghaiDateKey,
	sortCommonBookmarks,
	toggleTask,
	type WorkbenchEvent,
	type WorkbenchSearchItem,
	type WorkbenchTask
} from './ambient-workbench-model'
import { useI18n } from '@/i18n'
import { useAuthStore } from '@/hooks/use-auth'
import { AmbientDateTimePicker } from './ambient-date-time-picker'
import { AmbientNotificationIsland, NOTIFICATION_SOURCE_LABELS, type NotificationItem } from './ambient-notification-island'
import { AmbientSettingsCenter, type SettingsTab } from './ambient-settings-center'
import { DeskPets } from './desk-pet/desk-pet'
import { SPECIES } from './desk-pet/desk-pet-model'
import { LEGACY_PET_KEY, PET_PREFS_KEY, readPetPrefs, type PetPrefs } from './desk-pet/desk-pet-prefs'
import { appDockEntries, normalizeWorkbenchNavigation, type WorkbenchAppEntry } from './ambient-workbench-settings'
import {
	filterTodayRows,
	formatShanghaiTime,
	summarizeTodayOverview,
	type TodayFilter,
	type TodayRow
} from './today-overview-model'
import { hasLocalChanges, mergePlanner, PLANNER_SAVE_DELAY_MS, PLANNER_SYNC_STORAGE_KEY, readRemotePlanner, readSyncMeta, type PlannerSnapshot, type PlannerSyncMeta, type RemotePlanner } from './planner-sync'

type PanelId = 'today' | 'bookmarks' | 'github' | 'calendar' | 'tasks' | 'focus' | 'more'
type DockActionId = PanelId | 'settings'
type LoadState = 'loading' | 'ready' | 'unavailable'
type IntegrationId = 'today' | 'bookmarks' | 'github' | 'notifications'

type BookmarkItem = {
	id: number
	name: string
	url: string
	description?: string | null
	clickCount: number
	lastClickedAt?: string | null
	sortOrder?: number
}

type RepositoryItem = {
	id: number
	full_name: string
	description?: string | null
	html_url: string
	language?: string | null
	stargazers_count?: number
}

type DockPanelItem = {
	id: DockActionId
	label: string
	icon: typeof Bookmark
	shortcutHref?: string
	shortcutLabel?: string
	/** On phones the dock keeps five buttons; `secondary` items move into the 更多 panel. */
	placement?: 'secondary' | 'phone-only'
}

type DockItem = DockPanelItem

const TASKS_STORAGE_KEY = 'nodesk.ambient.tasks.v1'
const EVENTS_STORAGE_KEY = 'nodesk.ambient.events.v1'
const DIM_STORAGE_KEY = 'nodesk.ambient.dim.v1'
const FOCUS_STORAGE_KEY = 'nodesk.ambient.focus.v1'
const FOCUS_PRESETS = [25, 50, 90]
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH === '/nodesk' ? '/nodesk' : ''
const WALLPAPER_URL = '/api/navigation/admin/background'

const DOCK_ITEMS: DockItem[] = [
	{ id: 'today', label: '今日', icon: Sunrise },
	{ id: 'bookmarks', label: '书签', icon: Bookmark, shortcutHref: '/admin/links', shortcutLabel: '打开书签管理' },
	{ id: 'github', label: 'GitHub', icon: Github, shortcutHref: '/nostar/', shortcutLabel: '打开 NoStar', placement: 'secondary' },
	{ id: 'calendar', label: '日程', icon: CalendarDays },
	{ id: 'tasks', label: '任务', icon: ListTodo },
	{ id: 'focus', label: '专注', icon: Timer, placement: 'secondary' },
	{ id: 'settings', label: '设置', icon: Settings, placement: 'secondary' },
	{ id: 'more', label: '更多', icon: LayoutGrid, placement: 'phone-only' }
]

const SHANGHAI_TIME_ZONE = 'Asia/Shanghai'

function localDateKey(date = new Date()) {
	return shanghaiDateKey(date)
}

function nextHourDate(date = new Date()) {
	return new Date(date.getTime() + 60 * 60 * 1000)
}

function nextHourKey(date = new Date()) {
	return `${getShanghaiClockParts(nextHourDate(date)).hour}:00`
}

function uniqueId(prefix: string) {
	const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`
	return `${prefix}-${id}`
}

function parseStored<T>(key: string, normalize: (value: unknown) => T): T {
	try {
		return normalize(JSON.parse(localStorage.getItem(key) || '[]'))
	} catch {
		return normalize([])
	}
}

function apiData(value: unknown): unknown {
	if (!value || typeof value !== 'object') return value
	const record = value as Record<string, unknown>
	return 'data' in record ? record.data : value
}

function validWebUrl(value: unknown): string | null {
	if (typeof value !== 'string') return null
	try {
		const url = new URL(value, window.location.origin)
		return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
	} catch {
		return null
	}
}

function validNavigationHref(value: unknown, fallback: string): string {
	if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) return value
	return validWebUrl(value) || fallback
}

function greetingForHour(hour: number) {
	if (hour < 6) return '夜深了，留一点安静给自己。'
	if (hour < 11) return '上午好，今天只做重要的事。'
	if (hour < 14) return '中午好，慢一点也没关系。'
	if (hour < 18) return '下午好，保持轻盈的节奏。'
	return '晚上好，把今天温柔地收尾。'
}

function panelTitle(panel: PanelId) {
	if (panel === 'bookmarks') return '常用书签'
	return DOCK_ITEMS.find(item => item.id === panel)?.label || ''
}

function AppEntryIcon({ entry }: { entry: WorkbenchAppEntry }) {
	if (entry.id === 'home' || entry.icon === 'bookmark') return <Bookmark size={19} />
	if (entry.id === 'nomoney' || entry.icon === 'wallet-cards') return <WalletCards size={19} />
	if (entry.id === 'nostar' || entry.icon === 'star') return <Star size={19} />
	if (entry.icon === 'server-cog') return <ServerCog size={19} />
	if (entry.icon === 'github') return <Github size={19} />
	if (entry.icon === 'globe') return <Globe2 size={19} />
	if (entry.icon === 'link') return <Link2 size={19} />
	return <AppWindow size={19} />
}

function TodayRowIcon({ id }: { id: TodayRow['id'] }) {
	if (id === 'notifications') return <Bell size={16} />
	if (id === 'nomoney') return <WalletCards size={16} />
	if (id === 'links') return <Link2 size={16} />
	if (id === 'nostar') return <Star size={16} />
	return <HardDrive size={16} />
}

export default function AmbientWorkbench() {
	const reducedMotion = useReducedMotion()
	const { isAuth, initialized, userId, refreshAuthState } = useAuthStore()
	const privateWorkbenchVisible = initialized && isAuth
	const pointerX = useMotionValue(0)
	const pointerY = useMotionValue(0)
	const wallpaperX = useSpring(pointerX, { stiffness: 38, damping: 24, mass: 0.8 })
	const wallpaperY = useSpring(pointerY, { stiffness: 38, damping: 24, mass: 0.8 })
	const searchInputRef = useRef<HTMLInputElement>(null)
	const panelRef = useRef<HTMLElement>(null)
	const dockRef = useRef<HTMLDivElement>(null)
	const workbenchRef = useRef<HTMLElement>(null)

	const [wallpaperReady, setWallpaperReady] = useState(false)
	const [now, setNow] = useState(() => new Date())
	const [activePanel, setActivePanel] = useState<PanelId | null>(null)
	const activeDockItem = activePanel
		? DOCK_ITEMS.find((item): item is DockPanelItem => !('href' in item) && item.id === activePanel)
		: undefined
	const [searchOpen, setSearchOpen] = useState(false)
	const [searchQuery, setSearchQuery] = useState('')
	const [idleDepth, setIdleDepth] = useState<'awake' | 'quiet' | 'deep'>('awake')
	const [dimmed, setDimmed] = useState(false)
	const [petPrefs, setPetPrefs] = useState<PetPrefs>({ nono: true, momo: true })
	const visiblePets = useMemo(() => SPECIES.filter(item => petPrefs[item.id as keyof PetPrefs]), [petPrefs])
	const [isFullscreen, setIsFullscreen] = useState(false)
	const [settingsOpen, setSettingsOpen] = useState(false)
	const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('desktop')
	const [notificationIslandExpanded, setNotificationIslandExpanded] = useState(false)
	useEffect(() => {
		// Only paint the wallpaper once it is fully decoded, so nothing flashes in before it.
		const image = new Image()
		let cancelled = false
		image.onload = () => { if (!cancelled) setWallpaperReady(true) }
		image.src = WALLPAPER_URL
		return () => { cancelled = true; image.onload = null }
	}, [])
	useEffect(() => {
		const canHandle = searchOpen || settingsOpen || activePanel !== null || notificationIslandExpanded
		setNodeskBackHandler(canHandle ? () => {
			if (searchOpen) setSearchOpen(false)
			else if (settingsOpen) setSettingsOpen(false)
			else if (activePanel !== null) setActivePanel(null)
			else setNotificationIslandExpanded(false)
			return true
		} : null)
		return () => setNodeskBackHandler(null)
	}, [searchOpen, settingsOpen, activePanel, notificationIslandExpanded])
	const [workbenchNavigation, setWorkbenchNavigation] = useState(() => normalizeWorkbenchNavigation(null))
	const dockEntries = useMemo(() => appDockEntries(workbenchNavigation.entries), [workbenchNavigation.entries])

	const [tasks, setTasks] = useState<WorkbenchTask[]>([])
	const [events, setEvents] = useState<WorkbenchEvent[]>([])
	const [taskTitle, setTaskTitle] = useState('')
	const [eventTitle, setEventTitle] = useState('')
	const [eventDate, setEventDate] = useState(() => localDateKey(nextHourDate()))
	const [eventTime, setEventTime] = useState(nextHourKey)
	const [storageReady, setStorageReady] = useState(false)
	const [plannerSyncReady, setPlannerSyncReady] = useState(false)
	const [plannerSyncFailed, setPlannerSyncFailed] = useState(false)
	/** The last copy the server accepted (see PlannerSyncMeta); edits that differ from it are saved. */
	const plannerMetaRef = useRef<PlannerSyncMeta | null>(null)
	/** Set for a cache written before sync metadata existed: the server copy wins once it exists. */
	const legacyPlannerCacheRef = useRef(false)
	const plannerSaveTimerRef = useRef(0)
	const plannerSavingRef = useRef(false)
	const plannerResaveRef = useRef(false)
	const plannerRef = useRef<PlannerSnapshot>({ tasks: [], events: [] })
	plannerRef.current = { tasks, events }

	const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([])
	const [repositories, setRepositories] = useState<RepositoryItem[]>([])
	const [notifications, setNotifications] = useState<NotificationItem[]>([])
	const [notificationUnreadCount, setNotificationUnreadCount] = useState(0)
	/** Bumped by every load and every local change, so an older response never overwrites newer state. */
	const notificationRequestRef = useRef(0)
	const overviewRequestRef = useRef(0)
	const { copy } = useI18n()
	const [overviewResponse, setOverviewResponse] = useState<{ userId: string | null; data: unknown } | null>(null)
	const todayOverview = useMemo(() => (
		privateWorkbenchVisible && overviewResponse?.userId === userId
			? summarizeTodayOverview(overviewResponse.data, BASE_PATH, copy)
			: null
	), [privateWorkbenchVisible, userId, overviewResponse, copy])
	const [todayFilter, setTodayFilter] = useState<TodayFilter>('all')
	const [todayRefreshing, setTodayRefreshing] = useState(false)
	const [todayRefreshError, setTodayRefreshError] = useState(false)
	const [todayLoadedAt, setTodayLoadedAt] = useState('')
	const [integrationState, setIntegrationState] = useState<Record<IntegrationId, LoadState>>({
		today: 'loading',
		bookmarks: 'loading',
		github: 'loading',
		notifications: 'loading'
	})

	const [focusMinutes, setFocusMinutes] = useState(25)
	const [focusRemaining, setFocusRemaining] = useState(25 * 60)
	const [focusRunning, setFocusRunning] = useState(false)
	const [focusEndsAt, setFocusEndsAt] = useState<number | null>(null)
	const [focusAnnouncement, setFocusAnnouncement] = useState('')
	/** State, not a ref: the first save must see the restored values, which land in the same render. */
	const [focusRestored, setFocusRestored] = useState(false)

	useEffect(() => {
		const refreshSession = () => {
			void refreshAuthState()
		}
		const refreshVisibleSession = () => {
			if (document.visibilityState === 'visible') refreshSession()
		}

		refreshSession()
		window.addEventListener('focus', refreshSession)
		document.addEventListener('visibilitychange', refreshVisibleSession)
		return () => {
			window.removeEventListener('focus', refreshSession)
			document.removeEventListener('visibilitychange', refreshVisibleSession)
		}
	}, [refreshAuthState])

	useEffect(() => {
		if (!privateWorkbenchVisible) return
		const searchParams = new URLSearchParams(window.location.search)
		const requested = searchParams.get('settings')
		if (requested === 'backups' || requested === 'notifications') {
			setSettingsInitialTab(requested)
			setSettingsOpen(true)
		}
	}, [privateWorkbenchVisible])

	const updateIntegration = (key: IntegrationId, state: LoadState) => {
		setIntegrationState(current => ({ ...current, [key]: state }))
	}

	const loadNotifications = async (showLoading = true) => {
		const request = ++notificationRequestRef.current
		if (showLoading) {
			updateIntegration('notifications', 'loading')
		}
		try {
			const response = await fetch('/api/admin/notifications?limit=100', { credentials: 'same-origin', cache: 'no-store' })
			if (!response.ok) throw new Error('Notifications unavailable')
			const value = apiData(await response.json()) as { items?: unknown; unreadCount?: unknown } | null
			if (request !== notificationRequestRef.current) return
			const list = Array.isArray(value?.items) ? value.items : []
			setNotifications(
				list.flatMap(item => {
					if (!item || typeof item !== 'object') return []
					const notification = item as Record<string, unknown>
					if (
						typeof notification.key !== 'string'
						|| typeof notification.title !== 'string'
						|| typeof notification.source !== 'string'
						|| !Object.hasOwn(NOTIFICATION_SOURCE_LABELS, notification.source)
					) return []
					const severity = notification.severity === 'critical' || notification.severity === 'warning' ? notification.severity : 'info'
					return [{
						key: notification.key,
						source: notification.source as NotificationItem['source'],
						title: notification.title,
						description: typeof notification.description === 'string' ? notification.description : '',
						href: validNavigationHref(notification.href, '/'),
						severity,
						read: notification.read === true,
						occurredAt: typeof notification.occurredAt === 'string' ? notification.occurredAt : ''
					}]
				})
			)
			setNotificationUnreadCount(typeof value?.unreadCount === 'number' ? value.unreadCount : 0)
			updateIntegration('notifications', 'ready')
		} catch {
			if (request !== notificationRequestRef.current) return
			updateIntegration('notifications', 'unavailable')
		}
	}

	const loadOverview = async (showLoading = true) => {
		const request = ++overviewRequestRef.current
		if (showLoading) updateIntegration('today', 'loading')
		setTodayRefreshing(true)
		try {
			const response = await fetch('/api/admin/overview', { credentials: 'same-origin', cache: 'no-store' })
			if (response.status === 401 || response.status === 403) {
				if (request !== overviewRequestRef.current) return
				setOverviewResponse(null)
				setTodayLoadedAt('')
				setTodayRefreshError(false)
				updateIntegration('today', 'unavailable')
				return
			}
			if (!response.ok) throw new Error('Overview unavailable')
			const data = apiData(await response.json())
			if (request !== overviewRequestRef.current) return
			setOverviewResponse({ userId, data })
			setTodayLoadedAt(formatShanghaiTime(new Date().toISOString()))
			setTodayRefreshError(false)
			updateIntegration('today', 'ready')
		} catch {
			if (request !== overviewRequestRef.current) return
			setTodayRefreshError(true)
			updateIntegration('today', 'unavailable')
		} finally {
			if (request === overviewRequestRef.current) setTodayRefreshing(false)
		}
	}

	const loadIntegrations = async () => {
		setIntegrationState({ today: 'loading', bookmarks: 'loading', github: 'loading', notifications: 'loading' })
		void loadNotifications(false)
		void loadOverview(false)

		void fetch('/api/admin/links', { credentials: 'same-origin', cache: 'no-store' })
			.then(async response => {
				if (!response.ok) throw new Error('Bookmarks unavailable')
				const value = apiData(await response.json())
				const list = Array.isArray(value) ? value : []
				setBookmarks(sortCommonBookmarks(
					list.flatMap(item => {
						if (!item || typeof item !== 'object') return []
						const link = item as Record<string, unknown>
						const url = validWebUrl(link.url)
						if (typeof link.id !== 'number' || typeof link.name !== 'string' || !url) return []
						return [{
							id: link.id,
							name: link.name.trim() || url,
							url,
							description: typeof link.description === 'string' ? link.description : null,
							clickCount: typeof link.clickCount === 'number' ? link.clickCount : 0,
							lastClickedAt: typeof link.lastClickedAt === 'string' ? link.lastClickedAt : null,
							sortOrder: typeof link.sortOrder === 'number' ? link.sortOrder : 0
						}]
					})
				))
				updateIntegration('bookmarks', 'ready')
			})
			.catch(() => updateIntegration('bookmarks', 'unavailable'))

		void fetch('/api/nostar/repositories?limit=1000', { credentials: 'same-origin', cache: 'no-store' })
			.then(async response => {
				if (!response.ok) throw new Error('GitHub unavailable')
				const body = (await response.json()) as { repositories?: unknown }
				const list = Array.isArray(body.repositories) ? body.repositories : []
				setRepositories(
					list.flatMap(item => {
						if (!item || typeof item !== 'object') return []
						const repository = item as Record<string, unknown>
						const url = validWebUrl(repository.html_url)
						if (typeof repository.id !== 'number' || typeof repository.full_name !== 'string' || !url) return []
						return [
							{
								id: repository.id,
								full_name: repository.full_name,
								description: typeof repository.description === 'string' ? repository.description : null,
								html_url: url,
								language: typeof repository.language === 'string' ? repository.language : null,
								stargazers_count: typeof repository.stargazers_count === 'number' ? repository.stargazers_count : 0
							}
						]
					})
				)
				updateIntegration('github', 'ready')
			})
			.catch(() => updateIntegration('github', 'unavailable'))

	}

	const loadWorkbenchNavigation = async () => {
		try {
			const response = await fetch('/api/navigation/admin', { credentials: 'same-origin', cache: 'no-store' })
			if (!response.ok) return
			const value = apiData(await response.json()) as { site?: { settings?: unknown } } | null
			setWorkbenchNavigation(normalizeWorkbenchNavigation(value?.site?.settings))
		} catch {
			// Defaults keep the switcher usable while the navigation service is unavailable.
		}
	}

	const writePlannerMeta = (meta: PlannerSyncMeta) => {
		plannerMetaRef.current = meta
		localStorage.setItem(PLANNER_SYNC_STORAGE_KEY, JSON.stringify(meta))
	}

	/** Folds a server copy into this browser: unsaved local edits are merged, never dropped. */
	const applyRemotePlanner = (remote: RemotePlanner) => {
		const meta = plannerMetaRef.current
		if (!meta) return
		const local = plannerRef.current
		if (legacyPlannerCacheRef.current) {
			legacyPlannerCacheRef.current = false
			if (remote.updatedAt !== null) meta.base = local
		}
		const merged = hasLocalChanges(meta, local) ? mergePlanner(meta.base, local, remote) : { tasks: remote.tasks, events: remote.events }
		writePlannerMeta({ ...meta, base: { tasks: remote.tasks, events: remote.events }, baseUpdatedAt: remote.updatedAt })
		plannerRef.current = merged
		setTasks(merged.tasks)
		setEvents(merged.events)
		setPlannerSyncReady(true)
	}

	const loadPlanner = async () => {
		// A pending or running save reconciles through the server's conflict answer instead.
		if (plannerSavingRef.current || plannerSaveTimerRef.current) return
		try {
			const response = await fetch('/api/admin/nodesk/planner', { credentials: 'same-origin', cache: 'no-store' })
			if (!response.ok) return
			const remote = readRemotePlanner(apiData(await response.json()))
			if (!remote || plannerSavingRef.current || plannerSaveTimerRef.current) return
			applyRemotePlanner(remote)
		} catch {
			// Offline: keep working from the local cache; focus, reconnecting and the poll retry.
		}
	}

	const flushPlanner = async () => {
		plannerSaveTimerRef.current = 0
		if (plannerSavingRef.current) {
			plannerResaveRef.current = true
			return
		}
		const meta = plannerMetaRef.current
		const snapshot = plannerRef.current
		if (!meta || !hasLocalChanges(meta, snapshot)) return
		plannerSavingRef.current = true
		try {
			const response = await fetch('/api/admin/nodesk/planner', {
				method: 'PUT',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...snapshot, baseUpdatedAt: meta.baseUpdatedAt })
			})
			const body = apiData(await response.json().catch(() => null))
			if (response.status === 409) {
				// Another tab or device saved first: merge with its copy, and the merge is saved next.
				const remote = readRemotePlanner(body)
				if (remote) applyRemotePlanner(remote)
				plannerResaveRef.current = true
				return
			}
			if (!response.ok) throw new Error(`HTTP ${response.status}`)
			const saved = readRemotePlanner(body)
			writePlannerMeta({ ...meta, base: snapshot, baseUpdatedAt: saved?.updatedAt ?? null })
			setPlannerSyncFailed(false)
		} catch {
			setPlannerSyncFailed(true)
		} finally {
			plannerSavingRef.current = false
			if (plannerResaveRef.current) {
				plannerResaveRef.current = false
				if (!plannerSaveTimerRef.current) plannerSaveTimerRef.current = window.setTimeout(() => void flushPlanner(), PLANNER_SAVE_DELAY_MS)
			}
		}
	}

	const saveQuickEntriesVisibility = async (visible: boolean) => {
		const response = await fetch('/api/admin/nodesk/workbench', {
			method: 'PUT',
			credentials: 'same-origin',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ quickEntriesVisible: visible })
		})
		if (!response.ok) throw new Error(response.status === 403 ? '只有管理员可以修改此设置。' : '快捷入口设置保存失败。')
		setWorkbenchNavigation(current => ({ ...current, quickEntriesVisible: visible }))
	}

	const saveQuickEntries = async (entries: WorkbenchAppEntry[]) => {
		const response = await fetch('/api/admin/nodesk/workbench', {
			method: 'PUT',
			credentials: 'same-origin',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ navigationEntries: entries })
		})
		if (!response.ok) throw new Error(response.status === 403 ? '只有管理员可以修改此设置。' : '快捷应用保存失败。')
		setWorkbenchNavigation(current => ({ ...current, entries }))
	}

	useEffect(() => {
		setDimmed(localStorage.getItem(DIM_STORAGE_KEY) === 'true')
		setPetPrefs(readPetPrefs(localStorage.getItem(PET_PREFS_KEY), localStorage.getItem(LEGACY_PET_KEY)))
	}, [])

	useEffect(() => {
		overviewRequestRef.current += 1
		setOverviewResponse(null)
		setTodayFilter('all')
		setTodayRefreshing(false)
		setTodayRefreshError(false)
		setTodayLoadedAt('')
		if (!privateWorkbenchVisible) {
			setStorageReady(false)
			setPlannerSyncReady(false)
			window.clearTimeout(plannerSaveTimerRef.current)
			plannerSaveTimerRef.current = 0
			plannerMetaRef.current = null
			setTasks([])
			setEvents([])
			setTaskTitle('')
			setEventTitle('')
			setBookmarks([])
			setRepositories([])
			setNotifications([])
			setNotificationUnreadCount(0)
			setWorkbenchNavigation(normalizeWorkbenchNavigation(null))
			setActivePanel(null)
			setSearchOpen(false)
			setSearchQuery('')
			setSettingsOpen(false)
			setNotificationIslandExpanded(false)
			return
		}

		// The cache belongs to one account; another account's tasks are never shown or uploaded here.
		const rawMeta = localStorage.getItem(PLANNER_SYNC_STORAGE_KEY)
		const meta = readSyncMeta(rawMeta, userId ?? '')
		const otherAccount = !meta && rawMeta !== null
		legacyPlannerCacheRef.current = !meta && !otherAccount
		const localPlanner = otherAccount
			? { tasks: [], events: [] }
			: { tasks: parseStored(TASKS_STORAGE_KEY, normalizeTasks), events: parseStored(EVENTS_STORAGE_KEY, normalizeEvents) }
		writePlannerMeta(meta ?? { userId: userId ?? '', base: null, baseUpdatedAt: null })
		plannerRef.current = localPlanner
		setTasks(localPlanner.tasks)
		setEvents(localPlanner.events)
		setStorageReady(true)
		void loadPlanner()
		void loadIntegrations()
		void loadWorkbenchNavigation()
		const refreshNotifications = () => {
			void loadNotifications()
			void loadOverview(false)
			void loadPlanner()
		}
		const onNotificationsChanged = (event: Event) => {
			if (event instanceof CustomEvent && event.detail === 'nodesk') return
			void loadNotifications(false)
		}
		const pollTimer = window.setInterval(refreshNotifications, 5 * 60 * 1000)
		const retryPlanner = () => void loadPlanner()
		window.addEventListener('focus', refreshNotifications)
		window.addEventListener('online', retryPlanner)
		window.addEventListener('nono:notifications-changed', onNotificationsChanged)
		// Other integrations refresh on demand; notifications additionally follow the homepage cadence.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		return () => {
			window.clearInterval(pollTimer)
			window.removeEventListener('focus', refreshNotifications)
			window.removeEventListener('online', retryPlanner)
			window.removeEventListener('nono:notifications-changed', onNotificationsChanged)
		}
	}, [privateWorkbenchVisible, userId])

	useEffect(() => {
		if (!storageReady) return
		localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks))
	}, [storageReady, tasks])

	useEffect(() => {
		if (!storageReady) return
		localStorage.setItem(EVENTS_STORAGE_KEY, JSON.stringify(events))
	}, [events, storageReady])

	useEffect(() => {
		if (!plannerSyncReady || !hasLocalChanges(plannerMetaRef.current, { tasks, events })) return
		window.clearTimeout(plannerSaveTimerRef.current)
		plannerSaveTimerRef.current = window.setTimeout(() => void flushPlanner(), PLANNER_SAVE_DELAY_MS)
		// flushPlanner reads the latest state through refs.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [events, plannerSyncReady, tasks])

	useEffect(() => {
		const tick = () => setNow(new Date())
		tick()
		const interval = window.setInterval(tick, 1_000)
		return () => {
			window.clearInterval(interval)
		}
	}, [])

	useEffect(() => {
		if (!activePanel) return
		const closePanelFromOutside = (event: PointerEvent) => {
			const target = event.target
			if (!(target instanceof Node)) return
			if (target instanceof Element && target.closest('[data-ambient-floating]')) return
			if (panelRef.current?.contains(target) || dockRef.current?.contains(target)) return
			setActivePanel(null)
		}
		document.addEventListener('pointerdown', closePanelFromOutside)
		return () => document.removeEventListener('pointerdown', closePanelFromOutside)
	}, [activePanel])

	useEffect(() => {
		let saved: unknown = null
		try {
			saved = JSON.parse(localStorage.getItem(FOCUS_STORAGE_KEY) || 'null')
		} catch {
			// A corrupt entry just starts a fresh timer.
		}
		const restored = restoreFocus(saved, Date.now())
		setFocusMinutes(restored.minutes)
		setFocusRemaining(restored.remaining)
		setFocusEndsAt(restored.endsAt)
		setFocusRunning(restored.running)
		if (restored.finishedWhileAway) toast('专注已在你离开时结束')
		setFocusRestored(true)
	}, [])

	useEffect(() => {
		if (!focusRestored) return
		localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify({ minutes: focusMinutes, remaining: focusRemaining, endsAt: focusEndsAt }))
		// The countdown itself is derived from endsAt, so it is not persisted on every tick.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [focusRestored, focusMinutes, focusRunning, focusEndsAt, focusRunning ? null : focusRemaining])

	useEffect(() => {
		if (!focusRunning || focusEndsAt === null) return
		const tick = () => {
			const left = focusSecondsLeft(focusEndsAt, Date.now())
			setFocusRemaining(left)
			if (left > 0) return
			setFocusRunning(false)
			setFocusEndsAt(null)
			finishFocus()
		}
		tick()
		const timerId = window.setInterval(tick, 500)
		document.addEventListener('visibilitychange', tick)
		return () => {
			window.clearInterval(timerId)
			document.removeEventListener('visibilitychange', tick)
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [focusRunning, focusEndsAt])

	useEffect(() => {
		let quietTimer = 0
		let deepTimer = 0
		const wake = () => {
			setIdleDepth('awake')
			window.clearTimeout(quietTimer)
			window.clearTimeout(deepTimer)
			quietTimer = window.setTimeout(() => setIdleDepth('quiet'), 90_000)
			deepTimer = window.setTimeout(() => setIdleDepth('deep'), 300_000)
		}
		const events: Array<keyof WindowEventMap> = ['pointerdown', 'pointermove', 'keydown', 'touchstart']
		events.forEach(event => window.addEventListener(event, wake, { passive: true }))
		wake()
		return () => {
			events.forEach(event => window.removeEventListener(event, wake))
			window.clearTimeout(quietTimer)
			window.clearTimeout(deepTimer)
		}
	}, [])

	useEffect(() => {
		const onPointerMove = (event: PointerEvent) => {
			if (reducedMotion) return
			pointerX.set((event.clientX / window.innerWidth - 0.5) * 16)
			pointerY.set((event.clientY / window.innerHeight - 0.5) * 16)
		}
		window.addEventListener('pointermove', onPointerMove, { passive: true })
		return () => window.removeEventListener('pointermove', onPointerMove)
	}, [pointerX, pointerY, reducedMotion])

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
				if (!privateWorkbenchVisible) return
				event.preventDefault()
				setSearchOpen(true)
			}
			// A nested popover that handles Escape itself (the date picker) marks it as handled.
			if (event.key === 'Escape' && !event.defaultPrevented) {
				setSearchOpen(false)
				setActivePanel(null)
				setNotificationIslandExpanded(false)
			}
		}
		const onFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement))
		window.addEventListener('keydown', onKeyDown)
		document.addEventListener('fullscreenchange', onFullscreen)
		return () => {
			window.removeEventListener('keydown', onKeyDown)
			document.removeEventListener('fullscreenchange', onFullscreen)
		}
	}, [privateWorkbenchVisible])

	useEffect(() => {
		if (!searchOpen) return
		// Closing returns focus to whatever opened the search (the bar, the phone button or ⌘K's target).
		const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
		const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus())
		return () => {
			window.cancelAnimationFrame(frame)
			if (previouslyFocused?.isConnected) previouslyFocused.focus()
		}
	}, [searchOpen])

	const shanghaiClock = getShanghaiClockParts(now)
	const incompleteTasks = useMemo(() => tasks.filter(task => !task.completed), [tasks])
	const upcomingEvents = useMemo(() => events.filter(event => `${event.date} ${event.time}` >= `${localDateKey(now)} ${shanghaiClock.hour}:${shanghaiClock.minute}`), [events, now, shanghaiClock.hour, shanghaiClock.minute])
	const upcomingItems = useMemo(() => selectUpcomingItems(incompleteTasks, upcomingEvents, 3), [incompleteTasks, upcomingEvents])
	const upcomingCountLabel = [
		incompleteTasks.length ? `${incompleteTasks.length} 项任务` : '',
		upcomingEvents.length ? `${upcomingEvents.length} 项日程` : ''
	].filter(Boolean).join(' · ') || '暂无安排'

	const searchItems = useMemo<WorkbenchSearchItem[]>(
		() => [
			...incompleteTasks.map(task => ({ id: `task:${task.id}`, kind: 'task' as const, title: task.title, subtitle: '任务' })),
			...events.map(event => ({ id: `event:${event.id}`, kind: 'event' as const, title: event.title, subtitle: `${event.date} · ${event.time}` })),
			...bookmarks.map(item => ({ id: `bookmark:${item.id}`, kind: 'bookmark' as const, title: item.name, subtitle: '书签', href: item.url })),
			...repositories.map(item => ({ id: `repository:${item.id}`, kind: 'repository' as const, title: item.full_name, subtitle: 'GitHub', href: item.html_url })),
		],
		[bookmarks, events, incompleteTasks, repositories]
	)
	const [bookmarkHits, setBookmarkHits] = useState<WorkbenchSearchItem[] | null>(null)
	useEffect(() => {
		setBookmarkHits(null)
		const query = searchQuery.trim()
		if (!query) return
		const controller = new AbortController()
		const timer = window.setTimeout(() => {
			fetch(`/api/admin/links/search?q=${encodeURIComponent(query)}&limit=8`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
				.then(async response => {
					if (!response.ok) throw new Error('Bookmark search unavailable')
					setBookmarkHits(bookmarkSearchResults(apiData(await response.json())))
				})
				.catch(() => undefined)
		}, 200)
		return () => {
			window.clearTimeout(timer)
			controller.abort()
		}
	}, [searchQuery])
	const searchResults = useMemo(() => mergeWorkbenchResults(searchQuery, searchItems, bookmarkHits), [bookmarkHits, searchItems, searchQuery])

	const visibleTodayRows = useMemo(
		() => (todayOverview ? filterTodayRows(todayOverview.rows, todayFilter) : []),
		[todayFilter, todayOverview]
	)

	const togglePanel = (panel: PanelId) => {
		setSearchOpen(false)
		setActivePanel(current => (current === panel ? null : panel))
	}

	const recordBookmarkClick = (id: number) => {
		setBookmarks(current => sortCommonBookmarks(current.map(item => item.id === id
			? { ...item, clickCount: item.clickCount + 1, lastClickedAt: new Date().toISOString() }
			: item)))
		void fetch(`/api/navigation/admin/links/${id}/click`, {
			method: 'POST',
			credentials: 'same-origin',
			keepalive: true
		}).catch(() => undefined)
	}

	const markNotificationRead = (item: NotificationItem) => {
		if (item.read) return
		notificationRequestRef.current += 1
		setNotifications(current => current.map(entry => entry.key === item.key ? { ...entry, read: true } : entry))
		setNotificationUnreadCount(current => Math.max(0, current - 1))
		void fetch(`/api/admin/notifications/${encodeURIComponent(item.key)}/read`, {
			method: 'PUT',
			credentials: 'same-origin',
			keepalive: true,
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ read: true })
		}).then(response => {
			if (!response.ok) throw new Error('Notification update failed')
			window.dispatchEvent(new CustomEvent('nono:notifications-changed', { detail: 'nodesk' }))
		}).catch(() => void loadNotifications(false))
	}

	const dismissNotification = (item: NotificationItem) => {
		notificationRequestRef.current += 1
		setNotifications(current => current.filter(entry => entry.key !== item.key))
		if (!item.read) setNotificationUnreadCount(current => Math.max(0, current - 1))
		void fetch(`/api/admin/notifications/${encodeURIComponent(item.key)}`, { method: 'DELETE', credentials: 'same-origin' })
			.then(response => {
				if (!response.ok) throw new Error('Notification dismiss failed')
				window.dispatchEvent(new CustomEvent('nono:notifications-changed', { detail: 'nodesk' }))
			})
			.catch(() => void loadNotifications(false))
	}

	const markAllNotificationsRead = () => {
		notificationRequestRef.current += 1
		setNotifications(current => current.map(entry => ({ ...entry, read: true })))
		setNotificationUnreadCount(0)
		void fetch('/api/admin/notifications/mark-all-read', { method: 'POST', credentials: 'same-origin' })
			.then(response => {
				if (!response.ok) throw new Error('Notification update failed')
				window.dispatchEvent(new CustomEvent('nono:notifications-changed', { detail: 'nodesk' }))
			})
			.catch(() => void loadNotifications(false))
	}

	const addTask = (event: FormEvent) => {
		event.preventDefault()
		const title = taskTitle.trim()
		if (!title) return
		setTasks(current => [{ id: uniqueId('task'), title, completed: false, createdAt: new Date().toISOString() }, ...current])
		setTaskTitle('')
	}

	const addEvent = (event: FormEvent) => {
		event.preventDefault()
		const title = eventTitle.trim()
		if (!title || !eventDate || !eventTime) return
		setEvents(current => normalizeEvents([...current, { id: uniqueId('event'), title, date: eventDate, time: eventTime }]))
		setEventTitle('')
	}

	const finishFocus = () => {
		setFocusAnnouncement('专注结束，休息一下吧')
		toast.success('专注结束，休息一下吧')
		playFocusChime()
		if ('Notification' in window && Notification.permission === 'granted') {
			new Notification('NoDesk 专注结束', { body: `${focusMinutes} 分钟的专注完成了，起来活动一下吧。`, tag: 'nodesk-focus' })
		}
	}

	const toggleFocus = () => {
		if (focusRunning) {
			setFocusRemaining(focusEndsAt === null ? focusRemaining : focusSecondsLeft(focusEndsAt, Date.now()))
			setFocusEndsAt(null)
			setFocusRunning(false)
			setFocusAnnouncement('专注已暂停')
			return
		}
		const seconds = nextFocusDuration(focusRemaining, focusMinutes)
		setFocusRemaining(seconds)
		setFocusEndsAt(Date.now() + seconds * 1000)
		setFocusRunning(true)
		setFocusAnnouncement(`开始专注 ${Math.ceil(seconds / 60)} 分钟`)
		// Asked on a click, as browsers require; the end-of-session notice uses it.
		if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission()
	}

	const chooseFocusPreset = (minutes: number) => {
		setFocusEndsAt(null)
		setFocusRunning(false)
		setFocusMinutes(minutes)
		setFocusRemaining(minutes * 60)
	}

	const toggleDim = () => {
		setDimmed(current => {
			localStorage.setItem(DIM_STORAGE_KEY, String(!current))
			return !current
		})
	}

	const changePetVisible = (id: keyof PetPrefs, visible: boolean) => {
		const next = { ...petPrefs, [id]: visible }
		localStorage.setItem(PET_PREFS_KEY, JSON.stringify(next))
		setPetPrefs(next)
	}

	const toggleFullscreen = async () => {
		if (document.fullscreenElement) await document.exitFullscreen()
		else await document.documentElement.requestFullscreen()
	}

	const activateSearchResult = (item: WorkbenchSearchItem) => {
		setSearchOpen(false)
		setSearchQuery('')
		if (item.href) {
			if (item.kind === 'bookmark') recordBookmarkClick(Number(item.id.slice('bookmark:'.length)))
			window.open(item.href, '_blank', 'noopener,noreferrer')
			return
		}
		setActivePanel(item.kind === 'event' ? 'calendar' : 'tasks')
	}

	/** The search is modal, so Tab cycles through its own controls instead of the page behind it. */
	const trapSearchFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
		if (event.key !== 'Tab') return
		const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled)'))
		const first = focusable[0]
		const last = focusable[focusable.length - 1]
		if (!first || !last) return
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault()
			last.focus()
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault()
			first.focus()
		}
	}

	const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
		if (event.key === 'Enter' && searchResults[0]) activateSearchResult(searchResults[0])
	}

	return (
		<section
			ref={workbenchRef}
			className='ambient-workbench'
			data-idle={idleDepth}
			data-dimmed={dimmed ? 'true' : 'false'}
			data-session={initialized ? 'ready' : 'loading'}
			data-panel={activePanel ? 'open' : 'closed'}
			data-app-dock={privateWorkbenchVisible && workbenchNavigation.quickEntriesVisible ? 'true' : 'false'}
			data-wallpaper={wallpaperReady ? 'ready' : 'loading'}
			style={wallpaperReady ? ({ '--ambient-wallpaper-url': `url("${WALLPAPER_URL}")` } as React.CSSProperties) : undefined}>
			<motion.div className='ambient-wallpaper-parallax' style={{ x: wallpaperX, y: wallpaperY }} aria-hidden='true'>
				<div className='ambient-wallpaper' />
			</motion.div>
			<div className='ambient-contrast-scrim' aria-hidden='true' />

			<header className='ambient-topbar ambient-wakeable'>
				<div className='ambient-brand'>
					<span className='ambient-brand-mark' aria-hidden='true'><CloudSun size={21} strokeWidth={1.8} /></span>
					<strong>NoDesk</strong>
					<span className='ambient-status-dot' aria-hidden='true' />
					<span className='ambient-status-copy'>就绪</span>
				</div>


				{privateWorkbenchVisible && <div className='ambient-top-center'>
					<AmbientNotificationIsland
						notifications={notifications}
						unreadCount={notificationUnreadCount}
						ready={integrationState.notifications === 'ready'}
						expanded={notificationIslandExpanded}
						onExpandedChange={setNotificationIslandExpanded}
						onRead={markNotificationRead}
						onDismiss={dismissNotification}
						onReadAll={markAllNotificationsRead}
						onOpenAll={() => {
							setActivePanel(null)
							setSettingsInitialTab('notifications')
							setSettingsOpen(true)
						}}
						reducedMotion={Boolean(reducedMotion)}
					/>
					<button type='button' className='ambient-command-trigger' data-pet-terrain='search' onClick={() => setSearchOpen(true)} aria-label='打开快速搜索'>
						<Search size={17} strokeWidth={1.8} />
						<span>快速搜索与执行...</span>
						<kbd>⌘ K</kbd>
					</button>
				</div>}

				<div className='ambient-top-actions'>
					{privateWorkbenchVisible && <>
						<button type='button' className='ambient-icon-button ambient-phone-only' onClick={() => setSearchOpen(true)} title='快速搜索' aria-label='打开快速搜索'>
							<Search size={20} />
						</button>
					</>}
					{initialized && !isAuth && <a className='ambient-login-button' href={`/login?next=${encodeURIComponent(`${BASE_PATH}/`)}`} aria-label='登录 NoNo'>
						<LogIn size={17} />
						<span>登录</span>
					</a>}
					<span className='ambient-compact-date' suppressHydrationWarning>{new Intl.DateTimeFormat('zh-CN', { timeZone: SHANGHAI_TIME_ZONE, month: 'long', day: 'numeric', weekday: 'short' }).format(now)}</span>
					<button type='button' className='ambient-icon-button' onClick={toggleDim} title={dimmed ? '调亮画面' : '柔和画面'} aria-label={dimmed ? '调亮画面' : '柔和画面'}>
						{dimmed ? <SunMedium size={20} /> : <Moon size={20} />}
					</button>
					<button type='button' className='ambient-icon-button ambient-wide-only' onClick={() => void toggleFullscreen()} title={isFullscreen ? '退出全屏' : '进入全屏'} aria-label={isFullscreen ? '退出全屏' : '进入全屏'}>
						{isFullscreen ? <Minimize2 size={20} /> : <Maximize2 size={20} />}
					</button>
				</div>
			</header>

			<main className='ambient-center-stage'>
				<motion.div className='ambient-clock-stack' initial={reducedMotion ? false : { opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}>
					<div className='ambient-time-zone'><span aria-hidden='true' />上海时间 · UTC+8</div>
					<time className='ambient-time' suppressHydrationWarning data-pet-terrain='clock' dateTime={`${shanghaiClock.hour}:${shanghaiClock.minute}:${shanghaiClock.second}`} aria-label={`上海时间 ${shanghaiClock.hour} 时 ${shanghaiClock.minute} 分 ${shanghaiClock.second} 秒`}>
						<FlipClockUnit value={shanghaiClock.hour} reducedMotion={reducedMotion} />
						<i aria-hidden='true'>:</i>
						<FlipClockUnit value={shanghaiClock.minute} reducedMotion={reducedMotion} />
						<i aria-hidden='true'>:</i>
						<FlipClockUnit value={shanghaiClock.second} reducedMotion={reducedMotion} />
					</time>
					<p className='ambient-date' suppressHydrationWarning>{new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(now)}</p>
					<p className='ambient-greeting' suppressHydrationWarning>{greetingForHour(shanghaiClock.hourNumber)}</p>

					{privateWorkbenchVisible && (focusRunning ? (
						<button type='button' className='ambient-now ambient-now-focus' data-pet-terrain='upcoming' onClick={() => togglePanel('focus')} aria-label={`正在专注：${formatFocusDuration(focusRemaining)}`}>
							<span className='ambient-now-label'>正在专注</span>
							<strong>{formatFocusDuration(focusRemaining)}</strong>
							<span className='ambient-now-detail'>
								<span className='ambient-now-indicator'><Timer size={16} /></span>
								{focusMinutes} 分钟节奏
								<ArrowUpRight size={16} />
							</span>
						</button>
					) : (
						<section className='ambient-now ambient-now-list' data-pet-terrain='upcoming' aria-label='接下来'>
							<div className='ambient-now-heading'><span className='ambient-now-label'>接下来</span><span>{upcomingCountLabel}</span></div>
							<div className='ambient-now-items'>
								{upcomingItems.length ? upcomingItems.map(item => {
									const panel = item.kind === 'task' ? 'tasks' : 'calendar'
									const Icon = item.kind === 'task' ? ListTodo : CalendarDays
									return <button type='button' className='ambient-now-row' key={`${item.kind}:${item.id}`} onClick={() => togglePanel(panel)} aria-label={`${item.kind === 'task' ? '任务' : '日程'}：${item.title}`}>
										<span className={`ambient-now-row-icon is-${item.kind}`}><Icon size={15} /></span>
										<span><strong>{item.title}</strong><small>{item.detail}</small></span>
										<ArrowUpRight size={14} />
									</button>
								}) : (
									<button type='button' className='ambient-now-row is-empty' onClick={() => togglePanel('tasks')}>
										<span className='ambient-now-row-icon'><Circle size={10} /></span>
										<span><strong>此刻没有安排</strong><small>留白也是计划的一部分</small></span>
										<ArrowUpRight size={14} />
									</button>
								)}
							</div>
						</section>
					))}
				</motion.div>
			</main>

			<AnimatePresence>
				{privateWorkbenchVisible && activePanel && (
					<motion.section
						key={activePanel}
						ref={panelRef}
						className='ambient-panel ambient-wakeable'
						data-pet-terrain='panel'
						initial={reducedMotion ? { x: '-50%' } : { opacity: 0, x: '-50%', y: 18, scale: 0.98 }}
						animate={{ opacity: 1, x: '-50%', y: 0, scale: 1 }}
						exit={reducedMotion ? { opacity: 0, x: '-50%' } : { opacity: 0, x: '-50%', y: 12, scale: 0.985 }}
						transition={{ duration: reducedMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
						aria-label={activePanel === 'today' ? copy('今日面板', 'Today') : `${panelTitle(activePanel)}面板`}>
						<div className='ambient-panel-heading'>
							<h2>{activePanel === 'today' ? copy('今日', 'Today') : panelTitle(activePanel)}</h2>
							<div className='ambient-panel-tools'>
								{activeDockItem?.shortcutHref && activeDockItem.shortcutLabel && (
									<a className='ambient-small-icon' href={activeDockItem.shortcutHref} title={activeDockItem.shortcutLabel} aria-label={activeDockItem.shortcutLabel}>
										<ArrowUpRight size={17} />
									</a>
								)}
								{(['today', 'bookmarks', 'github'] as PanelId[]).includes(activePanel) && (
									<button
										type='button'
										className={`ambient-small-icon ${activePanel === 'today' && todayRefreshing ? 'is-spinning' : ''}`}
										onClick={() => void (activePanel === 'today' ? loadOverview(false) : loadIntegrations())}
										aria-busy={activePanel === 'today' ? todayRefreshing : undefined}
										title={copy('刷新数据', 'Refresh')}
										aria-label={copy('刷新数据', 'Refresh')}>
										<RefreshCw size={16} />
									</button>
								)}
							</div>
						</div>

						<div className='ambient-panel-body'>
							{activePanel === 'today' && (
								integrationState.today === 'loading' && !todayOverview ? (
									<div className='ambient-loading' role='status' aria-label={copy('正在载入', 'Loading')}><i /><i /><i /></div>
								) : !todayOverview ? (
									<div className='ambient-today-empty is-unavailable' role='status'>
										<AlertTriangle size={18} />
										<p>{copy('暂时无法读取今日概览，请确认已登录 NoNo 管理员账户或稍后重试。', 'Today is unavailable. Check your administrator session or try again later.')}</p>
										<button type='button' className='ambient-today-ghost-btn' onClick={() => void loadOverview(true)}>{copy('重新加载', 'Reload')}</button>
									</div>
								) : (
									<div className='ambient-today-shell'>
										<div className='ambient-today-bar'>
											<div className='ambient-today-summary' aria-label={copy('优先级统计', 'Priorities')}>
												{todayOverview.counts.critical > 0 && <span className='ambient-today-pill is-critical'>{copy('紧急', 'Urgent')} {todayOverview.counts.critical}</span>}
												{todayOverview.counts.warning > 0 && <span className='ambient-today-pill is-warning'>{copy('需关注', 'Attention')} {todayOverview.counts.warning}</span>}
												{todayOverview.counts.unavailable > 0 && <span className='ambient-today-pill is-muted'>{copy('读取失败', 'Unavailable')} {todayOverview.counts.unavailable}</span>}
												{todayOverview.counts.critical === 0 && todayOverview.counts.warning === 0 && todayOverview.counts.unavailable === 0 && (
													<span className='ambient-today-pill is-ok'>{todayOverview.counts.actionable > 0 ? copy(`${todayOverview.counts.actionable} 项待看`, `${todayOverview.counts.actionable} pending`) : copy('状态平稳', 'No pending items')}</span>
												)}
											</div>
											<div className='ambient-today-tabs' role='group' aria-label={copy('切换今日视图', 'Today filter')}>
												<button type='button' className={todayFilter === 'pending' ? 'is-active' : ''} aria-pressed={todayFilter === 'pending'} onClick={() => setTodayFilter('pending')}>
													{copy('待处理', 'Pending')} <b>{todayOverview.counts.actionable}</b>
												</button>
												<button type='button' className={todayFilter === 'all' ? 'is-active' : ''} aria-pressed={todayFilter === 'all'} onClick={() => setTodayFilter('all')}>
													{copy('全部', 'All')} <b>{todayOverview.counts.total}</b>
												</button>
											</div>
										</div>

										<div className='ambient-today-meta'>
											<span>{todayRefreshing ? copy('正在刷新概览…', 'Refreshing…') : `${copy('更新于', 'Updated')} ${todayOverview.generatedAtLabel || todayLoadedAt}`}</span>
											{todayRefreshError && (
												<span className='ambient-today-refresh-error' role='status'>
													{copy('刷新失败，当前显示上次结果', 'Refresh failed. Showing the last result.')}
													<button type='button' onClick={() => void loadOverview(false)}>{copy('重试', 'Retry')}</button>
												</span>
											)}
										</div>

										{visibleTodayRows.length ? (
											<div className='ambient-today-list'>
												{visibleTodayRows.map(row => (
													<a
														key={row.id}
														className='ambient-today-row'
														data-tone={row.tone}
														data-actionable={row.actionable ? 'true' : 'false'}
														href={row.href}
														onClick={event => {
															if ((row.id === 'notifications' || row.id === 'backup') && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
																event.preventDefault()
																setActivePanel(null)
																setSettingsInitialTab(row.id === 'notifications' ? 'notifications' : 'backups')
																setSettingsOpen(true)
															}
														}}>
														<span className={`ambient-today-icon ambient-today-${row.tone}`} aria-hidden='true'><TodayRowIcon id={row.id} /></span>
														<span className='ambient-today-copy'>
															<span className='ambient-today-head'>
																<strong>{row.title}</strong>
																<span className={`ambient-today-badge is-${row.tone}`}>{row.badge}</span>
															</span>
															<small className='ambient-today-desc'>{row.subtitle}</small>
															{row.meta && <span className='ambient-today-detail'>{row.meta}</span>}
														</span>
														<span className='ambient-today-action'>
															<span>{row.actionLabel}</span>
															<ArrowUpRight size={14} />
														</span>
													</a>
												))}
											</div>
										) : (
											<div className='ambient-today-empty' role='status'>
												{todayOverview.counts.unavailable > 0 ? (
													<>
														<AlertTriangle size={17} />
														<p>{copy(`暂无已确认的待处理事项，但有 ${todayOverview.counts.unavailable} 个模块暂时无法读取。`, `No confirmed tasks. ${todayOverview.counts.unavailable} sections unavailable.`)}</p>
														<button type='button' className='ambient-today-ghost-btn' onClick={() => setTodayFilter('all')}>{copy('查看全部状态', 'Show all')}</button>
													</>
												) : (
													<>
														<CheckCircle2 size={17} />
														<p>{copy('此刻没有待处理事项，各模块均处于平稳状态。', 'No pending items.')}</p>
														<button type='button' className='ambient-today-ghost-btn' onClick={() => setTodayFilter('all')}>{copy(`查看全部 ${todayOverview.counts.total} 项`, `Show all ${todayOverview.counts.total}`)}</button>
													</>
												)}
											</div>
										)}
									</div>
								)
							)}

							{activePanel === 'bookmarks' && <IntegrationList state={integrationState.bookmarks} empty='还没有可显示的书签。' unavailable='登录 NoNo 后即可在这里查看书签。'>
								{bookmarks.slice(0, 7).map(item => <ExternalRow key={item.id} title={item.name} subtitle={item.clickCount ? `${item.clickCount} 次打开 · ${item.description || new URL(item.url).hostname}` : item.description || new URL(item.url).hostname} href={item.url} icon={<Bookmark size={17} />} onActivate={() => recordBookmarkClick(item.id)} />)}
							</IntegrationList>}

							{activePanel === 'github' && <IntegrationList state={integrationState.github} empty='NoStar 中还没有仓库。' unavailable='登录 NoNo 后即可读取 NoStar 仓库。'>
								{repositories.slice(0, 7).map(item => <ExternalRow key={item.id} title={item.full_name} subtitle={[item.language, `${(item.stargazers_count || 0).toLocaleString('zh-CN')} 星标`].filter(Boolean).join(' · ')} href={item.html_url} icon={<Github size={17} />} />)}
							</IntegrationList>}

							{activePanel === 'more' && (
								<div className='ambient-more-grid'>
									<h3>工具</h3>
									{DOCK_ITEMS.filter(item => item.placement === 'secondary').map(item => {
										const Icon = item.icon
										return <button type='button' key={item.id} onClick={() => {
											if (item.id === 'settings') {
												setActivePanel(null)
												setSettingsInitialTab('desktop')
												setSettingsOpen(true)
												return
											}
											setActivePanel(item.id as PanelId)
										}}>
											<span className='ambient-dock-icon'><Icon size={22} strokeWidth={1.75} /></span>
											<span>{item.label}</span>
										</button>
									})}
									{workbenchNavigation.quickEntriesVisible && <h3>打开应用</h3>}
									{workbenchNavigation.quickEntriesVisible && dockEntries.map(entry => <a key={entry.id} href={entry.url} target={entry.openInNewTab ? '_blank' : undefined} rel={entry.openInNewTab ? 'noreferrer' : undefined}>
										<span className='ambient-dock-icon'><AppEntryIcon entry={entry} /></span>
										<span>{entry.label}</span>
									</a>)}
								</div>
							)}

							{(['tasks', 'calendar'] as PanelId[]).includes(activePanel) && plannerSyncFailed && (
								<p className='ambient-sync-note' role='status'>暂时无法同步到服务器，改动已保存在本机，恢复连接后会自动同步。</p>
							)}

							{activePanel === 'tasks' && (
								<div className='ambient-local-tool'>
									<form className='ambient-add-row' onSubmit={addTask}>
										<input value={taskTitle} onChange={event => setTaskTitle(event.target.value)} placeholder='添加一件要做的事' maxLength={180} aria-label='任务标题' />
										<button type='submit' className='ambient-add-button' aria-label='添加任务'><Plus size={18} /></button>
									</form>
									<div className='ambient-list'>
										{tasks.length ? tasks.map(task => (
											<div className={`ambient-task-row ${task.completed ? 'is-complete' : ''}`} key={task.id}>
												<button type='button' className='ambient-check' onClick={() => setTasks(current => toggleTask(current, task.id))} aria-label={task.completed ? `恢复任务 ${task.title}` : `完成任务 ${task.title}`}>{task.completed ? <Check size={15} /> : null}</button>
												<span>{task.title}</span>
												<button type='button' className='ambient-row-action' onClick={() => setTasks(current => current.filter(item => item.id !== task.id))} aria-label={`删除任务 ${task.title}`}><Trash2 size={15} /></button>
											</div>
										)) : <EmptyState copy='今天还没有任务。' />}
									</div>
								</div>
							)}

							{activePanel === 'calendar' && (
								<div className='ambient-local-tool'>
									<form className='ambient-event-form' onSubmit={addEvent}>
										<input className='ambient-event-title' value={eventTitle} onChange={event => setEventTitle(event.target.value)} placeholder='添加日程' maxLength={180} aria-label='日程标题' />
										<AmbientDateTimePicker date={eventDate} time={eventTime} onDateChange={setEventDate} onTimeChange={setEventTime} />
										<button type='submit' className='ambient-add-button' aria-label='添加日程'><Plus size={18} /></button>
									</form>
									<div className='ambient-list'>
										{events.length ? events.map(item => (
											<div className='ambient-event-row' key={item.id}>
												<CalendarDays size={17} />
												<div><strong>{item.title}</strong><span>{item.date} · {item.time}</span></div>
												<button type='button' className='ambient-row-action' onClick={() => setEvents(current => current.filter(event => event.id !== item.id))} aria-label={`删除日程 ${item.title}`}><Trash2 size={15} /></button>
											</div>
										)) : <EmptyState copy='日历仍是一片留白。' />}
									</div>
								</div>
							)}

							{activePanel === 'focus' && (
								<div className='ambient-focus-tool'>
									<div className='ambient-focus-time'>{formatFocusDuration(focusRemaining)}</div>
									<div className='ambient-focus-presets' role='group' aria-label='专注时长'>
										{FOCUS_PRESETS.map(minutes => <button type='button' key={minutes} className={focusMinutes === minutes ? 'is-active' : ''} aria-pressed={focusMinutes === minutes} onClick={() => chooseFocusPreset(minutes)}>{minutes} 分钟</button>)}
									</div>
									<div className='ambient-focus-actions'>
										<button type='button' className='ambient-focus-primary' onClick={toggleFocus}>{focusRunning ? <Pause size={19} /> : <Play size={19} fill='currentColor' />}<span>{focusRunning ? '暂停' : focusRemaining === 0 ? '重新开始' : '开始'}</span></button>
										<button type='button' className='ambient-focus-reset' onClick={() => { setFocusEndsAt(null); setFocusRunning(false); setFocusRemaining(focusMinutes * 60) }} title='重置计时' aria-label='重置计时'><RotateCcw size={18} /></button>
									</div>
								</div>
							)}
						</div>
					</motion.section>
				)}
			</AnimatePresence>

			{privateWorkbenchVisible && workbenchNavigation.quickEntriesVisible && (
				<nav className='ambient-app-dock ambient-wakeable' aria-label='应用快捷入口' data-pet-terrain='appdock'>
					{dockEntries.map(entry => <a key={entry.id} href={entry.url} target={entry.openInNewTab ? '_blank' : undefined} rel={entry.openInNewTab ? 'noreferrer' : undefined} aria-label={entry.label}>
						<span className='ambient-app-entry-icon'><AppEntryIcon entry={entry} /></span>
						<span className='ambient-app-dock-label' aria-hidden='true'>{entry.label}</span>
					</a>)}
				</nav>
			)}

			{privateWorkbenchVisible && <div ref={dockRef} className='ambient-dock-wrap ambient-wakeable'>
				<nav className='ambient-dock' data-pet-terrain='dock' aria-label='工作台工具'>
					{DOCK_ITEMS.map(item => {
						const Icon = item.icon
						const label = item.id === 'today' ? copy('今日', 'Today') : item.label
						const isActive = item.id === 'settings' ? settingsOpen : activePanel === item.id
						const placementClass = item.placement === 'secondary' ? ' is-secondary' : item.placement === 'phone-only' ? ' ambient-phone-only' : ''
						return <button type='button' key={item.id} className={`${isActive ? 'is-active' : ''}${placementClass}`} onClick={() => {
							if (item.id === 'settings') {
								setActivePanel(null)
								setSettingsInitialTab('desktop')
								setSettingsOpen(true)
								return
							}
							togglePanel(item.id)
						}} aria-pressed={isActive} aria-label={label}>
							<span className='ambient-dock-icon'>
								<Icon size={26} strokeWidth={1.75} />
								{item.id === 'today' && todayOverview && (todayOverview.counts.critical > 0 || todayOverview.counts.warning > 0) && (
									<i className={`ambient-dock-badge is-${todayOverview.counts.critical > 0 ? 'critical' : 'warning'}`} aria-hidden='true' />
								)}
							</span>
							<span>{label}</span>
						</button>
					})}
				</nav>
				<div className='ambient-dock-status'>
					<span className='ambient-status-dot' aria-hidden='true' />
					{/* Only starts and ends are announced; a live countdown would be read out every second. */}
					<span className='ambient-sr-only' role='status' aria-live='polite'>{focusAnnouncement}</span>
					<span>{focusRunning ? `专注 ${formatFocusDuration(focusRemaining)}` : `${incompleteTasks.length} 项任务 · ${upcomingEvents.length} 项日程`}</span>
				</div>
			</div>}

			{privateWorkbenchVisible && visiblePets.length > 0 && <DeskPets
				rootRef={workbenchRef}
				species={visiblePets}
				sleepy={idleDepth !== 'awake' || dimmed}
				panelKey={activePanel}
				notificationUnreadCount={notificationUnreadCount}
				upcomingTitle={upcomingItems[0]?.title ?? null}
				focusRunning={focusRunning}
				hour={shanghaiClock.hourNumber}
				reducedMotion={Boolean(reducedMotion)}
				hidden={settingsOpen || searchOpen}
			/>}

			<AmbientSettingsCenter
				open={privateWorkbenchVisible && settingsOpen}
				initialTab={settingsInitialTab}
				onClose={() => setSettingsOpen(false)}
				quickEntriesVisible={workbenchNavigation.quickEntriesVisible}
				onQuickEntriesVisibleChange={saveQuickEntriesVisibility}
				quickEntries={workbenchNavigation.entries}
				onQuickEntriesChange={saveQuickEntries}
				pets={petPrefs}
				onPetChange={changePetVisible}
			/>

			<AnimatePresence>
				{privateWorkbenchVisible && searchOpen && (
					<motion.div className='ambient-search-backdrop' initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={event => { if (event.target === event.currentTarget) setSearchOpen(false) }}>
						<motion.div className='ambient-search-dialog' role='dialog' aria-modal='true' aria-label='快速搜索' initial={reducedMotion ? false : { opacity: 0, y: -12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.985 }} onKeyDown={trapSearchFocus}>
							<div className='ambient-search-input-row'>
								<Search size={20} />
								<input ref={searchInputRef} value={searchQuery} onChange={event => setSearchQuery(event.target.value)} onKeyDown={onSearchKeyDown} placeholder='搜索任务、日程、书签与仓库' aria-label='搜索内容' />
								<button type='button' onClick={() => setSearchOpen(false)} aria-label='关闭搜索'><X size={18} /></button>
							</div>
							<div className='ambient-search-results'>
								{searchResults.length ? searchResults.map(item => <button type='button' key={item.id} onClick={() => activateSearchResult(item)}><span><strong>{item.title}</strong><small>{item.subtitle}</small></span>{item.href ? <ExternalLink size={16} /> : <ArrowUpRight size={16} />}</button>) : <EmptyState copy={searchQuery ? '没有找到匹配内容。' : '输入关键词开始搜索。'} />}
							</div>
							<div className='ambient-search-footer'><span>Enter 打开首项</span><span>Esc 关闭</span></div>
						</motion.div>
					</motion.div>
				)}
			</AnimatePresence>
		</section>
	)
}

/** Two soft tones; audio is a nicety, so any failure (no device, autoplay policy) is ignored. */
function playFocusChime() {
	try {
		const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
		if (!AudioContextClass) return
		const context = new AudioContextClass()
		;[784, 1046.5].forEach((frequency, index) => {
			const start = context.currentTime + index * 0.22
			const oscillator = context.createOscillator()
			const gain = context.createGain()
			oscillator.frequency.value = frequency
			gain.gain.setValueAtTime(0.0001, start)
			gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02)
			gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5)
			oscillator.connect(gain).connect(context.destination)
			oscillator.start(start)
			oscillator.stop(start + 0.55)
		})
		window.setTimeout(() => void context.close(), 1200)
	} catch {
		// Silence is an acceptable fallback.
	}
}

function FlipClockUnit({ value, reducedMotion }: { value: string; reducedMotion: boolean | null }) {
	return <span className='ambient-time-unit' aria-hidden='true'>
		{value.split('').map((digit, index) => (
			<span className='ambient-flip-digit' key={index}>
				<AnimatePresence initial={false}>
					<motion.span
						key={digit}
						className='ambient-flip-digit-value'
						suppressHydrationWarning
						initial={reducedMotion ? false : { opacity: 0, rotateX: -82, y: '-18%' }}
						animate={{ opacity: 1, rotateX: 0, y: '0%' }}
						exit={reducedMotion ? { opacity: 0 } : { opacity: 0, rotateX: 82, y: '18%' }}
						transition={{ duration: reducedMotion ? 0 : 0.34, ease: [0.22, 1, 0.36, 1] }}>
						{digit}
					</motion.span>
				</AnimatePresence>
			</span>
		))}
	</span>
}

function IntegrationList({ state, empty, unavailable, children }: { state: LoadState; empty: string; unavailable: string; children: React.ReactNode }) {
	if (state === 'loading') return <div className='ambient-loading' role='status' aria-label='正在载入'><i /><i /><i /></div>
	if (state === 'unavailable') return <EmptyState copy={unavailable} />
	return <div className='ambient-integration-list'>{Children.count(children) ? children : <EmptyState copy={empty} />}</div>
}

function ExternalRow({ title, subtitle, href, icon, onActivate }: { title: string; subtitle: string; href: string; icon: React.ReactNode; onActivate?: () => void }) {
	return <a className='ambient-external-row' href={href} target={href.startsWith('http') ? '_blank' : undefined} rel={href.startsWith('http') ? 'noreferrer' : undefined} onClick={onActivate}>
		<span className='ambient-row-icon'>{icon}</span>
		<span><strong>{title}</strong><small>{subtitle}</small></span>
		<ArrowUpRight size={16} />
	</a>
}

function EmptyState({ copy }: { copy: string }) {
	return <div className='ambient-empty'><Circle size={15} /><span>{copy}</span></div>
}
