import {
  buildFolderGroups,
  buildQuickSavePayload,
  buildUpdateBookmarkPayload,
  compactBookmarkName,
  findDuplicateLink,
  findFolderGroup,
  normalizeServerUrl,
  preferredFolderId,
  serverOriginPattern,
  tokenExpiryText,
} from '../shared/popup-workflow.js';
import { LOCALE_STORAGE_KEY, getLocale, isLocale, localeFromUiLanguage, setLocale, t } from '../shared/i18n.js';
import { LAST_QUICK_SAVE_KEY, recentQuickSave } from '../shared/quick-save.js';
import { activateConnection, CONNECTION_DRAFT_KEY, CONNECTION_KEYS, connectionDraft, persistConnectionDraft, sameConnection, spaceHeaders } from '../shared/settings-draft.js';
import { SAVED_BADGE_KEY, SAVED_LOOKUP_STALE_MESSAGE } from '../shared/saved-badge.js';

const languageSelect = document.querySelector('#languageSelect');
const settingsPanel = document.querySelector('#settings');
const workflow = document.querySelector('#workflow');
const details = document.querySelector('#details');
const statusEl = document.querySelector('#status');
const statusLine = document.querySelector('.status-line');
const tokenStatusEl = document.querySelector('#tokenStatus');
const boundSpaceEl = document.querySelector('#boundSpace');
const connectionNote = document.querySelector('.connection-note');
const duplicateWarningEl = document.querySelector('#duplicateWarning');
const duplicateMessageEl = document.querySelector('#duplicateMessage');
const duplicateActionButton = document.querySelector('#duplicateAction');
const serverUrlInput = document.querySelector('#serverUrl');
const tokenInput = document.querySelector('#token');
const nameInput = document.querySelector('#name');
const descriptionInput = document.querySelector('#description');
const categorySelect = document.querySelector('#categorySelect');
const folderSelect = document.querySelector('#folderSelect');
const saveButton = document.querySelector('#saveBookmark');
const saveSettingsButton = document.querySelector('#saveSettings');
const testConnectionButton = document.querySelector('#testConnection');
const analyzeButton = document.querySelector('#analyzeBookmark');
const refreshFoldersButton = document.querySelector('#refreshFolders');
const toggleDetailsButton = document.querySelector('#toggleDetails');
const versionLabel = document.querySelector('#versionLabel');
const savedBadgeInput = document.querySelector('#savedBadge');

const spaceSelect = document.querySelector('#spaceSelect');
let spaces = [];
let activeTokenId = null;
let config = {};
let pageInfo = null;
let pageTabId = null;
let links = [];
let folderGroups = [];
let duplicateLink = null;
let nameMode = 'auto';
let draftSaveTimer = null;

document.querySelector('#settingsButton').addEventListener('click', openSettings);
document.querySelector('#closeSettings').addEventListener('click', closeSettings);
saveSettingsButton.addEventListener('click', saveSettings);
testConnectionButton.addEventListener('click', testConnectionFromInputs);
refreshFoldersButton.addEventListener('click', refreshFoldersFromButton);
saveButton.addEventListener('click', saveBookmark);
duplicateActionButton.addEventListener('click', updateDuplicateBookmark);
analyzeButton.addEventListener('click', analyzeBookmark);
toggleDetailsButton.addEventListener('click', toggleDetails);
spaceSelect.addEventListener('change', changeSpace);
categorySelect.addEventListener('change', () => renderFolderOptions());
languageSelect?.addEventListener('change', () => changeLanguage(languageSelect.value));
serverUrlInput.addEventListener('input', scheduleDraftSave);
tokenInput.addEventListener('input', scheduleDraftSave);
savedBadgeInput.addEventListener('change', () => void changeSavedBadge(savedBadgeInput.checked));
nameInput.addEventListener('input', () => {
  nameMode = 'manual';
  if (pageInfo) renderPagePreview();
});

versionLabel.textContent = `v${chrome.runtime.getManifest().version}`;
applyTranslations();
init();

function applyTranslations() {
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  document.documentElement.lang = getLocale() === 'zh' ? 'zh-CN' : 'en';
  if (languageSelect) languageSelect.value = getLocale();
  renderDetailsLabel();
  renderDuplicateWarning();
  renderBoundSpace();
}

// The badge needs to read tab URLs in the background, so the "tabs" permission is asked for only here.
async function changeSavedBadge(enabled) {
  if (enabled) {
    const granted = await chrome.permissions.request({ permissions: ['tabs'] }).catch(() => false);
    if (!granted) {
      savedBadgeInput.checked = false;
      setTokenStatus(t('savedBadgeDenied'), 'error');
      return;
    }
  } else {
    await chrome.permissions.remove({ permissions: ['tabs'] }).catch(() => false);
  }
  await chrome.storage.local.set({ [SAVED_BADGE_KEY]: enabled });
}

async function changeLanguage(next) {
  setLocale(next);
  try {
    await chrome.storage.local.set({ [LOCALE_STORAGE_KEY]: getLocale() });
  } catch {
    // The popup still switches for this session when storage is unavailable.
  }
  applyTranslations();
}

async function init() {
  try {
    config = await chrome.storage.local.get([...CONNECTION_KEYS, 'lastFolderId', LAST_QUICK_SAVE_KEY, CONNECTION_DRAFT_KEY, LOCALE_STORAGE_KEY, SAVED_BADGE_KEY]);
    savedBadgeInput.checked = Boolean(config[SAVED_BADGE_KEY]) && await chrome.permissions.contains({ permissions: ['tabs'] });
    const stored = config[LOCALE_STORAGE_KEY];
    setLocale(isLocale(stored) ? stored : localeFromUiLanguage(chrome.i18n?.getUILanguage?.()) || 'zh');
    applyTranslations();
    serverUrlInput.value = config[CONNECTION_DRAFT_KEY]?.serverUrl ?? (config.serverUrl || 'http://localhost:3000');
    tokenInput.value = config[CONNECTION_DRAFT_KEY]?.token ?? (config.token || '');

    if (!config.serverUrl || !config.token) {
      openSettings();
      return;
    }
    if (!await hasServerPermission(config.serverUrl)) {
      openSettings();
      setTokenStatus(t('permissionRequired'), 'error');
      return;
    }
    const verified = await testConnection(config);
    if (verified) {
      if (verified.spaceId !== (config.spaceId ?? null)) {
        const draft = config[CONNECTION_DRAFT_KEY];
        config = await activateConnection(chrome.storage.local, config, { ...config, spaceId: verified.spaceId }, draft);
      }
      spaces = verified.spaces;
      activeTokenId = verified.tokenId;
      renderBoundSpace();
      await prepareQuickSave();
      await showLastQuickSave();
    } else openSettings();
  } catch (error) {
    openSettings();
    setTokenStatus(error.message || t('connectFailed'), 'error');
  }
}

function connectionFromInputs() {
  const token = tokenInput.value.trim();
  if (!token) throw new Error(t('needToken'));
  return { ...config, serverUrl: normalizeServerUrl(serverUrlInput.value), token };
}

function scheduleDraftSave() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    void saveDraftFromInputs().catch(() => {
      setTokenStatus(t('settingsSaveFailed'), 'error');
    });
  }, 120);
}

async function saveDraftFromInputs() {
  clearTimeout(draftSaveTimer);
  const draft = connectionDraft(serverUrlInput.value, tokenInput.value);
  await persistConnectionDraft(chrome.storage.local, draft);
  return draft;
}

async function saveSettings() {
  if (testConnectionButton.disabled) return;
  setBusy(saveSettingsButton, true, t('savingSettings'));
  try {
    await saveDraftFromInputs();
    const candidate = connectionFromInputs();
    let previousPattern = null;
    try {
      if (config.serverUrl) previousPattern = serverOriginPattern(config.serverUrl);
    } catch { /* Older versions stored unvalidated drafts in the active fields. */ }
    const nextPattern = serverOriginPattern(candidate.serverUrl);
    const granted = await requestServerPermission(candidate.serverUrl);
    if (!granted) throw new Error(t('permissionDenied'));
    const verified = await testConnection(candidate);
    if (!verified) return;

    const previous = config;
    config = await activateConnection(chrome.storage.local, previous, { ...candidate, spaceId: verified.spaceId });
    spaces = verified.spaces;
    activeTokenId = verified.tokenId;
    renderBoundSpace();
    if (!sameConnection(previous, config)) clearBookmarkCache();
    if (previousPattern && previousPattern !== nextPattern) {
      await chrome.permissions.remove({ origins: [previousPattern] }).catch(() => false);
    }
    await prepareQuickSave();
  } catch (error) {
    setTokenStatus(error.message || t('invalidServerUrl'), 'error');
  } finally {
    setBusy(saveSettingsButton, false, t('saveAndStart'));
  }
}

async function testConnectionFromInputs() {
  if (saveSettingsButton.disabled) return;
  setBusy(testConnectionButton, true, t('connecting'));
  try {
    await saveDraftFromInputs();
    const candidate = connectionFromInputs();
    const granted = await requestServerPermission(candidate.serverUrl);
    if (!granted) throw new Error(t('permissionDenied'));
    await testConnection(candidate);
  } catch (error) {
    setTokenStatus(error.message || t('connectFailed'), 'error');
  } finally {
    setBusy(testConnectionButton, false, t('testConnection'));
  }
}

async function testConnection(connection = config) {
  setTokenStatus(t('connecting'));
  try {
    const [session, token] = await Promise.all([
      request('/api/auth/session', undefined, 'GET', connection),
      request('/api/admin/tokens/current', undefined, 'GET', connection),
    ]);
    const options = token.allSpaces && Array.isArray(token.spaces) ? token.spaces : [];
    const previous = config.serverUrl === connection.serverUrl && config.token === connection.token ? config.spaceId : null;
    const spaceId = options.find(item => item.id === previous)?.id ?? options.find(item => item.isDefault)?.id ??
      (Number.isSafeInteger(token.spaceId) && token.spaceId > 0 ? token.spaceId : null);
    const spaceLabel = options.length ? ' · ' + t('allSpaces') : spaceId ? ` · ${t('boundSpace', { id: spaceId })}` : '';
    setTokenStatus(`${session.user?.displayName || session.user?.username || t('connected')} · ${tokenExpiryText(token)}${spaceLabel}`, 'success');
    return { spaceId, spaces: options, tokenId: token.id };
  } catch (error) {
    setTokenStatus(error.message || t('connectFailed'), 'error');
    return null;
  }
}

async function changeSpace() {
  const spaceId = Number(spaceSelect.value);
  if (!spaces.some(item => item.id === spaceId) || spaceId === config.spaceId) return;
  spaceSelect.disabled = true;
  clearBookmarkCache();
  try {
    config = await activateConnection(chrome.storage.local, config, { ...config, spaceId }, config[CONNECTION_DRAFT_KEY]);
    renderBoundSpace();
    await refreshFoldersFromButton();
  } catch (error) {
    renderBoundSpace();
    setStatus(error.message || t('refreshFailed'), 'error');
  } finally {
    spaceSelect.disabled = false;
  }
}

function renderBoundSpace() {
  const legacy = !spaces.length && Boolean(config.spaceId && config.serverUrl && config.token && activeTokenId !== null);
  const enable = document.querySelector('#enableSpaces');
  document.querySelector('#spaceField').classList.toggle('hidden', !spaces.length && !legacy);
  spaceSelect.classList.toggle('hidden', !spaces.length);
  enable.classList.toggle('hidden', !legacy);
  enable.removeAttribute('href');
  if (legacy) {
    const link = new URL('/dashboard/account', normalizeServerUrl(config.serverUrl));
    if (Number.isSafeInteger(activeTokenId)) link.searchParams.set('extensionToken', String(activeTokenId));
    link.hash = 'extension';
    enable.href = link.href;
  }
  spaceSelect.replaceChildren(...spaces.map(space => {
    const option = document.createElement('option');
    option.value = String(space.id);
    option.textContent = space.isDefault ? space.name : space.name + ' (/' + space.slug + ')';
    return option;
  }));
  spaceSelect.value = String(config.spaceId);
  boundSpaceEl.textContent = config.spaceId ? t('boundSpace', { id: config.spaceId }) : '';
  boundSpaceEl.classList.toggle('hidden', !legacy);
}

function clearBookmarkCache() {
  links = [];
  folderGroups = [];
  duplicateLink = null;
  renderCategoryOptions();
  renderDuplicateWarning();
}

async function prepareQuickSave() {
  workflow.classList.remove('hidden');
  settingsPanel.classList.add('hidden');
  setStatus(t('readingPage'));
  try {
    await Promise.all([refreshFolders(), readCurrentPage()]);
    duplicateLink = findDuplicateLink(links, pageInfo.url);
    renderDuplicateWarning();
    setStatus(folderGroups.length ? '' : t('noFolders'), folderGroups.length ? '' : 'error');
  } catch (error) {
    setStatus(error.message || t('cannotReadPage'), 'error');
  }
}

async function refreshFoldersFromButton() {
  refreshFoldersButton.disabled = true;
  try {
    await refreshFolders();
    duplicateLink = pageInfo ? findDuplicateLink(links, pageInfo.url) : null;
    renderDuplicateWarning();
    setStatus(folderGroups.length ? t('foldersRefreshed') : t('noFolders'), folderGroups.length ? 'success' : 'error');
  } catch (error) {
    setStatus(error.message || t('refreshFailed'), 'error');
  } finally {
    refreshFoldersButton.disabled = false;
  }
}

async function refreshFolders() {
  const connection = config;
  try {
    const [folderList, linkList] = await Promise.all([
      request('/api/admin/folders', undefined, 'GET', connection),
      request('/api/admin/links', undefined, 'GET', connection),
    ]);
    if (!sameConnection(connection, config)) return;
    links = linkList;
    folderGroups = buildFolderGroups(folderList);
    if (!folderList.length && config.spaceId) {
      const inbox = { id: 'inbox', name: t('inbox') };
      folderGroups = [{ category: inbox, folders: [inbox] }];
    }
    renderCategoryOptions();
  } catch (error) {
    if (!sameConnection(connection, config)) return;
    clearBookmarkCache();
    throw error;
  }
}

async function readCurrentPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) throw new Error(t('useOnNormalTab'));
  let meta = {};
  try {
    meta = await chrome.tabs.sendMessage(tab.id, { type: 'NONO_EXTRACT' });
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      meta = await chrome.tabs.sendMessage(tab.id, { type: 'NONO_EXTRACT' });
    } catch {
      // Pages Chrome keeps scripts out of (the Web Store, other extensions) still save by URL and title.
      meta = {};
    }
  }
  meta ||= {};
  pageTabId = tab.id;
  pageInfo = {
    url: tab.url,
    title: meta.title || tab.title || '',
    description: meta.description || '',
    content: meta.content || '',
    meta,
  };
  setAutoName(pageInfo.title);
  descriptionInput.value = pageInfo.description;
  renderPagePreview();
}

async function saveBookmark() {
  if (!pageInfo) return;
  const folderId = folderSelect.value;
  if (!folderId) {
    setStatus(t('pickFolderFirst'), 'error');
    return;
  }
  setBusy(saveButton, true, t('saving'));
  const connection = config;
  try {
    // The duplicate warning is showing, so pressing save means "save another copy".
    const payload = buildQuickSavePayload(pageInfo, { folderId, name: nameInput.value, nameMode, description: descriptionInput.value, allowDuplicate: Boolean(duplicateLink) });
    const { existing, ...saved } = await request('/api/admin/links', payload, 'POST', connection);
    if (!sameConnection(connection, config)) return;
    await rememberFolder(folderId === 'inbox' ? String(saved.folderId) : folderId, connection);
    if (!sameConnection(connection, config)) return;
    if (!links.some((link) => String(link.id) === String(saved.id))) links = [saved, ...links];
    duplicateLink = existing ? saved : findDuplicateLink(links, pageInfo.url);
    renderDuplicateWarning();
    setStatus(existing ? t('alreadySaved', { name: saved.name }) : t('saved'), 'success');
    markTabSaved(existing ? '✓' : 'OK');
  } catch (error) {
    if (sameConnection(connection, config)) setStatus(error.message || t('saveFailed'), 'error');
  } finally {
    if (sameConnection(connection, config)) setBusy(saveButton, false, duplicateLink ? t('saveAnotherCopy') : t('saveThisPage'));
  }
}

async function updateDuplicateBookmark() {
  if (!pageInfo || !duplicateLink) return;
  const folderId = folderSelect.value;
  if (!folderId) {
    setStatus(t('pickFolderFirst'), 'error');
    return;
  }
  setBusy(duplicateActionButton, true, t('updating'));
  const connection = config;
  try {
    const payload = buildUpdateBookmarkPayload(pageInfo, { folderId, name: nameInput.value, description: descriptionInput.value });
    const updated = await request(`/api/admin/links/${duplicateLink.id}`, payload, 'PUT', connection);
    if (!sameConnection(connection, config)) return;
    links = links.map((link) => String(link.id) === String(updated.id) ? updated : link);
    duplicateLink = updated;
    await rememberFolder(folderId, connection);
    if (!sameConnection(connection, config)) return;
    renderDuplicateWarning();
    setStatus(t('updatedExisting'), 'success');
    markTabSaved('OK');
  } catch (error) {
    if (sameConnection(connection, config)) setStatus(error.message || t('updateFailed'), 'error');
  } finally {
    setBusy(duplicateActionButton, false, t('updateExisting'));
  }
}

// Only the saved tab is marked, and the background forgets its cached "not saved" lookup for the URL.
function markTabSaved(text) {
  chrome.action.setBadgeBackgroundColor({ color: '#167d86', tabId: pageTabId });
  chrome.action.setBadgeText({ text, tabId: pageTabId });
  chrome.runtime.sendMessage({ type: SAVED_LOOKUP_STALE_MESSAGE, url: pageInfo.url }).catch(() => null);
}

async function analyzeBookmark() {
  if (!pageInfo) return;
  setBusy(analyzeButton, true, t('tidying'));
  const connection = config;
  try {
    const analysis = await request('/api/ai/analyze', pageInfo, 'POST', connection);
    if (!sameConnection(connection, config)) return;
    setAutoName(analysis.suggestedName || nameInput.value);
    descriptionInput.value = analysis.suggestedDescription || descriptionInput.value;
    const suggestedGroup = findFolderGroup(folderGroups, analysis.suggestedFolderId);
    if (suggestedGroup) {
      categorySelect.value = String(suggestedGroup.category.id);
      renderFolderOptions(analysis.suggestedFolderId);
    }
    setStatus(t('tidied'), 'success');
  } catch (error) {
    if (sameConnection(connection, config)) setStatus(error.message || t('tidyFailed'), 'error');
  } finally {
    setBusy(analyzeButton, false, t('aiTidy'));
  }
}

function renderCategoryOptions() {
  categorySelect.innerHTML = '';
  if (!folderGroups.length) {
    addEmptyOption(categorySelect, t('noFoldersOption'));
    addEmptyOption(folderSelect, t('noFoldersOption'));
    categorySelect.disabled = true;
    folderSelect.disabled = true;
    saveButton.disabled = true;
    return;
  }
  for (const group of folderGroups) {
    const option = document.createElement('option');
    option.value = String(group.category.id);
    option.textContent = group.category.name;
    categorySelect.appendChild(option);
  }
  const selectedGroup = findFolderGroup(folderGroups, config.lastFolderId);
  if (selectedGroup) categorySelect.value = String(selectedGroup.category.id);
  categorySelect.disabled = false;
  saveButton.disabled = false;
  renderFolderOptions(config.lastFolderId);
}

function renderFolderOptions(selectedFolderId = '') {
  folderSelect.innerHTML = '';
  const activeGroup = folderGroups.find((group) => String(group.category.id) === categorySelect.value) || folderGroups[0];
  for (const folder of activeGroup?.folders || []) {
    const option = document.createElement('option');
    option.value = String(folder.id);
    option.textContent = folder.name;
    folderSelect.appendChild(option);
  }
  const target = preferredFolderId([activeGroup].filter(Boolean), selectedFolderId || config.lastFolderId);
  if (target) folderSelect.value = target;
  folderSelect.disabled = !folderSelect.options.length;
  saveButton.disabled = !folderSelect.options.length;
}

function addEmptyOption(select, label) {
  select.innerHTML = '';
  const option = document.createElement('option');
  option.value = '';
  option.textContent = label;
  select.appendChild(option);
}

function renderPagePreview() {
  const host = new URL(pageInfo.url).hostname.replace(/^www\./, '');
  document.querySelector('#pageDomain').textContent = host;
  document.querySelector('#pageTitle').textContent = nameInput.value || host;
  document.querySelector('#siteInitial').textContent = host.charAt(0).toUpperCase() || 'N';
}

function setAutoName(value) {
  nameMode = 'auto';
  nameInput.value = compactBookmarkName(value, pageInfo.url);
}

function renderDuplicateWarning() {
  if (!duplicateWarningEl || !saveButton) return;
  if (!duplicateLink) {
    duplicateWarningEl.classList.add('hidden');
    duplicateMessageEl.textContent = '';
    if (!saveButton.disabled) saveButton.textContent = t('saveThisPage');
    return;
  }
  duplicateMessageEl.textContent = t('duplicateWarning', { name: duplicateLink.name });
  duplicateWarningEl.classList.remove('hidden');
  if (!saveButton.disabled) saveButton.textContent = t('saveAnotherCopy');
}

function toggleDetails() {
  details.classList.toggle('hidden');
  renderDetailsLabel();
}

function renderDetailsLabel() {
  if (!details || !toggleDetailsButton) return;
  const expanded = !details.classList.contains('hidden');
  toggleDetailsButton.textContent = expanded ? t('collapse') : t('edit');
  toggleDetailsButton.setAttribute('aria-expanded', String(expanded));
}

function openSettings() {
  settingsPanel.classList.remove('hidden');
  workflow.classList.add('hidden');
}

function closeSettings() {
  if (!pageInfo) {
    window.close();
    return;
  }
  settingsPanel.classList.add('hidden');
  workflow.classList.remove('hidden');
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  button.textContent = label;
}

function setStatus(message, type = '') {
  statusEl.textContent = message;
  statusLine.className = `status-line${type ? ` ${type}` : ''}${message ? '' : ' hidden'}`;
}

function setTokenStatus(message, type = '') {
  tokenStatusEl.textContent = message;
  connectionNote.className = `connection-note${type ? ` ${type}` : ''}`;
}

async function showLastQuickSave() {
  try {
    const stored = await chrome.storage.local.get([LAST_QUICK_SAVE_KEY]);
    const last = recentQuickSave(stored[LAST_QUICK_SAVE_KEY], Date.now(), pageInfo?.url);
    if (last) setStatus(last.message, last.status === 'error' ? 'error' : 'success');
    await chrome.storage.local.remove(LAST_QUICK_SAVE_KEY);
  } catch {
    // Nothing to replay.
  }
}

async function rememberFolder(folderId, connection) {
  const current = await chrome.storage.local.get(CONNECTION_KEYS);
  if (!sameConnection(connection, current) || !sameConnection(connection, config)) return;
  await chrome.storage.local.set({ lastFolderId: folderId });
  if (sameConnection(connection, config)) config.lastFolderId = folderId;
}

async function hasServerPermission(serverUrl) {
  return chrome.permissions.contains({ origins: [serverOriginPattern(serverUrl)] });
}

async function requestServerPermission(serverUrl) {
  return chrome.permissions.request({ origins: [serverOriginPattern(serverUrl)] });
}

async function request(path, body, method = 'POST', connection = config) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${normalizeServerUrl(connection.serverUrl)}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        ...spaceHeaders(connection),
        authorization: `Bearer ${connection.token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.code !== 0) {
      // Carry the status so callers can tell an insufficient token scope from a generic failure.
      throw Object.assign(
        new Error(payload?.message || `${t('requestFailed')} (${response.status})`),
        { status: response.status },
      );
    }
    return payload.data;
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(t('requestTimedOut'));
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
