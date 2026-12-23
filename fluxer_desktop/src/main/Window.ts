// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import {
	DEFAULT_WINDOW_HEIGHT,
	DEFAULT_WINDOW_WIDTH,
	DESKTOP_FIRST_CONTENT_PAINTED_CHANNEL,
	MIN_WINDOW_HEIGHT,
	MIN_WINDOW_WIDTH,
} from '@electron/common/Constants';
import {getDesktopWindowBehaviorSettings, getLaunchProductName, getPrebootTheme} from '@electron/common/DesktopConfig';
import {createChildLogger} from '@electron/common/Logger';
import type {DesktopWindowBehaviorSettings} from '@electron/common/Types';
import {getApiAttachmentAuthorization} from '@electron/main/ApiAttachmentAuthorization';
import {createAppLoadRetry} from '@electron/main/AppLoadRetry';
import {readBootFrameInputs, replayBootFrameInputs} from '@electron/main/BootFrameInputReplay';
import {prepareBootStateReload, requestBootStateFlush} from '@electron/main/BootState';
import {
	shouldForwardRendererConsoleToMainLog,
	shouldIgnoreWindowStateForLaunch,
	shouldOpenDevToolsOnLaunch,
} from '@electron/main/DesktopDebugInfo';
import {getAppResourcesPath, getDesktopDistributionPath} from '@electron/main/DesktopDistributionPath';
import {resolveDesktopLandingUrl} from '@electron/main/DesktopLastRoute';
import {allowRememberedRuntimePlans} from '@electron/main/DesktopRuntimeDiscovery';
import {DesktopRuntimeSecurity} from '@electron/main/DesktopRuntimeSecurity';
import {hasActiveDesktopTray, refreshDesktopTrayMenu} from '@electron/main/DesktopTray';
import {wakeDesktopUpdatePoll} from '@electron/main/DesktopUpdatePoll';
import {drainPendingDisplayMediaRequests, registerDisplayMediaRequestHandler} from '@electron/main/DisplayMedia';
import {isNativeGatewayPermitted} from '@electron/main/GatewaySocketNativeBoundary';
import {isHeadless, withHeadlessWindowOptions} from '@electron/main/HeadlessLaunch';
import {armHiddenWindowMemoryRelease} from '@electron/main/HiddenWindowMemory';
import {shouldDisableV8CodeCache} from '@electron/main/LaunchOptions';
import {reemitLinuxLauncherBadge} from '@electron/main/LinuxLauncherBadge';
import {getDesktopLocalAppAuthorization} from '@electron/main/LocalAppProtocolAuthorization';
import {isLocalAppRendererDocumentURL, isLocalAppURL} from '@electron/main/LocalAppURL';
import {cancelPendingFullScreenHide, hideWindowLeavingFullScreen} from '@electron/main/MacFullScreenHide';
import {t} from '@electron/main/MainI18n';
import {MainWindowBootFrame} from '@electron/main/MainWindowBootFrame';
import {getMainWindowCloseAction} from '@electron/main/MainWindowClose';
import {
	MAIN_WINDOW_LIVE_FRAME_WAIT_MS,
	MainWindowRevealGate,
	MainWindowRevealReason,
} from '@electron/main/MainWindowReveal';
import {signalMainWindowCreated, signalMainWindowReady} from '@electron/main/ModuleBootHandoff';
import {openExternalDeduped} from '@electron/main/OpenExternal';
import {registerSpellcheck} from '@electron/main/Spellcheck';
import {resetStreamingPriority} from '@electron/main/StreamingPriority';
import {
	getTabsViewLookup,
	isActiveOrLeaseHolderContents,
	isActiveTabContents,
	sendToAppContentsOf,
	tabsBindingFor,
} from '@electron/main/TabsViewLookup';
import {resetViewerDisplayAwake, trackViewerDisplayWindow} from '@electron/main/ViewerDisplayAwake';
import {getMainWindowRendererGoneAction} from '@electron/main/WindowRendererLifecycle';
import {forwardWindowShownChanges} from '@electron/main/WindowShown';
import {refreshWindowsBadgeOverlay} from '@electron/main/WindowsBadge';
import {DESKTOP_BOOT_STATE_CHANNELS, type DesktopBootFrame} from '@fluxer/desktop_ipc/src/BootStateContract';
import {NATIVE_GATEWAY_TRANSPORT_AVAILABLE_RENDERER_ARG} from '@fluxer/desktop_ipc/src/GatewayTransportContract';
import {webContents as allWebContents, app, BrowserWindow, dialog, ipcMain, screen} from 'electron';
import log from 'electron-log';

// Fork: the imports below are used only by the extra app windows block at the end of this file.

import {DESKTOP_APP_LANDING_URL, DESKTOP_APP_URL} from '@electron/common/Constants';
import {recordDesktopLastRoute} from '@electron/main/DesktopLastRoute';
import {
	forkAsksAboutUnsavedEdits,
	forkUnsavedEditsAnswered,
	forkUnsavedEditsQuestionShown,
	forkUnsavedEditsReported,
} from '@electron/main/ForkUnsavedEdits';
import {
	ForkNotificationClaims,
	ForkWindowAccountSync,
	ForkWindowLoadQueue,
	ForkWindowRestingBounds,
} from '@electron/main/ForkWindowCoordination';
import {
	cascadeForkWindowBounds,
	FORK_EXTRA_APP_WINDOWS_MAX,
	FORK_WINDOW_SESSION_FILE_NAME,
	type ForkWindowBounds,
	type ForkWindowSessionEntry,
	fitForkWindowBounds,
	forkAppWindowRouteFromUrl,
	forkAppWindowUrl,
	isForkAppWindowRoute,
	parseForkWindowSession,
	planForkWindowRestore,
	serializeForkWindowSession,
	tornForkWindowBounds,
} from '@electron/main/ForkWindowSession';
import {ForkWindowTabs, forkTabDropTarget, readForkTabMove} from '@electron/main/ForkWindowTabs';
import {isWaylandSession} from '@electron/main/LinuxSession';
import {DESKTOP_TABS_CHANNELS, DesktopTabsNotice} from '@fluxer/desktop_ipc/src/DesktopTabsContract';
import {
	FORK_APP_WINDOW_CHANNELS,
	FORK_EXTRA_APP_WINDOW_ARG,
	type ForkTabMoveOutcome,
	type ForkWindowTabSet,
} from '@fluxer/desktop_ipc/src/ForkAppWindowContract';
import {FORK_UNSAVED_EDITS_CHANNELS} from '@fluxer/desktop_ipc/src/ForkUnsavedEditsContract';

const logger = createChildLogger('Window');
const runtimeSecurity = new DesktopRuntimeSecurity({
	logger: createChildLogger('DesktopRuntimeSecurity'),
	localAppAuthorization: getDesktopLocalAppAuthorization(),
	attachmentAuthorization: getApiAttachmentAuthorization(),
});
const LIVE_RESIZE_IDLE_MS = 400;
const MAXIMIZED_REVEAL_REPAINT_TIMEOUT_MS = 250;
const RELOAD_BOOT_STATE_FLUSH_TIMEOUT_MS = 1500;
const VISIBILITY_MARGIN = 32;
const RENDERER_GONE_REPEAT_WINDOW_MS = 30000;
const CLOSE_FOR_UPDATE_TIMEOUT_MS = 5000;
const UPDATE_RELOAD_COMMIT_TIMEOUT_MS = 8000;
const THEME_WINDOW_BACKGROUND_COLORS: Readonly<Record<string, string>> = Object.freeze({
	dark: '#1a181e',
	light: '#ebecef',
	coal: '#020203',
	dark_legacy: '#191b20',
});
const DEFAULT_WINDOW_BACKGROUND_COLOR = '#1a181e';
const TRANSPARENT_WINDOW_BACKGROUND_COLOR = '#00000000';
const MEDIA_DEVICE_BLINK_FEATURES = 'EnumerateDevices,AudioOutputDevices';
const ACTIVE_ALLOW_TRANSPARENCY_RENDERER_ARG = '--fluxer-active-allow-transparency=1';
const ACTIVE_USE_NATIVE_TITLEBAR_RENDERER_ARG = '--fluxer-active-use-native-titlebar=1';
export const QUICK_CSS_EDITOR_WINDOW_KEY = 'fluxer_quick_css_editor';
const QUICK_CSS_EDITOR_MIN_WIDTH = 900;
const QUICK_CSS_EDITOR_MIN_HEIGHT = 620;
const VOICE_POPOUT_WINDOW_NAME_PREFIX = 'fluxer-voice-popout:';
const VOICE_POPOUT_WINDOW_NAME_LENGTH_MAX = 256;
const VOICE_POPOUT_MIN_WIDTH = 360;
const VOICE_POPOUT_MIN_HEIGHT = 240;
const VOICE_POPOUT_WINDOWS_MAX = 8;
const CUSTOM_TITLEBAR_HEIGHT_MAC = 32;
const CUSTOM_TITLEBAR_TRAFFIC_LIGHT_DIAMETER = 14;
function macTrafficLightPosition(titlebarHeight: number): Electron.Point {
	return {x: 12, y: Math.max(0, Math.round((titlebarHeight - CUSTOM_TITLEBAR_TRAFFIC_LIGHT_DIAMETER) / 2))};
}
const CUSTOM_TITLEBAR_TRAFFIC_LIGHT_POSITION = macTrafficLightPosition(CUSTOM_TITLEBAR_HEIGHT_MAC);

export function applyTitlebarScale(window: BrowserWindow, scale: number): void {
	if (process.platform !== 'darwin' || window.isDestroyed()) return;
	window.setWindowButtonPosition(macTrafficLightPosition(CUSTOM_TITLEBAR_HEIGHT_MAC * scale));
}
const webAuthnDeviceTypes = new Set(['hid', 'usb', 'serial', 'bluetooth']);
const webAuthnPermissionTypes = new Set(['hid', 'usb', 'serial', 'bluetooth']);
const trustedRendererPermissionTypes = new Set([
	'media',
	'display-capture',
	'notifications',
	'fullscreen',
	'pointerLock',
	'speaker-selection',
	'clipboard-sanitized-write',
]);

export function isTrustedOrigin(url?: string): boolean {
	return isLocalAppRendererDocumentURL(url ?? null);
}

function preventUntrustedNavigation(event: Electron.Event, url: string, isMainFrame: boolean): void {
	if (isLocalAppURL(url) && !isLocalAppRendererDocumentURL(url)) {
		logger.warn('Blocked a navigation to a reserved local app path', {url, isMainFrame});
		event.preventDefault();
		return;
	}
	if (isMainFrame && !isTrustedOrigin(url)) {
		event.preventDefault();
	}
}

function preventUntrustedChildNavigation(event: Electron.Event, url: string, isMainFrame: boolean): void {
	if (isMainFrame && url === 'about:blank') return;
	preventUntrustedNavigation(event, url, isMainFrame);
}

function attachChildWindowGuards(webContents: Electron.WebContents): void {
	getDesktopLocalAppAuthorization().authorize(webContents);
	webContents.on('will-navigate', (event, url) => {
		preventUntrustedChildNavigation(event, url, true);
	});
	webContents.on('will-frame-navigate', (event) => {
		preventUntrustedChildNavigation(event, event.url, event.isMainFrame);
	});
	webContents.setWindowOpenHandler(({url}) => {
		openExternalDeduped(url).catch((error) => {
			log.warn('Failed to open external URL from a popout window-open:', error);
		});
		return {action: 'deny'};
	});
}

interface WindowBounds {
	x: number;
	y: number;
	width: number;
	height: number;
	isMaximized: boolean;
}

interface CreateWindowOptions {
	startHidden?: boolean;
	rendererReadiness?: Promise<unknown>;
	liveFrameDeadlineMs?: number;
}

let mainWindow: BrowserWindow | null = null;
let windowStateFile: string;
let isQuitting = false;
let initialUseNativeTitleBar: boolean | null = null;
let initialAllowTransparency: boolean | null = null;
let lastRestorableMainWindowMaximized = false;
let mainWindowRendererGone = false;
let closingMainWindowForUpdate = false;
let quitAfterMainWindowCloses = false;
let mainWindowUserCloseRequested = false;
const WM_SYSCOMMAND = 0x0112;
const SC_CLOSE = 0xf060;
const SHELL_PAGE_URL_PREFIX = 'file:';
let pendingMainWindowReveal: {readonly window: BrowserWindow; readonly requestShow: () => void} | null = null;

let mainWindowBootFrame: MainWindowBootFrame | null = null;

export function prepareMainWindowBootFrame(readFrame: (() => Promise<DesktopBootFrame | null>) | null): Promise<void> {
	if (readFrame === null || tabsFrameAttach !== null) mainWindowBootFrame?.dispose();
	else return mainWindowBootFrame?.prepare(readFrame) ?? Promise.resolve();
	return Promise.resolve();
}

export function takeMainWindowBootFrame(sender: Electron.WebContents): Promise<DesktopBootFrame | null> {
	if (sender !== mainWindow?.webContents) return Promise.resolve(null);
	return mainWindowBootFrame?.takeFrame() ?? Promise.resolve(null);
}

const maximizeChangeForwarders = new WeakSet<BrowserWindow>();
const voicePopoutWindows = new Map<string, BrowserWindow>();
const quickCssEditorWindows = new Map<number, BrowserWindow>();
const popoutOwnerIds = new Map<number, number>();

interface TabsFrameAttachment {
	readonly markContentPainted: () => void;
}

type TabsFrameAttach = (window: BrowserWindow, attachment: TabsFrameAttachment) => void;

let tabsFrameAttach: TabsFrameAttach | null = null;
type TabsReloadForUpdate = (closeAppWindows: () => Promise<void>) => Promise<boolean>;

let tabsReloadForUpdate: TabsReloadForUpdate | null = null;

export function setTabsFrame(attach: TabsFrameAttach, reloadForUpdate: TabsReloadForUpdate): void {
	tabsFrameAttach = attach;
	tabsReloadForUpdate = reloadForUpdate;
}
const windowsHtmlFullscreenStates = new WeakMap<
	BrowserWindow,
	{resizable: boolean; bounds: Bounds; isMaximized: boolean; customChromeGuardActive: boolean}
>();
let lastGoodWindowBounds: Bounds | null = null;

function getWindowStateFile(): string {
	if (!windowStateFile) {
		const userDataPath = app.getPath('userData');
		windowStateFile = path.join(userDataPath, 'window-state.json');
	}
	return windowStateFile;
}

interface Bounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

function boundsIntersect(a: Bounds, b: Bounds): boolean {
	const aRight = a.x + a.width;
	const bRight = b.x + b.width;
	const aBottom = a.y + a.height;
	const bBottom = b.y + b.height;
	const overlapX = Math.min(aRight, bRight) - Math.max(a.x, b.x);
	const overlapY = Math.min(aBottom, bBottom) - Math.max(a.y, b.y);
	return overlapX > 0 && overlapY > 0;
}

function findVisibleDisplay(displays: Array<Electron.Display>, bounds: Bounds): Electron.Display | undefined {
	return displays.find((display) => {
		const visibleArea = {
			x: display.workArea.x + VISIBILITY_MARGIN,
			y: display.workArea.y + VISIBILITY_MARGIN,
			width: display.workArea.width - 2 * VISIBILITY_MARGIN,
			height: display.workArea.height - 2 * VISIBILITY_MARGIN,
		};
		return boundsIntersect(bounds, visibleArea);
	});
}

function getDefaultBoundsForDisplay(display: Electron.Display): Bounds {
	const {workArea} = display;
	const width = Math.min(DEFAULT_WINDOW_WIDTH, workArea.width);
	const height = Math.min(DEFAULT_WINDOW_HEIGHT, workArea.height);
	return {
		x: Math.round(workArea.x + (workArea.width - width) / 2),
		y: Math.round(workArea.y + (workArea.height - height) / 2),
		width,
		height,
	};
}

function savedBoundsExceedWorkArea(bounds: Bounds, display: Electron.Display): boolean {
	const {workArea} = display;
	return (
		bounds.x < workArea.x ||
		bounds.y < workArea.y ||
		bounds.x + bounds.width > workArea.x + workArea.width ||
		bounds.y + bounds.height > workArea.y + workArea.height
	);
}

function sanitizeLoadedWindowBounds(bounds: WindowBounds, display: Electron.Display): WindowBounds {
	if (!bounds.isMaximized || !savedBoundsExceedWorkArea(bounds, display)) {
		return bounds;
	}
	const defaultBounds = getDefaultBoundsForDisplay(display);
	const sanitizedBounds = {
		...defaultBounds,
		isMaximized: true,
	};
	log.info('Ignoring display-sized normal bounds from saved maximized window state:', {
		savedBounds: bounds,
		sanitizedBounds,
	});
	return sanitizedBounds;
}

function ensureWindowOnScreen(window: BrowserWindow): void {
	const bounds = window.getBounds();
	const displays = screen.getAllDisplays();
	const visibleDisplay = findVisibleDisplay(displays, bounds);
	if (!visibleDisplay && displays.length > 0) {
		const primaryBounds = displays[0].bounds;
		const correctedBounds = {
			x: primaryBounds.x,
			y: primaryBounds.y,
			width: Math.min(bounds.width, primaryBounds.width),
			height: Math.min(bounds.height, primaryBounds.height),
		};
		log.warn('Window is off-screen, repositioning to primary display:', correctedBounds);
		window.setBounds(correctedBounds);
	}
}

function loadWindowBounds(): Partial<WindowBounds> | null {
	if (shouldIgnoreWindowStateForLaunch(process.argv)) {
		log.info('Ignoring saved window bounds for this launch');
		return null;
	}
	if (!getDesktopWindowBehaviorSettings().rememberWindowState) {
		return null;
	}
	try {
		const filePath = getWindowStateFile();
		if (fs.existsSync(filePath)) {
			const data = fs.readFileSync(filePath, 'utf-8');
			const bounds = JSON.parse(data) as WindowBounds;
			const displays = screen.getAllDisplays();
			const display = findVisibleDisplay(displays, bounds);
			if (display != null) {
				const sanitizedBounds = sanitizeLoadedWindowBounds(bounds, display);
				log.info('Restored window bounds:', sanitizedBounds);
				return sanitizedBounds;
			} else {
				log.warn('Saved window position is off-screen, using defaults');
			}
		}
	} catch (error) {
		log.error('Failed to load window bounds:', error);
	}
	return null;
}

function saveWindowBounds(): void {
	if (!mainWindow) return;
	if (!getDesktopWindowBehaviorSettings().rememberWindowState) return;
	if (windowsHtmlFullscreenStates.has(mainWindow)) return;
	try {
		const bounds = mainWindow.getNormalBounds();
		const isMaximized = mainWindow.isMinimized() ? lastRestorableMainWindowMaximized : mainWindow.isMaximized();
		lastRestorableMainWindowMaximized = isMaximized;
		const windowState: WindowBounds = {
			x: bounds.x,
			y: bounds.y,
			width: bounds.width,
			height: bounds.height,
			isMaximized,
		};
		lastGoodWindowBounds = bounds;
		const filePath = getWindowStateFile();
		fs.writeFileSync(filePath, JSON.stringify(windowState, null, 2), 'utf-8');
		log.debug('Saved window bounds:', windowState);
	} catch (error) {
		log.error('Failed to save window bounds:', error);
	}
}

export function clearSavedWindowBounds(): void {
	clearForkWindowSession();
	try {
		const filePath = getWindowStateFile();
		if (fs.existsSync(filePath)) {
			fs.unlinkSync(filePath);
			log.info('Cleared saved window bounds');
		}
	} catch (error) {
		log.error('Failed to clear saved window bounds:', error);
	}
}

function shouldKeepMainWindowInTrayOnClose(): boolean {
	const settings = getDesktopWindowBehaviorSettings();
	return hasActiveDesktopTray() && settings.showTrayIcon && settings.closeToTray;
}

function shouldHideMainWindowOnClose(): boolean {
	return process.platform === 'darwin' || shouldKeepMainWindowInTrayOnClose();
}

function shouldHideMainWindowOnMinimize(): boolean {
	const settings = getDesktopWindowBehaviorSettings();
	return hasActiveDesktopTray() && settings.showTrayIcon && settings.minimizeToTray;
}

export function closeWindowFromUser(window: BrowserWindow): void {
	if (window === mainWindow) {
		mainWindowUserCloseRequested = true;
	}
	window.close();
}

function readSystemCommand(wParam: Buffer): number {
	const command = wParam.length >= 8 ? Number(wParam.readBigUInt64LE(0) & 0xffffn) : wParam.readUInt32LE(0);
	return command & 0xfff0;
}

export function getMainWindow(): BrowserWindow | null {
	return mainWindow ?? frontExtraAppWindow();
}

export function getActiveUseNativeTitleBar(): boolean {
	return initialUseNativeTitleBar ?? false;
}

export function getActiveAllowTransparency(): boolean {
	return initialAllowTransparency ?? false;
}

export function isAliveWindow(window: BrowserWindow | null): window is BrowserWindow {
	return Boolean(window && !window.isDestroyed());
}

function reloadMainWindowRendererAfterGone(reason: string, details?: Electron.RenderProcessGoneDetails): void {
	if (!isAliveWindow(mainWindow)) return;
	if (mainWindow.webContents.isDestroyed()) return;
	mainWindowRendererGone = false;
	logger.warn('Reloading main window renderer after termination', {reason, details});
	mainWindow.webContents.reloadIgnoringCache();
}

function recoverMainWindowRendererBeforeShow(reason: string): void {
	if (!mainWindowRendererGone) return;
	if (!isAliveWindow(mainWindow)) return;
	if (mainWindow.webContents.isDestroyed() || mainWindow.webContents.isLoadingMainFrame()) return;
	reloadMainWindowRendererAfterGone(reason);
}

export function isAppDocumentWindowContents(contents: Electron.WebContents): boolean {
	if (getTabsViewLookup() !== null) {
		return tabsBindingFor(contents) !== null;
	}
	return [mainWindow, ...forkExtraAppWindows].some(
		(window) => isAliveWindow(window) && window.webContents === contents,
	);
}

export function getAppContents(): Electron.WebContents | null {
	const lookup = getTabsViewLookup();
	if (lookup !== null) {
		return lookup.activeContents();
	}
	if (!isAliveWindow(mainWindow) || mainWindow.webContents.isDestroyed()) {
		return null;
	}
	return mainWindow.webContents;
}

export function sendToAppContents(channel: string, ...args: Array<unknown>): void {
	const contents = getAppContents();
	if (contents !== null && !contents.isDestroyed()) {
		contents.send(channel, ...args);
	}
}

export function windowForAppContents(contents: Electron.WebContents): BrowserWindow | null {
	const lookup = getTabsViewLookup();
	if (lookup !== null && tabsBindingFor(contents) !== null) {
		return lookup.hostWindow();
	}
	return BrowserWindow.fromWebContents(contents);
}

function getQuickCssEditorWindow(ownerId: number): BrowserWindow | null {
	const window = quickCssEditorWindows.get(ownerId) ?? null;
	if (isAliveWindow(window)) {
		return window;
	}
	quickCssEditorWindows.delete(ownerId);
	return null;
}

export function focusWindow(window: BrowserWindow): void {
	if (isHeadless()) return;
	if (window.isMinimized()) {
		window.restore();
	}
	if (!window.isVisible()) {
		window.show();
	}
	try {
		window.moveTop();
	} catch (error) {
		logger.warn('Failed to move window to top before focusing', error);
	}
	window.focus();
}

export function focusQuickCssEditorWindow(senderId: number): boolean {
	const window = getQuickCssEditorWindow(popoutOwnerId(senderId));
	if (!window) {
		return false;
	}
	focusWindow(window);
	return true;
}

function isVoicePopoutWindowName(frameName: string | undefined): frameName is string {
	if (typeof frameName !== 'string') return false;
	if (!frameName.startsWith(VOICE_POPOUT_WINDOW_NAME_PREFIX)) return false;
	return frameName.length <= VOICE_POPOUT_WINDOW_NAME_LENGTH_MAX;
}

function pruneDestroyedVoicePopoutWindows(): void {
	for (const [key, window] of voicePopoutWindows) {
		if (!isAliveWindow(window)) {
			voicePopoutWindows.delete(key);
		}
	}
}

function hasVoicePopoutCapacity(ownerId: number): boolean {
	pruneDestroyedVoicePopoutWindows();
	const prefix = `${ownerId.toString()}:`;
	let owned = 0;
	for (const key of voicePopoutWindows.keys()) {
		if (key.startsWith(prefix)) owned += 1;
	}
	return owned < VOICE_POPOUT_WINDOWS_MAX;
}

export function closePopoutsOwnedBy(ownerId: number): void {
	for (const [childId, owner] of [...popoutOwnerIds]) {
		if (owner !== ownerId) continue;
		popoutOwnerIds.delete(childId);
		const child = BrowserWindow.getAllWindows().find(
			(window) => !window.isDestroyed() && window.webContents.id === childId,
		);
		child?.destroy();
	}
}

export function hasPopoutsOwnedBy(ownerId: number): boolean {
	for (const owner of popoutOwnerIds.values()) {
		if (owner === ownerId) return true;
	}
	return false;
}

export function isFocusedPopoutOwnedBy(contents: Electron.WebContents): boolean {
	const focused = BrowserWindow.getFocusedWindow();
	if (focused === null || focused.isDestroyed()) return false;
	return popoutOwnerIds.get(focused.webContents.id) === popoutOwnerId(contents.id);
}

export function popoutOwnerContents(contents: Electron.WebContents): Electron.WebContents | null {
	const owner = allWebContents.fromId(popoutOwnerId(contents.id));
	return owner === undefined || owner.isDestroyed() ? null : owner;
}

function popoutOwnerId(senderId: number): number {
	return popoutOwnerIds.get(senderId) ?? senderId;
}

function voicePopoutKey(ownerId: number, frameName: string): string {
	return `${ownerId.toString()}:${frameName}`;
}

function trackVoicePopoutWindow(key: string, window: BrowserWindow): void {
	const existing = voicePopoutWindows.get(key);
	if (existing && existing !== window && isAliveWindow(existing)) {
		existing.close();
	}
	voicePopoutWindows.set(key, window);
	window.setMinimumSize(VOICE_POPOUT_MIN_WIDTH, VOICE_POPOUT_MIN_HEIGHT);
	forwardMaximizeChanges(window);
	trackViewerDisplayWindow(window);
	window.once('closed', () => {
		if (voicePopoutWindows.get(key) === window) {
			voicePopoutWindows.delete(key);
		}
	});
}

function getVoicePopoutWindow(key: string): BrowserWindow | null {
	const window = voicePopoutWindows.get(key) ?? null;
	if (isAliveWindow(window)) {
		return window;
	}
	if (window) {
		voicePopoutWindows.delete(key);
	}
	return null;
}

export function setVoicePopoutAlwaysOnTop(senderId: number, frameName: string, flag: boolean): boolean {
	const window = getVoicePopoutWindow(voicePopoutKey(popoutOwnerId(senderId), frameName));
	if (!window) {
		return false;
	}
	window.setAlwaysOnTop(flag);
	return true;
}

export function setQuickCssEditorAlwaysOnTop(senderId: number, flag: boolean): boolean {
	const window = getQuickCssEditorWindow(popoutOwnerId(senderId));
	if (!window) {
		return false;
	}
	window.setAlwaysOnTop(flag);
	return true;
}

export function focusVoicePopoutWindow(senderId: number, frameName: string): boolean {
	const window = getVoicePopoutWindow(voicePopoutKey(popoutOwnerId(senderId), frameName));
	if (!window) {
		return false;
	}
	focusWindow(window);
	return true;
}

function getEffectiveUseNativeTitleBar(settings: DesktopWindowBehaviorSettings): boolean {
	if (process.platform === 'darwin') return false;
	return settings.useNativeTitleBar && !settings.allowTransparency;
}

function getWindowBackgroundColor(allowTransparency: boolean, theme: string | null = getPrebootTheme()): string {
	if (allowTransparency) {
		return TRANSPARENT_WINDOW_BACKGROUND_COLOR;
	}
	return THEME_WINDOW_BACKGROUND_COLORS[theme ?? ''] ?? DEFAULT_WINDOW_BACKGROUND_COLOR;
}

export function getAppViewBackgroundColor(theme: string | null): string {
	return getWindowBackgroundColor(getActiveAllowTransparency(), theme);
}

function getLaunchTitleWindowOptions(): Pick<Electron.BrowserWindowConstructorOptions, 'title'> {
	if (tabsFrameAttach !== null) return {};
	const title = getLaunchProductName();
	return title === null ? {} : {title};
}

function getWindowShadowOptions(
	allowTransparency: boolean,
): Pick<Electron.BrowserWindowConstructorOptions, 'hasShadow'> {
	if (process.platform !== 'linux' || !allowTransparency) return {};
	return {hasShadow: false};
}

function enterWindowsHtmlFullscreenChromeGuard(window: BrowserWindow): void {
	if (process.platform !== 'win32') return;
	if (windowsHtmlFullscreenStates.has(window)) return;
	const customChromeGuardActive = !getActiveUseNativeTitleBar();
	const bounds = forkBoundsBeforeHtmlFullscreen(window);
	const isMaximized = window.isMaximized();
	windowsHtmlFullscreenStates.set(window, {
		resizable: window.isResizable(),
		bounds,
		isMaximized,
		customChromeGuardActive,
	});
	if (!customChromeGuardActive) return;
	window.setBackgroundColor('#000000');
	window.setResizable(false);
}

function restoreWindowsHtmlFullscreenBounds(
	window: BrowserWindow,
	previous: {bounds: Bounds; isMaximized: boolean},
): void {
	if (!isAliveWindow(window) || windowsHtmlFullscreenStates.has(window)) return;
	if (previous.isMaximized || window.isMaximized()) return;
	window.setBounds(previous.bounds);
	saveWindowBounds();
}

export function leaveWindowsHtmlFullscreenChromeGuard(window: BrowserWindow): void {
	if (process.platform !== 'win32') return;
	const previous = windowsHtmlFullscreenStates.get(window);
	if (!previous) return;
	windowsHtmlFullscreenStates.delete(window);
	if (previous.customChromeGuardActive) {
		window.setResizable(previous.resizable);
		window.setBackgroundColor(getWindowBackgroundColor(getActiveAllowTransparency()));
	}
	restoreWindowsHtmlFullscreenBounds(window, previous);
}

function installHtmlFullscreenChromeGuard(window: BrowserWindow): void {
	window.on('enter-html-full-screen', () => {
		enterWindowsHtmlFullscreenChromeGuard(window);
	});
	window.on('leave-html-full-screen', () => {
		leaveWindowsHtmlFullscreenChromeGuard(window);
	});
	window.once('closed', () => {
		windowsHtmlFullscreenStates.delete(window);
	});
}

function getRendererAdditionalArguments(
	allowTransparency: boolean,
	useNativeTitleBar: boolean,
	allowNativeGateway: boolean,
): Array<string> {
	const args: Array<string> = [];
	if (allowTransparency) args.push(ACTIVE_ALLOW_TRANSPARENCY_RENDERER_ARG);
	if (useNativeTitleBar) args.push(ACTIVE_USE_NATIVE_TITLEBAR_RENDERER_ARG);
	if (allowNativeGateway && isNativeGatewayPermitted()) args.push(NATIVE_GATEWAY_TRANSPORT_AVAILABLE_RENDERER_ARG);
	return args;
}

function getDevToolsOptions(options: {forceDetach?: boolean} = {}): Electron.OpenDevToolsOptions | undefined {
	return options.forceDetach || getActiveAllowTransparency() ? {mode: 'detach', activate: true} : undefined;
}

function openWindowDevTools(window: BrowserWindow, options?: {forceDetach?: boolean}): void {
	window.webContents.openDevTools(getDevToolsOptions(options));
}

export function toggleWindowDevTools(window: BrowserWindow): void {
	if (window.webContents.isDevToolsOpened()) {
		window.webContents.closeDevTools();
		return;
	}
	openWindowDevTools(window);
}

function forwardMaximizeChanges(window: BrowserWindow): void {
	if (maximizeChangeForwarders.has(window)) {
		return;
	}
	maximizeChangeForwarders.add(window);
	window.on('maximize', () => {
		sendToAppContentsOf(window, 'window-maximize-change', true);
	});
	window.on('unmaximize', () => {
		sendToAppContentsOf(window, 'window-maximize-change', false);
	});
}

function trackQuickCssEditorWindow(ownerId: number, window: BrowserWindow): void {
	const existing = getQuickCssEditorWindow(ownerId);
	if (existing && existing !== window) {
		existing.close();
	}
	quickCssEditorWindows.set(ownerId, window);
	window.setAlwaysOnTop(true);
	window.setTitle(t('desktop.quickCss.windowTitle'));
	forwardMaximizeChanges(window);
	window.once('closed', () => {
		if (quickCssEditorWindows.get(ownerId) === window) {
			quickCssEditorWindows.delete(ownerId);
		}
	});
}

export function desktopUseNativeTitleBarPendingRestart(): boolean {
	if (process.platform === 'darwin') return false;
	if (initialUseNativeTitleBar === null) return false;
	return getEffectiveUseNativeTitleBar(getDesktopWindowBehaviorSettings()) !== initialUseNativeTitleBar;
}

export function desktopTransparencyPendingRestart(): boolean {
	if (initialAllowTransparency === null) return false;
	return getDesktopWindowBehaviorSettings().allowTransparency !== initialAllowTransparency;
}

function getLinuxWindowIconPath(): string | null {
	const baseIconName = '512x512.png';
	const candidatePaths = [
		path.join(getAppResourcesPath(), 'icons', baseIconName),
		path.join(getAppResourcesPath(), baseIconName),
		path.join(path.dirname(app.getPath('exe')), baseIconName),
	];
	for (const candidatePath of candidatePaths) {
		if (fs.existsSync(candidatePath)) {
			return candidatePath;
		}
	}
	return null;
}

function getPopoutWindowOptions(minWidth: number, minHeight: number): Electron.BrowserWindowConstructorOptions {
	const isMac = process.platform === 'darwin';
	const isLinux = process.platform === 'linux';
	const options: Electron.BrowserWindowConstructorOptions = {
		...getTitleBarWindowOptions(getActiveUseNativeTitleBar()),
		minWidth,
		minHeight,
		...(isMac ? {trafficLightPosition: CUSTOM_TITLEBAR_TRAFFIC_LIGHT_POSITION} : {}),
		backgroundColor: getWindowBackgroundColor(false),
		transparent: false,
		...getWindowShadowOptions(false),
		autoHideMenuBar: true,
		show: true,
	};
	if (isLinux) {
		const iconPath = getLinuxWindowIconPath();
		if (iconPath) {
			options.icon = iconPath;
		}
	}
	return options;
}

function getTitleBarWindowOptions(
	useNativeTitleBar: boolean,
): Pick<Electron.BrowserWindowConstructorOptions, 'titleBarStyle' | 'titleBarOverlay' | 'frame'> {
	const isMac = process.platform === 'darwin';
	const isWindows = process.platform === 'win32';
	const useCustomChrome = isMac || !useNativeTitleBar;
	return {
		titleBarStyle: useCustomChrome ? 'hidden' : undefined,
		titleBarOverlay: isWindows && useCustomChrome ? false : undefined,
		frame: isMac ? true : !useCustomChrome,
	};
}

function getSharedWebPreferences(
	allowTransparency: boolean,
	useNativeTitleBar: boolean,
	allowNativeGateway: boolean,
): Electron.WebPreferences {
	return {
		preload: getDesktopDistributionPath('preload', 'index.cjs'),
		enableBlinkFeatures: MEDIA_DEVICE_BLINK_FEATURES,
		contextIsolation: true,
		nodeIntegration: false,
		sandbox: false,
		webSecurity: true,
		allowRunningInsecureContent: false,
		spellcheck: process.platform !== 'linux',
		transparent: allowTransparency,
		additionalArguments: getRendererAdditionalArguments(allowTransparency, useNativeTitleBar, allowNativeGateway),
		v8CacheOptions: shouldDisableV8CodeCache(process.argv) ? 'none' : 'bypassHeatCheck',
	};
}

export function reloadWindowAfterBootStateFlush(window: BrowserWindow, ignoreCache: boolean): void {
	// Fork: a reload loses unsaved settings (tyne-chat/tyne#1271).
	if (forkAsksBeforeReload(window, ignoreCache)) return;
	const reload = (): void => {
		if (window.isDestroyed()) return;
		if (ignoreCache) window.webContents.reloadIgnoringCache();
		else window.webContents.reload();
	};
	if (window !== mainWindow) {
		reload();
		return;
	}
	void requestBootStateFlush(window.webContents, RELOAD_BOOT_STATE_FLUSH_TIMEOUT_MS, {frame: false})
		.catch(() => undefined)
		.finally(reload);
}

function revealMaximizedAfterRepaint(window: BrowserWindow, maximize: () => void): void {
	window.setOpacity(0);
	maximize();
	const {width, height} = window.getContentBounds();
	const zoom = window.webContents.getZoomFactor();
	const repainted = window.webContents.executeJavaScript(
		`new Promise((resolve) => {
			const settle = () => requestAnimationFrame(() => requestAnimationFrame(resolve));
			if (Math.abs(innerWidth * ${zoom} - ${width}) < 2 && Math.abs(innerHeight * ${zoom} - ${height}) < 2) settle();
			else addEventListener('resize', settle, {once: true});
		})`,
		true,
	);
	let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<void>((resolve) => {
		deadlineTimer = setTimeout(resolve, MAXIMIZED_REVEAL_REPAINT_TIMEOUT_MS);
	});
	void Promise.race([repainted, deadline])
		.catch(() => {})
		.finally(() => {
			if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
			if (!window.isDestroyed()) window.setOpacity(1);
		});
}

export function createWindow(options: CreateWindowOptions = {}): BrowserWindow {
	const startedAt = Date.now();
	const logPhase = (phase: string): void => {
		logger.info('Create window phase completed', {phase, elapsedMs: Date.now() - startedAt});
	};
	const primaryDisplay = screen.getPrimaryDisplay();
	const {width: screenWidth, height: screenHeight} = primaryDisplay.workAreaSize;
	const savedBounds = loadWindowBounds();
	lastRestorableMainWindowMaximized = Boolean(savedBounds?.isMaximized);
	logPhase('bounds');
	const windowWidth = savedBounds?.width ?? Math.min(DEFAULT_WINDOW_WIDTH, screenWidth);
	const windowHeight = savedBounds?.height ?? Math.min(DEFAULT_WINDOW_HEIGHT, screenHeight);
	const isMac = process.platform === 'darwin';
	const isLinux = process.platform === 'linux';
	const desktopWindowBehavior = getDesktopWindowBehaviorSettings();
	const allowTransparency = desktopWindowBehavior.allowTransparency;
	const useNativeTitleBar = getEffectiveUseNativeTitleBar(desktopWindowBehavior);
	const acceptFirstMouseOnFocus = isMac;
	initialUseNativeTitleBar = useNativeTitleBar;
	initialAllowTransparency = allowTransparency;
	const windowOptions: Electron.BrowserWindowConstructorOptions = {
		width: windowWidth,
		height: windowHeight,
		minWidth: MIN_WINDOW_WIDTH,
		minHeight: MIN_WINDOW_HEIGHT,
		show: false,
		...getLaunchTitleWindowOptions(),
		backgroundColor: getWindowBackgroundColor(allowTransparency),
		transparent: allowTransparency,
		...getWindowShadowOptions(allowTransparency),
		...getTitleBarWindowOptions(useNativeTitleBar),
		...(isMac ? {trafficLightPosition: CUSTOM_TITLEBAR_TRAFFIC_LIGHT_POSITION} : {}),
		acceptFirstMouse: acceptFirstMouseOnFocus,
		webPreferences:
			tabsFrameAttach === null
				? getSharedWebPreferences(allowTransparency, useNativeTitleBar, true)
				: getTabsFrameWebPreferences(allowTransparency),
	};
	if (isLinux) {
		const iconPath = getLinuxWindowIconPath();
		if (iconPath) {
			windowOptions.icon = iconPath;
		}
	}
	if (savedBounds?.x !== undefined && savedBounds?.y !== undefined) {
		windowOptions.x = savedBounds.x;
		windowOptions.y = savedBounds.y;
	} else {
		windowOptions.center = true;
	}
	mainWindow = new BrowserWindow(withHeadlessWindowOptions(windowOptions, isHeadless()));
	armHiddenWindowMemoryRelease(mainWindow);
	forwardWindowShownChanges(mainWindow);
	signalMainWindowCreated(mainWindow);
	mainWindowRendererGone = false;
	installHtmlFullscreenChromeGuard(mainWindow);
	lastGoodWindowBounds = mainWindow.getNormalBounds();
	logPhase('browser-window');
	let pendingMaximize = Boolean(savedBounds?.isMaximized);
	const applyPendingMaximize = (window: BrowserWindow): void => {
		if (!pendingMaximize) return;
		pendingMaximize = false;
		window.maximize();
	};
	const createdWindow = mainWindow;
	createdWindow.once('show', () => applyPendingMaximize(createdWindow));
	let revealShowsWindow = !options.startHidden && !isHeadless();
	const releasePendingReveal = (): void => {
		if (pendingMainWindowReveal?.window === createdWindow) {
			pendingMainWindowReveal = null;
		}
	};
	const revealGate = new MainWindowRevealGate({
		onReveal: (reason) => {
			releasePendingReveal();
			logger.info('Main window revealed', {reason, revealShowsWindow, elapsedMs: Date.now() - startedAt});
			if (
				reason !== MainWindowRevealReason.CONTENT_PAINTED &&
				reason !== MainWindowRevealReason.NATIVE_FRAME_DEADLINE &&
				reason !== MainWindowRevealReason.NATIVE_FRAME_READY &&
				reason !== MainWindowRevealReason.FRAME_PAINTED
			) {
				logger.warn('The renderer never reported painted content, revealing the main window anyway', {reason});
			}
			if (!revealShowsWindow) {
				signalMainWindowReady();
				return;
			}
			if (!isAliveWindow(createdWindow) || createdWindow.isVisible()) return;
			if (pendingMaximize && process.platform !== 'linux') {
				revealMaximizedAfterRepaint(createdWindow, () => applyPendingMaximize(createdWindow));
				return;
			}
			applyPendingMaximize(createdWindow);
			createdWindow.show();
		},
	});
	const bootFrame = new MainWindowBootFrame(
		createdWindow,
		options.liveFrameDeadlineMs ?? process.uptime() * 1000 + MAIN_WINDOW_LIVE_FRAME_WAIT_MS,
		(late) => revealGate.markNativeFramePainted(late),
	);
	mainWindowBootFrame = bootFrame;
	pendingMainWindowReveal = {
		window: createdWindow,
		requestShow: () => {
			revealShowsWindow = !isHeadless();
		},
	};
	const isTopFrameOfCreatedWindow = (event: Electron.IpcMainEvent): boolean =>
		!createdWindow.isDestroyed() &&
		event.sender === createdWindow.webContents &&
		event.senderFrame != null &&
		event.senderFrame.parent == null;
	const onFirstContentPainted = (event: Electron.IpcMainEvent): void => {
		if (isTopFrameOfCreatedWindow(event) && isTrustedOrigin(event.senderFrame?.url)) {
			bootFrame.dispose();
			revealGate.markContentPainted();
		}
	};
	const onBootFramePainted = (event: Electron.IpcMainEvent): void => {
		if (isTopFrameOfCreatedWindow(event) && isTrustedOrigin(event.senderFrame?.url)) {
			if (!bootFrame.markDOMFramePainted()) {
				bootFrame.dispose();
				revealGate.markFramePainted();
			}
		}
	};
	const onBootFrameDropped = (event: Electron.IpcMainEvent): void => {
		if (isTopFrameOfCreatedWindow(event)) bootFrame.dispose();
	};
	const onBootFrameInput = (event: Electron.IpcMainEvent, value: unknown): void => {
		if (!isTopFrameOfCreatedWindow(event) || !isTrustedOrigin(event.senderFrame?.url ?? '')) return;
		const inputs = readBootFrameInputs(value);
		if (inputs === null) {
			logger.warn('Ignored input held under the boot frame because it was malformed');
			return;
		}
		logger.info('Replaying input held under the boot frame', {count: inputs.length});
		replayBootFrameInputs(createdWindow.webContents, inputs);
	};
	ipcMain.on(DESKTOP_FIRST_CONTENT_PAINTED_CHANNEL, onFirstContentPainted);
	ipcMain.on(DESKTOP_BOOT_STATE_CHANNELS.framePainted, onBootFramePainted);
	ipcMain.on(DESKTOP_BOOT_STATE_CHANNELS.frameDropped, onBootFrameDropped);
	ipcMain.on(DESKTOP_BOOT_STATE_CHANNELS.replayInput, onBootFrameInput);
	createdWindow.once('closed', () => {
		bootFrame.dispose();
		if (mainWindowBootFrame === bootFrame) mainWindowBootFrame = null;
		ipcMain.removeListener(DESKTOP_FIRST_CONTENT_PAINTED_CHANNEL, onFirstContentPainted);
		ipcMain.removeListener(DESKTOP_BOOT_STATE_CHANNELS.framePainted, onBootFramePainted);
		ipcMain.removeListener(DESKTOP_BOOT_STATE_CHANNELS.frameDropped, onBootFrameDropped);
		ipcMain.removeListener(DESKTOP_BOOT_STATE_CHANNELS.replayInput, onBootFrameInput);
		releasePendingReveal();
		revealGate.dispose();
	});
	createdWindow.once('show', () => {
		releasePendingReveal();
		revealGate.dispose();
		signalMainWindowReady();
	});
	let readyToShow = false;
	createdWindow.once('ready-to-show', () => {
		readyToShow = true;
	});
	void (options.rendererReadiness ?? Promise.resolve()).then(
		() => {
			if (createdWindow.isDestroyed()) return;
			revealGate.start();
			if (readyToShow) revealGate.markReadyToShow();
			else createdWindow.once('ready-to-show', () => revealGate.markReadyToShow());
		},
		() => revealGate.dispose(),
	);
	let saveTimeout: NodeJS.Timeout | null = null;
	const debouncedSave = () => {
		if (saveTimeout) clearTimeout(saveTimeout);
		saveTimeout = setTimeout(() => {
			saveWindowBounds();
		}, 500);
	};
	mainWindow.on('resize', debouncedSave);
	mainWindow.on('move', debouncedSave);
	let liveResizeActive = false;
	let liveResizeIdleTimeout: NodeJS.Timeout | null = null;
	const sendLiveResizeState = (active: boolean) => {
		if (liveResizeActive === active) return;
		liveResizeActive = active;
		if (!mainWindow || mainWindow.isDestroyed()) return;
		sendToAppContentsOf(mainWindow, 'window-live-resize-change', active);
	};
	const endLiveResize = () => {
		if (liveResizeIdleTimeout) {
			clearTimeout(liveResizeIdleTimeout);
			liveResizeIdleTimeout = null;
		}
		sendLiveResizeState(false);
	};
	mainWindow.on('will-resize', () => {
		sendLiveResizeState(true);
		if (liveResizeIdleTimeout) clearTimeout(liveResizeIdleTimeout);
		liveResizeIdleTimeout = setTimeout(endLiveResize, LIVE_RESIZE_IDLE_MS);
	});
	mainWindow.on('resized', endLiveResize);
	mainWindow.on('blur', endLiveResize);
	mainWindow.on('maximize', () => {
		lastRestorableMainWindowMaximized = true;
		saveWindowBounds();
		if (mainWindow) sendToAppContentsOf(mainWindow, 'window-maximize-change', true);
	});
	mainWindow.on('unmaximize', () => {
		const window = mainWindow;
		setTimeout(() => {
			if (mainWindow !== window) return;
			if (!isAliveWindow(window)) return;
			if (!window.isMinimized()) {
				lastRestorableMainWindowMaximized = false;
			}
			saveWindowBounds();
		}, 0);
		if (mainWindow) sendToAppContentsOf(mainWindow, 'window-maximize-change', false);
	});
	mainWindow.on('minimize', () => {
		if (!isQuitting && shouldHideMainWindowOnMinimize()) {
			mainWindow?.hide();
			refreshDesktopTrayMenu();
		}
	});
	mainWindow.on('restore', refreshDesktopTrayMenu);
	mainWindow.on('show', refreshDesktopTrayMenu);
	mainWindow.on('show', wakeDesktopUpdatePoll);
	mainWindow.on('hide', refreshDesktopTrayMenu);
	if (process.platform === 'win32') {
		mainWindow.hookWindowMessage(WM_SYSCOMMAND, (wParam) => {
			if (readSystemCommand(wParam) === SC_CLOSE) {
				mainWindowUserCloseRequested = true;
			}
		});
	}
	mainWindow.on('close', (event) => {
		if (saveTimeout) clearTimeout(saveTimeout);
		endLiveResize();
		saveWindowBounds();
		const externalCloseRequest = !mainWindowUserCloseRequested;
		mainWindowUserCloseRequested = false;
		const closeAction = getMainWindowCloseAction({
			platform: process.platform,
			isQuitting,
			closingForUpdate: closingMainWindowForUpdate,
			keepInTray: shouldKeepMainWindowInTrayOnClose(),
			externalCloseRequest,
		});
		quitAfterMainWindowCloses = closeAction === 'quit';
		if (closeAction === 'hide') {
			event.preventDefault();
			logger.info(
				process.platform === 'darwin'
					? 'Window close hid the app. Use Quit to terminate the process'
					: 'Window close hid the app to the tray. Use Quit to terminate the process',
			);
			if (mainWindow) hideWindowLeavingFullScreen(mainWindow);
			refreshDesktopTrayMenu();
		}
	});
	mainWindow.on('closed', () => {
		mainWindow = null;
		if (quitAfterMainWindowCloses && !isQuitting) {
			logger.info('The main window closed and close to tray is off, quitting');
			app.quit();
		}
	});
	mainWindow.setMenuBarVisibility(false);
	if (process.platform === 'win32') {
		mainWindow.on('show', () => {
			refreshWindowsBadgeOverlay(mainWindow);
		});
	}
	if (process.platform === 'linux') {
		mainWindow.on('show', reemitLinuxLauncherBadge);
		mainWindow.on('focus', reemitLinuxLauncherBadge);
	}
	if (tabsFrameAttach !== null) {
		bootFrame.dispose();
		lockDownTabsFrame(mainWindow.webContents);
		tabsFrameAttach(createdWindow, {markContentPainted: () => revealGate.markContentPainted()});
		logPhase('tabs-frame');
		return mainWindow;
	}
	const webContents = mainWindow.webContents;
	installAppSessionPolicies(webContents.session);
	registerDisplayMediaRequestHandler(webContents.session, webContents, () => true);
	let rendererGoneReloaded = false;
	let lastRendererGoneAt = 0;
	if (shouldOpenDevToolsOnLaunch(process.argv)) {
		logger.info('Opening DevTools for this launch');
		setTimeout(() => {
			if (isAliveWindow(mainWindow)) {
				openWindowDevTools(mainWindow, {forceDetach: true});
			}
		}, 0);
	}
	webContents.on('render-process-gone', (_event, details) => {
		logger.error('Render process gone', {url: webContents.getURL(), details});
		drainPendingDisplayMediaRequests(`render-process-gone:${details.reason}`);
		resetStreamingPriority();
		resetViewerDisplayAwake();
		const now = Date.now();
		const repeated = now - lastRendererGoneAt < RENDERER_GONE_REPEAT_WINDOW_MS;
		lastRendererGoneAt = now;
		mainWindowRendererGone = true;
		const action = getMainWindowRendererGoneAction(details, {
			platform: process.platform,
			isQuitting,
			isMainWindowHidden: isAliveWindow(mainWindow) && !mainWindow.isVisible(),
			closeToTrayEnabled: shouldHideMainWindowOnClose(),
			reloadedRecently: rendererGoneReloaded && repeated,
		});
		if (action === 'quit') {
			logger.error('Quitting after renderer process termination', {details, repeated});
			app.quit();
			return;
		}
		if (action === 'defer-reload') {
			logger.warn('Deferring hidden main window renderer recovery until the window is shown', {details, repeated});
			return;
		}
		if (action === 'reload' && isAliveWindow(mainWindow)) {
			rendererGoneReloaded = true;
			reloadMainWindowRendererAfterGone(`render-process-gone:${details.reason}`, details);
		}
	});
	let firstDocumentLoaded = false;
	webContents.once('did-finish-load', () => {
		firstDocumentLoaded = true;
	});
	webContents.on('did-start-navigation', (_event, _url, isSameDoc, isMainFrame) => {
		if (isMainFrame && !isSameDoc) {
			drainPendingDisplayMediaRequests('did-start-navigation');
			resetStreamingPriority();
			resetViewerDisplayAwake();
			if (firstDocumentLoaded) {
				allowRememberedRuntimePlans();
				void prepareBootStateReload();
			}
		}
	});
	attachAppContentsHandlers(webContents);
	attachForkAppWindows(mainWindow);
	logPhase('handlers');
	let appLoadFailurePrompt: AbortController | null = null;
	const dismissAppLoadFailurePrompt = () => {
		appLoadFailurePrompt?.abort();
		appLoadFailurePrompt = null;
	};
	const appLoadRetry = createAppLoadRetry({
		webContents,
		appUrl: resolveDesktopLandingUrl(app.getPath('userData')),
		logger,
		isTrustedUrl: isTrustedOrigin,
		onCommitted: dismissAppLoadFailurePrompt,
		onRepeatedFailure: (failure) => {
			const window = mainWindow;
			if (appLoadFailurePrompt || !isAliveWindow(window) || !window.isVisible()) return;
			const prompt = new AbortController();
			appLoadFailurePrompt = prompt;
			void dialog
				.showMessageBox(window, {
					type: 'warning',
					buttons: [t('desktop.appLoad.retry'), t('desktop.tray.quit')],
					defaultId: 0,
					cancelId: 0,
					title: t('desktop.appLoad.failedTitle'),
					message: t('desktop.appLoad.failedMessage'),
					detail: `${failure.errorDescription} (${failure.errorCode})\n${failure.url}`,
					noLink: true,
					signal: prompt.signal,
				})
				.then(({response}) => {
					if (appLoadFailurePrompt === prompt) appLoadFailurePrompt = null;
					if (prompt.signal.aborted || isQuitting) return;
					if (response === 1) {
						app.quit();
						return;
					}
					appLoadRetry.retryNow();
				});
		},
	});
	webContents.on('did-finish-load', () => {
		rendererGoneReloaded = false;
		mainWindowRendererGone = false;
	});
	appLoadRetry.start();
	logPhase('load-url-dispatched');
	return mainWindow;
}

function lockDownTabsFrame(contents: Electron.WebContents): void {
	contents.setWindowOpenHandler(() => ({action: 'deny'}));
	contents.on('will-navigate', (event) => event.preventDefault());
	contents.on('will-frame-navigate', (event) => event.preventDefault());
	denyAllSessionPermissions(contents.session);
}

function denyAllSessionPermissions(session: Electron.Session): void {
	session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
	session.setPermissionCheckHandler(() => false);
	session.setDevicePermissionHandler(() => false);
	session.setDisplayMediaRequestHandler((_request, callback) => callback(null));
	session.removeAllListeners('select-hid-device');
	session.on('select-hid-device', (event, _details, callback) => {
		event.preventDefault();
		callback();
	});
}

function getTabsFrameWebPreferences(allowTransparency: boolean): Electron.WebPreferences {
	return {
		contextIsolation: true,
		nodeIntegration: false,
		sandbox: true,
		webSecurity: true,
		transparent: allowTransparency,
		spellcheck: false,
	};
}

export function getAppViewWebPreferences(session: Electron.Session): Electron.WebPreferences {
	return {
		...getSharedWebPreferences(getActiveAllowTransparency(), getActiveUseNativeTitleBar(), true),
		session,
	};
}

const capturePermissionTypes = new Set(['media', 'display-capture']);

export function installAppSessionPolicies(
	session: Electron.Session,
	mayCapture: (requester: Electron.WebContents) => boolean = () => true,
): void {
	runtimeSecurity.install(session);
	session.setDevicePermissionHandler(({deviceType, origin}) => {
		if (!origin || !isTrustedOrigin(origin)) {
			return false;
		}
		return webAuthnDeviceTypes.has(deviceType);
	});
	session.removeAllListeners('select-hid-device');
	session.on('select-hid-device', (event, details, callback) => {
		event.preventDefault();
		logger.warn('Cancelling WebHID device selection request', {origin: details.frame?.url});
		callback();
	});
	session.setPermissionRequestHandler((requester, permission, callback, details) => {
		const origin = details.requestingUrl || requester.getURL();
		const trusted = isTrustedOrigin(origin);
		const permissionName = String(permission);
		if (!trusted) {
			if (permissionName === 'fullscreen' && isTrustedOrigin(requester.getURL())) {
				callback(true);
				return;
			}
			callback(false);
			return;
		}
		if (webAuthnPermissionTypes.has(permission)) {
			callback(true);
			return;
		}
		if (trustedRendererPermissionTypes.has(permissionName)) {
			callback(!capturePermissionTypes.has(permissionName) || mayCapture(requester));
			return;
		}
		callback(false);
	});
	session.setPermissionCheckHandler((requester, permission, requestingOrigin, details) => {
		const origin = requestingOrigin || details?.requestingUrl || requester?.getURL();
		const embeddingOrigin = details?.embeddingOrigin;
		const permissionName = String(permission);
		if (!requester) return false;
		if (permissionName === 'fullscreen') {
			const topLevel = embeddingOrigin || requester.getURL();
			if (isTrustedOrigin(topLevel)) {
				return true;
			}
		}
		if (!isTrustedOrigin(origin)) {
			return false;
		}
		if (embeddingOrigin && !isTrustedOrigin(embeddingOrigin)) {
			return false;
		}
		if (webAuthnPermissionTypes.has(permission)) {
			return true;
		}
		if (trustedRendererPermissionTypes.has(permissionName)) {
			return !capturePermissionTypes.has(permissionName) || mayCapture(requester);
		}
		return false;
	});
}

export function forgetAppSessionPolicies(session: Electron.Session): void {
	runtimeSecurity.uninstall(session);
	denyAllSessionPermissions(session);
}

export function attachAppContentsHandlers(webContents: Electron.WebContents): void {
	if (shouldForwardRendererConsoleToMainLog(process.argv)) {
		webContents.on('console-message', (event, _legacyLevel, legacyMessage, legacyLine, legacySourceId) => {
			const details = event as Electron.Event<Electron.WebContentsConsoleMessageEventParams>;
			const level = details.level ?? 'info';
			const message = details.message || legacyMessage;
			const metadata = {
				level,
				sourceId: details.sourceId || legacySourceId || undefined,
				lineNumber: details.lineNumber || legacyLine || undefined,
			};
			if (level === 'error') {
				logger.error('Renderer console:', message, metadata);
			} else if (level === 'warning') {
				logger.warn('Renderer console:', message, metadata);
			} else if (level === 'debug') {
				logger.debug('Renderer console:', message, metadata);
			} else {
				logger.info('Renderer console:', message, metadata);
			}
		});
	}
	webContents.on('preload-error', (_event, preloadPath, error) => {
		logger.error('Preload script failed:', {preloadPath, error});
	});
	webContents.on('unresponsive', () => {
		logger.warn('Renderer became unresponsive', {url: webContents.getURL()});
	});
	webContents.on('responsive', () => {
		logger.info('Renderer became responsive', {url: webContents.getURL()});
	});
	registerSpellcheck(webContents);
	getDesktopLocalAppAuthorization().authorize(webContents);
	webContents.on('will-navigate', (event, url) => {
		preventUntrustedNavigation(event, url, true);
	});
	webContents.on('will-frame-navigate', (event) => {
		preventUntrustedNavigation(event, event.url, event.isMainFrame);
	});
	const ownerId = webContents.id;
	webContents.on('did-create-window', (window, details) => {
		const childId = window.webContents.id;
		popoutOwnerIds.set(childId, ownerId);
		window.once('closed', () => {
			if (popoutOwnerIds.get(childId) === ownerId) popoutOwnerIds.delete(childId);
		});
		if (details.frameName === QUICK_CSS_EDITOR_WINDOW_KEY) {
			trackQuickCssEditorWindow(ownerId, window);
		}
		if (isVoicePopoutWindowName(details.frameName)) {
			trackVoicePopoutWindow(voicePopoutKey(ownerId, details.frameName), window);
		}
		if (process.platform !== 'darwin') window.removeMenu();
		attachChildWindowGuards(window.webContents);
		window.webContents.on('before-input-event', (event, input) => {
			if (input.type === 'keyDown' && input.key.toLowerCase() === 'i' && input.shift && (input.control || input.meta)) {
				event.preventDefault();
				toggleWindowDevTools(window);
			}
		});
		if (shouldOpenDevToolsOnLaunch(process.argv)) {
			logger.info('Opening DevTools for child window', details.frameName);
			openWindowDevTools(window, {forceDetach: true});
		}
	});
	webContents.setWindowOpenHandler(({url, frameName}) => {
		if (isVoicePopoutWindowName(frameName) && url === 'about:blank') {
			if (!isActiveOrLeaseHolderContents(webContents)) {
				logger.warn('Denied voice popout window: account is in the background', {frameName});
				return {action: 'deny'};
			}
			if (!hasVoicePopoutCapacity(ownerId)) {
				logger.warn('Denied voice popout window: capacity reached', {frameName});
				return {action: 'deny'};
			}
			return {
				action: 'allow',
				overrideBrowserWindowOptions: getPopoutWindowOptions(VOICE_POPOUT_MIN_WIDTH, VOICE_POPOUT_MIN_HEIGHT),
			};
		}
		if (frameName === QUICK_CSS_EDITOR_WINDOW_KEY && url === 'about:blank') {
			if (!isActiveTabContents(webContents)) {
				logger.warn('Denied Quick CSS editor window: account is in the background');
				return {action: 'deny'};
			}
			return {
				action: 'allow',
				overrideBrowserWindowOptions: {
					...getPopoutWindowOptions(QUICK_CSS_EDITOR_MIN_WIDTH, QUICK_CSS_EDITOR_MIN_HEIGHT),
					title: t('desktop.quickCss.windowTitle'),
				},
			};
		}
		openExternalDeduped(url).catch((error) => {
			log.warn('Failed to open external URL from window-open:', error);
		});
		return {action: 'deny'};
	});
}

export function showWindow(): void {
	if (isHeadless()) return;
	if (!mainWindow) {
		showFrontExtraAppWindow();
		return;
	}
	if (mainWindow && pendingMainWindowReveal?.window === mainWindow && !mainWindow.isVisible()) {
		pendingMainWindowReveal.requestShow();
		return;
	}
	if (mainWindow) {
		cancelPendingFullScreenHide(mainWindow);
		if (mainWindow.isMinimized()) {
			mainWindow.restore();
		}
		ensureWindowOnScreen(mainWindow);
		recoverMainWindowRendererBeforeShow('show-window');
		if (process.platform === 'darwin') {
			try {
				app.dock?.show();
			} catch (error) {
				log.warn('[Window] Failed to show dock:', error);
			}
			try {
				app.focus({steal: true});
			} catch (error) {
				log.warn('[Window] Failed to focus app:', error);
			}
			try {
				mainWindow.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true});
			} catch (error) {
				log.warn('[Window] Failed to set visible on all workspaces:', error);
			}
			mainWindow.show();
			mainWindow.focus();
			setTimeout(() => {
				if (!mainWindow || mainWindow.isDestroyed()) return;
				try {
					mainWindow.setVisibleOnAllWorkspaces(false);
				} catch (error) {
					log.warn('[Window] Failed to disable visible on all workspaces:', error);
				}
			}, 250);
		} else {
			mainWindow.show();
			mainWindow.focus();
		}
	}
}

export function hideWindow(): void {
	if (mainWindow) {
		hideWindowLeavingFullScreen(mainWindow);
	}
}

export function setQuitting(quitting: boolean): void {
	if (quitting && !isQuitting) saveForkWindowSessionBeforeQuit();
	isQuitting = quitting;
	if (quitting) mainWindowBootFrame?.dispose();
}

export async function reloadMainWindowForUpdate(): Promise<boolean> {
	mainWindowBootFrame?.dispose();
	if (tabsReloadForUpdate !== null) {
		const window = mainWindow;
		return await tabsReloadForUpdate(async () => {
			if (isAliveWindow(window)) await closeAppWindowsForUpdate(window, {keepShellPages: true});
		});
	}
	const window = mainWindow;
	if (!isAliveWindow(window) || window.webContents.isDestroyed()) {
		return false;
	}
	await closeAppWindowsForUpdate(window, {keepShellPages: true});
	if (window.isDestroyed() || window.webContents.isDestroyed()) {
		return false;
	}
	const committed = waitForReloadCommit(window.webContents);
	window.webContents.reload();
	if (await committed) {
		return true;
	}
	logger.warn('The main window did not start reloading for the update, replacing it', {
		timeoutMs: UPDATE_RELOAD_COMMIT_TIMEOUT_MS,
	});
	if (!window.isDestroyed()) {
		window.destroy();
	}
	return false;
}

function waitForReloadCommit(contents: Electron.WebContents): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		const finish = (committed: boolean): void => {
			clearTimeout(timer);
			contents.removeListener('did-navigate', onCommit);
			contents.removeListener('destroyed', onDestroyed);
			resolve(committed);
		};
		const onCommit = (): void => finish(true);
		const onDestroyed = (): void => finish(false);
		const timer = setTimeout(() => finish(false), UPDATE_RELOAD_COMMIT_TIMEOUT_MS);
		contents.once('did-navigate', onCommit);
		contents.once('destroyed', onDestroyed);
	});
}

function showsShellPage(window: BrowserWindow): boolean {
	return !window.webContents.isDestroyed() && window.webContents.getURL().startsWith(SHELL_PAGE_URL_PREFIX);
}

async function closeAppWindowsForUpdate(
	keep: BrowserWindow,
	{keepShellPages = false}: {readonly keepShellPages?: boolean} = {},
): Promise<void> {
	const closing = BrowserWindow.getAllWindows().filter(
		(window) => window !== keep && !window.isDestroyed() && !(keepShellPages && showsShellPage(window)),
	);
	closingMainWindowForUpdate = true;
	try {
		await Promise.all(
			closing.map(
				(window) =>
					new Promise<void>((resolve) => {
						let deadline: NodeJS.Timeout | null = null;
						window.once('closed', () => {
							if (deadline != null) clearTimeout(deadline);
							resolve();
						});
						if (!window.isClosable()) {
							window.destroy();
							return;
						}
						deadline = setTimeout(() => {
							logger.warn('A window did not close for the update in time, destroying it');
							if (!window.isDestroyed()) window.destroy();
						}, CLOSE_FOR_UPDATE_TIMEOUT_MS);
						window.webContents.once('will-prevent-unload', (event) => {
							event.preventDefault();
						});
						window.close();
					}),
			),
		);
	} finally {
		closingMainWindowForUpdate = false;
	}
}

// ---------------------------------------------------------------------------------------------
// Fork: more than one app window.
//
// Upstream has a single app window. This fork can open more of them ("Open in new window" in the
// app, File > New window), remembers where every window was and what it showed, and brings them
// all back at the next launch. The code for that is below, so upstream's code above stays as it
// is apart from a few one-line calls into this block. What needs no Electron is in
// ForkWindowSession.ts and ForkWindowCoordination.ts, which have unit tests.
//
// An extra window is a second copy of the app document. It loads through the same retry loop as
// the main window, gets the same navigation guards and popout handling, and counts as an app
// document in isAppDocumentWindowContents, which is what lets it use the instance runtime and
// the native gateway. Each window has its own connection to the server.
// ---------------------------------------------------------------------------------------------

const FORK_WINDOW_SESSION_SAVE_DELAY_MS = 500;
// As long as upstream waits before it saves the main window's bounds.
const FORK_WINDOW_RESTING_BOUNDS_DELAY_MS = 500;
const FORK_WINDOW_LOAD_SETTLE_TIMEOUT_MS = 8000;
const FORK_WINDOW_RESTACK_PERIOD_MS = 30000;

interface OpenAppWindowOptions {
	readonly route?: string | null;
	readonly bounds?: ForkWindowBounds;
	readonly isMaximized?: boolean;
	readonly focus?: boolean;
	// The place tabs the window starts with.
	readonly tabs?: ForkWindowTabSet;
}

interface ForkRestoredWindowStack {
	readonly order: ReadonlyArray<BrowserWindow>;
	readonly focused: BrowserWindow | null;
	readonly until: number;
}

const forkExtraAppWindows = new Set<BrowserWindow>();
// App windows from the back of the stack to the front, by when each last had focus.
const forkWindowStack: Array<BrowserWindow> = [];
const forkWindowRoutes = new WeakMap<BrowserWindow, string>();
const forkWindowMaximized = new WeakMap<BrowserWindow, boolean>();
const forkWindowLoadQueue = new ForkWindowLoadQueue();
const forkNotificationClaims = new ForkNotificationClaims();
const forkWindowAccountSync = new ForkWindowAccountSync();
const forkWindowRestingBounds = new ForkWindowRestingBounds();
const forkWindowTabs = new ForkWindowTabs();
let forkMainWindowAttached = false;
let forkWindowSessionSaveTimer: NodeJS.Timeout | null = null;
let forkWindowSessionReady = false;
let forkWindowSessionCleared = false;
let forkWindowSessionRestorePending = false;
let forkMainWindowSignedIn = false;
let forkWindowIpcRegistered = false;
let forkRestoredWindowStack: ForkRestoredWindowStack | null = null;

export function getAppWindows(): Array<BrowserWindow> {
	return [mainWindow, ...forkExtraAppWindows].filter(isAliveWindow);
}

function frontExtraAppWindow(): BrowserWindow | null {
	for (let index = forkWindowStack.length - 1; index >= 0; index -= 1) {
		const window = forkWindowStack[index];
		if (forkExtraAppWindows.has(window) && isAliveWindow(window)) return window;
	}
	return [...forkExtraAppWindows].find(isAliveWindow) ?? null;
}

function showFrontExtraAppWindow(): void {
	const window = frontExtraAppWindow();
	if (window == null) return;
	if (window.isMinimized()) window.restore();
	window.show();
	window.focus();
}

function appWindowForContents(contents: Electron.WebContents): BrowserWindow | null {
	return getAppWindows().find((window) => window.webContents === contents) ?? null;
}

// The app window an IPC message came from, or null unless it was sent by that window's own
// top-level app document.
function appWindowForIpcSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): BrowserWindow | null {
	const window = appWindowForContents(event.sender);
	if (window == null) return null;
	try {
		const frame = event.senderFrame;
		if (frame == null || frame.detached || frame.parent != null || !isTrustedOrigin(frame.url)) return null;
	} catch {
		return null;
	}
	return window;
}

function forkWindowSessionFilePath(): string {
	return path.join(app.getPath('userData'), FORK_WINDOW_SESSION_FILE_NAME);
}

function cancelForkWindowSessionSave(): void {
	if (forkWindowSessionSaveTimer) {
		clearTimeout(forkWindowSessionSaveTimer);
		forkWindowSessionSaveTimer = null;
	}
}

function scheduleForkWindowSessionSave(): void {
	if (isQuitting || closingMainWindowForUpdate || !forkWindowSessionReady) return;
	forkWindowSessionCleared = false;
	cancelForkWindowSessionSave();
	forkWindowSessionSaveTimer = setTimeout(() => {
		forkWindowSessionSaveTimer = null;
		// While the app quits its windows close one by one, which must not shrink the saved layout.
		if (!isQuitting) saveForkWindowSession();
	}, FORK_WINDOW_SESSION_SAVE_DELAY_MS);
}

function forkWindowSessionEntry(
	window: BrowserWindow,
	isMainEntry: boolean,
	isFocused: boolean,
): ForkWindowSessionEntry | null {
	const route = forkWindowRoutes.get(window) ?? forkAppWindowRouteFromUrl(window.webContents.getURL(), DESKTOP_APP_URL);
	if (route == null && !isMainEntry) return null;
	const {x, y, width, height} = window.getNormalBounds();
	const wasMaximized = window === mainWindow ? lastRestorableMainWindowMaximized : forkWindowMaximized.get(window);
	// A window that is minimized, in the tray, or restored but not shown yet is not maximized
	// right now, so go by what it was (or is about to be).
	const onScreen = window.isVisible() && !window.isMinimized();
	const tabs = window === mainWindow ? null : forkWindowTabs.tabsOf(window.webContents.id);
	return {
		...(tabs === null ? {} : {tabs}),
		route,
		bounds: {x, y, width, height},
		isMaximized: onScreen ? window.isMaximized() : Boolean(wasMaximized),
		isMainWindow: isMainEntry,
		isFocused,
	};
}

function saveForkWindowSession(): void {
	if (!forkWindowSessionReady || forkWindowSessionCleared) return;
	if (!getDesktopWindowBehaviorSettings().rememberWindowState) return;
	const windows = getAppWindows();
	if (windows.length === 0) return;
	if (windows.some((window) => windowsHtmlFullscreenStates.has(window))) return;
	try {
		const stacked = forkWindowStack.filter((window) => windows.includes(window));
		const ordered = [...windows.filter((window) => !stacked.includes(window)), ...stacked];
		const front = ordered[ordered.length - 1];
		const osFocused = BrowserWindow.getFocusedWindow();
		const focused = osFocused != null && windows.includes(osFocused) ? osFocused : front;
		// With the main window closed, the frontmost window opens as the main window next time.
		const mainEntryWindow = isAliveWindow(mainWindow) ? mainWindow : front;
		const entries: Array<ForkWindowSessionEntry> = [];
		for (const window of ordered) {
			const entry = forkWindowSessionEntry(window, window === mainEntryWindow, window === focused);
			if (entry == null) continue;
			entries.push(entry);
			if (entry.isMainWindow && window !== mainWindow) {
				const state: WindowBounds = {...entry.bounds, isMaximized: entry.isMaximized};
				fs.writeFileSync(getWindowStateFile(), JSON.stringify(state, null, 2), 'utf-8');
				if (entry.route != null) recordDesktopLastRoute(app.getPath('userData'), entry.route);
			}
		}
		fs.writeFileSync(forkWindowSessionFilePath(), serializeForkWindowSession(entries), 'utf8');
	} catch (error) {
		logger.warn('Failed to save the window layout', {error});
	}
}

function saveForkWindowSessionBeforeQuit(): void {
	cancelForkWindowSessionSave();
	saveForkWindowSession();
}

// Upstream closes every window but one before it reloads or replaces the app for an update
// (closeAppWindowsForUpdate). That is not the user closing them, so the layout is saved as it
// stands when the first window is asked to close and then left alone. It comes back the next
// time the main window is signed in: after the reload, or at the next launch.
function holdForkWindowSessionForUpdate(): void {
	if (!closingMainWindowForUpdate || !forkWindowSessionReady) return;
	cancelForkWindowSessionSave();
	saveForkWindowSession();
	forkWindowSessionReady = false;
	forkWindowSessionRestorePending = true;
	forkMainWindowSignedIn = false;
}

// Closing a window loses the settings someone is editing in it, and closing the main window without a
// tray quits the app, with whatever the other windows hold (tyne-chat/tyne#1271). Runs after upstream's
// own listener, which hides the main window instead where the app stays in the tray.
function holdCloseForUnsavedEdits(window: BrowserWindow, event: Electron.Event): void {
	if (event.defaultPrevented || isQuitting || closingMainWindowForUpdate) return;
	const endsTheApp = window === mainWindow && quitAfterMainWindowCloses;
	const closeAgain = (): void => {
		if (!window.isDestroyed()) window.close();
	};
	if (forkAsksAboutUnsavedEdits(closeAgain, endsTheApp ? undefined : window.webContents)) event.preventDefault();
}

function forkAsksBeforeReload(window: BrowserWindow, ignoreCache: boolean): boolean {
	const reloadAgain = (): void => {
		if (!window.isDestroyed()) reloadWindowAfterBootStateFlush(window, ignoreCache);
	};
	return forkAsksAboutUnsavedEdits(reloadAgain, window.webContents);
}

function clearForkWindowSession(): void {
	forkWindowSessionCleared = true;
	cancelForkWindowSessionSave();
	try {
		fs.rmSync(forkWindowSessionFilePath(), {force: true});
	} catch (error) {
		logger.warn('Failed to clear the saved window layout', {error});
	}
}

// Null while the window is fullscreen: where it is then is not where it should go back to.
function readForkWindowRestingBounds(window: BrowserWindow): Bounds | null {
	if (!isAliveWindow(window)) return null;
	if (windowsHtmlFullscreenStates.has(window) || window.isFullScreen()) return null;
	return window.getNormalBounds();
}

// The bounds upstream's HTML fullscreen guard puts a window back to when the fullscreen ends.
// Upstream reads lastGoodWindowBounds, which only ever follows the main window, so a second
// window that played a video fullscreen came back on top of the main window. Each window is
// followed separately here; lastGoodWindowBounds remains the fallback for the main window.
function forkBoundsBeforeHtmlFullscreen(window: BrowserWindow): Bounds {
	return (
		forkWindowRestingBounds.get(window.webContents.id) ??
		(window === mainWindow ? lastGoodWindowBounds : null) ??
		window.getNormalBounds()
	);
}

function trackForkAppWindow(window: BrowserWindow): void {
	const contentsId = window.webContents.id;
	if (!forkWindowStack.includes(window)) forkWindowStack.push(window);
	forkWindowRestingBounds.record(contentsId, window.getNormalBounds());
	const noteRestingBounds = () => {
		forkWindowRestingBounds.noteChange(
			contentsId,
			() => readForkWindowRestingBounds(window),
			FORK_WINDOW_RESTING_BOUNDS_DELAY_MS,
		);
	};
	window.on('move', noteRestingBounds);
	window.on('resize', noteRestingBounds);
	window.on('focus', () => {
		const index = forkWindowStack.indexOf(window);
		if (index !== -1) forkWindowStack.splice(index, 1);
		forkWindowStack.push(window);
		scheduleForkWindowSessionSave();
	});
	window.on('close', holdForkWindowSessionForUpdate);
	window.on('close', (event) => holdCloseForUnsavedEdits(window, event));
	window.on('move', scheduleForkWindowSessionSave);
	window.on('resize', scheduleForkWindowSessionSave);
	window.on('maximize', () => {
		forkWindowMaximized.set(window, true);
		scheduleForkWindowSessionSave();
	});
	window.on('unmaximize', () => {
		if (!window.isMinimized()) forkWindowMaximized.set(window, false);
		scheduleForkWindowSessionSave();
	});
	window.webContents.on('did-start-navigation', (_event, _url, isSameDocument, isMainFrame) => {
		// A fresh document has not told us which account it is on yet, or what tabs it shows.
		if (!isMainFrame || isSameDocument) return;
		forkWindowAccountSync.forget(contentsId);
		forkWindowTabs.forgetDocument(contentsId);
	});
	window.once('closed', () => {
		const index = forkWindowStack.indexOf(window);
		if (index !== -1) forkWindowStack.splice(index, 1);
		forkWindowLoadQueue.settle(contentsId);
		forkNotificationClaims.releaseWindow(contentsId);
		forkWindowAccountSync.releaseWindow(contentsId);
		forkWindowRestingBounds.releaseWindow(contentsId);
		forkWindowTabs.releaseWindow(contentsId);
		scheduleForkWindowSessionSave();
	});
}

// Puts the windows of a restored layout back in the order they were stacked in. Each window is
// shown when its content is ready, which is not the saved order, so this runs after every one.
function applyForkRestoredWindowStack(): void {
	const restored = forkRestoredWindowStack;
	if (restored == null) return;
	if (Date.now() > restored.until) {
		forkRestoredWindowStack = null;
		return;
	}
	for (const window of restored.order) {
		if (isAliveWindow(window) && window.isVisible()) window.moveTop();
	}
	if (isAliveWindow(restored.focused) && restored.focused.isVisible()) restored.focused.focus();
	if (restored.order.every((window) => !isAliveWindow(window) || window.isVisible())) {
		forkRestoredWindowStack = null;
	}
}

// The saved layout comes back once the main window is signed in and on screen. Before that the
// other windows would only show a sign-in page each, or appear while the app is still in the tray.
function restoreForkWindowSessionWhenReady(): void {
	if (!forkWindowSessionRestorePending || !forkMainWindowSignedIn) return;
	if (!isAliveWindow(mainWindow) || !mainWindow.isVisible()) return;
	forkWindowSessionRestorePending = false;
	restoreForkWindowSession();
}

function markAppWindowSignedIn(window: BrowserWindow): void {
	forkWindowLoadQueue.settle(window.webContents.id);
	if (window !== mainWindow || forkMainWindowSignedIn) return;
	forkMainWindowSignedIn = true;
	restoreForkWindowSessionWhenReady();
}

function readForkWindowSession(): Array<ForkWindowSessionEntry> {
	if (shouldIgnoreWindowStateForLaunch(process.argv)) return [];
	if (!getDesktopWindowBehaviorSettings().rememberWindowState) return [];
	try {
		return parseForkWindowSession(fs.readFileSync(forkWindowSessionFilePath(), 'utf8'));
	} catch {
		return [];
	}
}

function restoreForkWindowSession(): void {
	const entries = readForkWindowSession();
	try {
		const plan = planForkWindowRestore(entries);
		if (plan.extraWindows.length === 0) return;
		const workAreas = screen.getAllDisplays().map((display) => display.workArea);
		const created = plan.extraWindows.map((entry, index) =>
			openAppWindow({
				route: entry.route,
				bounds: fitForkWindowBounds(entry.bounds, workAreas),
				isMaximized: entry.isMaximized,
				focus: plan.focused === index,
				tabs: entry.tabs,
			}),
		);
		const windowAt = (position: number | 'main'): BrowserWindow | null =>
			position === 'main' ? mainWindow : created[position];
		const order = plan.stackingOrder.map(windowAt).filter(isAliveWindow);
		forkWindowStack.splice(0, forkWindowStack.length, ...order);
		forkRestoredWindowStack = {
			order,
			focused: windowAt(plan.focused),
			until: Date.now() + FORK_WINDOW_RESTACK_PERIOD_MS,
		};
		logger.info('Restoring the saved window layout', {extraWindows: created.filter(isAliveWindow).length});
	} catch (error) {
		logger.warn('Failed to restore the saved window layout', {error});
	} finally {
		// Nothing is saved before this point, so a launch that never gets as far as restoring the
		// layout (the user is signed out, say) leaves it on disk for the next one.
		forkWindowSessionReady = true;
		// The main window has taken the tabs the layout had for it, which must not come back again.
		if (entries.some((entry) => entry.isMainWindow && entry.tabs !== undefined)) scheduleForkWindowSessionSave();
	}
}

// With upstream's account tabs on ("Multiple accounts") the app has one window, because upstream's
// account views belong to one: nothing offers another, and the saved layout is neither restored nor
// changed. Place tabs ("Desktop tabs") work in every window.
export function offersExtraAppWindows(): boolean {
	return getTabsViewLookup() === null;
}

// Called once createWindow has set up the main window.
function attachForkAppWindows(window: BrowserWindow): void {
	const firstMainWindow = !forkMainWindowAttached;
	forkMainWindowAttached = true;
	registerForkAppWindowIpc();
	trackForkAppWindow(window);
	// Several windows side by side need to be narrower than upstream's minimum allows, so app
	// windows in this fork have none. The app switches to its narrow layout by itself.
	window.setMinimumSize(0, 0);
	// The main window loads outside the queue, so tell the queue it is busy until it has settled.
	const contentsId = window.webContents.id;
	forkWindowLoadQueue.markLoading(contentsId);
	setTimeout(() => forkWindowLoadQueue.settle(contentsId), FORK_WINDOW_LOAD_SETTLE_TIMEOUT_MS).unref?.();
	window.on('show', () => {
		restoreForkWindowSessionWhenReady();
		applyForkRestoredWindowStack();
	});
	if (firstMainWindow && offersExtraAppWindows()) {
		forkWindowSessionRestorePending = true;
		const tabs = readForkWindowSession().find((entry) => entry.isMainWindow)?.tabs;
		if (tabs !== undefined) forkWindowTabs.give(contentsId, tabs);
	}
}

// Opens another app window. Returns null if the route is not one a window may open on, or if
// there are already too many windows.
export function openAppWindow(options: OpenAppWindowOptions = {}): BrowserWindow | null {
	if (!forkMainWindowAttached) {
		logger.warn('Ignoring a request for another app window before the main window exists');
		return null;
	}
	if ([...forkExtraAppWindows].filter(isAliveWindow).length >= FORK_EXTRA_APP_WINDOWS_MAX) {
		logger.warn('Ignoring a request for another app window: the limit is reached');
		return null;
	}
	const route = options.route ?? null;
	const appUrl = route == null ? DESKTOP_APP_LANDING_URL : forkAppWindowUrl(route, DESKTOP_APP_URL);
	if (appUrl == null || !isTrustedOrigin(appUrl)) {
		logger.warn('Ignoring a request for an app window on a route that cannot be opened', {route});
		return null;
	}
	let bounds = options.bounds;
	if (bounds == null) {
		const osFocused = BrowserWindow.getFocusedWindow();
		const reference = osFocused != null && getAppWindows().includes(osFocused) ? osFocused : getMainWindow();
		if (isAliveWindow(reference)) {
			const referenceBounds = reference.getNormalBounds();
			bounds = cascadeForkWindowBounds(referenceBounds, screen.getDisplayMatching(referenceBounds).workArea);
		}
	}
	const isMac = process.platform === 'darwin';
	const allowTransparency = getActiveAllowTransparency();
	const useNativeTitleBar = getActiveUseNativeTitleBar();
	const webPreferences = getSharedWebPreferences(allowTransparency, useNativeTitleBar, true);
	const windowOptions: Electron.BrowserWindowConstructorOptions = {
		width: bounds?.width ?? DEFAULT_WINDOW_WIDTH,
		height: bounds?.height ?? DEFAULT_WINDOW_HEIGHT,
		show: false,
		...getLaunchTitleWindowOptions(),
		backgroundColor: getWindowBackgroundColor(allowTransparency),
		transparent: allowTransparency,
		...getWindowShadowOptions(allowTransparency),
		...getTitleBarWindowOptions(useNativeTitleBar),
		...(isMac ? {trafficLightPosition: CUSTOM_TITLEBAR_TRAFFIC_LIGHT_POSITION} : {}),
		acceptFirstMouse: isMac,
		webPreferences: {
			...webPreferences,
			additionalArguments: [...(webPreferences.additionalArguments ?? []), FORK_EXTRA_APP_WINDOW_ARG],
		},
	};
	if (process.platform === 'linux') {
		const iconPath = getLinuxWindowIconPath();
		if (iconPath) {
			windowOptions.icon = iconPath;
		}
	}
	if (bounds != null) {
		windowOptions.x = bounds.x;
		windowOptions.y = bounds.y;
	} else {
		windowOptions.center = true;
	}
	const window = new BrowserWindow(windowOptions);
	const contents = window.webContents;
	const contentsId = contents.id;
	forkExtraAppWindows.add(window);
	if (route != null) forkWindowRoutes.set(window, route);
	forkWindowMaximized.set(window, options.isMaximized === true);
	if (options.tabs !== undefined) forkWindowTabs.give(contentsId, options.tabs);
	trackForkAppWindow(window);
	installHtmlFullscreenChromeGuard(window);
	forwardMaximizeChanges(window);
	window.setMenuBarVisibility(false);

	let pendingMaximize = options.isMaximized === true;
	const revealGate = new MainWindowRevealGate({
		onReveal: () => {
			if (!isAliveWindow(window) || window.isVisible()) return;
			if (pendingMaximize) {
				pendingMaximize = false;
				window.maximize();
			}
			if (options.focus === false) {
				window.showInactive();
			} else {
				window.show();
			}
			applyForkRestoredWindowStack();
		},
	});
	const onFirstContentPainted = (event: Electron.IpcMainEvent): void => {
		if (window.isDestroyed() || event.sender !== contents) return;
		if (event.senderFrame == null || event.senderFrame.parent != null) return;
		revealGate.markContentPainted();
	};
	ipcMain.on(DESKTOP_FIRST_CONTENT_PAINTED_CHANNEL, onFirstContentPainted);
	window.once('ready-to-show', () => revealGate.markReadyToShow());
	let settleTimer: NodeJS.Timeout | null = null;
	window.once('closed', () => {
		ipcMain.removeListener(DESKTOP_FIRST_CONTENT_PAINTED_CHANNEL, onFirstContentPainted);
		revealGate.dispose();
		if (settleTimer) clearTimeout(settleTimer);
		forkExtraAppWindows.delete(window);
	});

	let lastRendererGoneAt = 0;
	contents.on('render-process-gone', (_event, details) => {
		logger.error('Render process gone in an extra app window', {url: contents.getURL(), details});
		if (isQuitting || details.reason === 'clean-exit' || !isAliveWindow(window)) return;
		const now = Date.now();
		const repeated = now - lastRendererGoneAt < RENDERER_GONE_REPEAT_WINDOW_MS;
		lastRendererGoneAt = now;
		if (repeated) {
			window.destroy();
			return;
		}
		contents.reloadIgnoringCache();
	});
	attachAppContentsHandlers(contents);

	const appLoadRetry = createAppLoadRetry({
		webContents: contents,
		appUrl,
		logger,
		isTrustedUrl: isTrustedOrigin,
		onCommitted: () => undefined,
		onRepeatedFailure: (failure) => {
			logger.warn('An extra app window keeps failing to load', {...failure});
		},
	});
	forkWindowLoadQueue.enqueue(contentsId, () => {
		if (!isAliveWindow(window)) {
			forkWindowLoadQueue.settle(contentsId);
			return;
		}
		revealGate.start();
		appLoadRetry.start();
		settleTimer = setTimeout(() => forkWindowLoadQueue.settle(contentsId), FORK_WINDOW_LOAD_SETTLE_TIMEOUT_MS);
	});
	scheduleForkWindowSessionSave();
	return window;
}

// Opens a window next to the given one showing the same route (File > New window).
export function openAppWindowLike(reference: BrowserWindow | null): BrowserWindow | null {
	const source = reference != null && getAppWindows().includes(reference) ? reference : getMainWindow();
	if (!isAliveWindow(source)) return openAppWindow();
	const route = forkWindowRoutes.get(source) ?? forkAppWindowRouteFromUrl(source.webContents.getURL(), DESKTOP_APP_URL);
	return openAppWindow({route});
}

// Upstream's account engine serves one renderer, the main window's (AccountEngineIpc.ts connects only
// getMainWindow(), which falls back to the front extra window once the main one is closed), so index.ts
// tells an extra window the engine is not there: it keeps a gateway session of its own, as it did
// before the engine.
export function isForkExtraAppWindowContents(contents: Electron.WebContents): boolean {
	const window = appWindowForContents(contents);
	return window != null && forkExtraAppWindows.has(window);
}

// Called for every last-route report. Extra windows keep their own route for the saved layout;
// only the main window's goes on to upstream's last-route file, which is what this returns.
export function recordAppWindowRoute(sender: Electron.WebContents, routePath: unknown): boolean {
	const window = appWindowForContents(sender);
	if (window == null) return true;
	// A window reports its route once it is signed in and showing the app, so it is done loading.
	markAppWindowSignedIn(window);
	if (isForkAppWindowRoute(routePath)) {
		forkWindowRoutes.set(window, routePath);
		scheduleForkWindowSessionSave();
	}
	return window === mainWindow;
}

function reloadStaleAppWindows(contentsIds: ReadonlyArray<number>): void {
	for (const window of getAppWindows()) {
		const contents = window.webContents;
		const contentsId = contents.id;
		if (!contentsIds.includes(contentsId)) continue;
		logger.info('Reloading an app window after the signed-in account changed in another window');
		// If it is the window loading right now, it must not wait for itself.
		forkWindowLoadQueue.settle(contentsId);
		forkWindowLoadQueue.enqueue(contentsId, () => {
			if (!isAliveWindow(window)) {
				forkWindowLoadQueue.settle(contentsId);
				return;
			}
			contents.reload();
			setTimeout(() => forkWindowLoadQueue.settle(contentsId), FORK_WINDOW_LOAD_SETTLE_TIMEOUT_MS).unref?.();
		});
	}
}

function registerForkAppWindowIpc(): void {
	if (forkWindowIpcRegistered) return;
	forkWindowIpcRegistered = true;
	ipcMain.on(FORK_UNSAVED_EDITS_CHANNELS.report, (event, unsaved: unknown) => {
		if (appWindowForIpcSender(event) != null) forkUnsavedEditsReported(event.sender, unsaved === true);
	});
	ipcMain.on(FORK_UNSAVED_EDITS_CHANNELS.shown, (event, questionId: unknown) => {
		if (appWindowForIpcSender(event) != null) forkUnsavedEditsQuestionShown(event.sender, questionId);
	});
	ipcMain.on(FORK_UNSAVED_EDITS_CHANNELS.answer, (event, questionId: unknown, discard: unknown) => {
		if (appWindowForIpcSender(event) != null) forkUnsavedEditsAnswered(event.sender, questionId, discard === true);
	});
	ipcMain.handle(FORK_APP_WINDOW_CHANNELS.open, (event, route: unknown): boolean => {
		if (appWindowForIpcSender(event) == null) return false;
		if (route != null && typeof route !== 'string') return false;
		return openAppWindow({route: route ?? null}) != null;
	});
	// A window asks before it notifies or plays a sound for something every window hears about.
	ipcMain.handle(FORK_APP_WINDOW_CHANNELS.claimNotification, (event, key: unknown, channelId: unknown): boolean => {
		// Anything that is not one of our windows keeps upstream's behaviour and announces.
		if (appWindowForIpcSender(event) == null || typeof key !== 'string' || key.length === 0) return true;
		const osFocused = BrowserWindow.getFocusedWindow();
		return forkNotificationClaims.claim({
			windowId: event.sender.id,
			key,
			channelId: typeof channelId === 'string' ? channelId : null,
			focusedWindowId: osFocused != null && getAppWindows().includes(osFocused) ? osFocused.webContents.id : null,
		});
	});
	ipcMain.on(FORK_APP_WINDOW_CHANNELS.viewedChannel, (event, channelId: unknown) => {
		if (appWindowForIpcSender(event) == null) return;
		forkNotificationClaims.setViewedChannel(event.sender.id, typeof channelId === 'string' ? channelId : null);
	});
	ipcMain.on(FORK_APP_WINDOW_CHANNELS.account, (event, accountKey: unknown) => {
		const window = appWindowForIpcSender(event);
		if (window == null) return;
		const settled = typeof accountKey === 'string' && accountKey.length > 0 ? accountKey : null;
		if (settled != null) markAppWindowSignedIn(window);
		reloadStaleAppWindows(forkWindowAccountSync.report(event.sender.id, settled));
	});
	ipcMain.handle(FORK_APP_WINDOW_CHANNELS.startTabs, (event): ForkWindowTabSet | null => {
		const window = appWindowForIpcSender(event);
		return window == null ? null : forkWindowTabs.start(event.sender.id, forkExtraAppWindows.has(window));
	});
	ipcMain.on(FORK_APP_WINDOW_CHANNELS.reportTabs, (event, count: unknown, tabs: unknown) => {
		const window = appWindowForIpcSender(event);
		if (window == null) return;
		const isExtraWindow = forkExtraAppWindows.has(window);
		forkWindowTabs.report(event.sender.id, isExtraWindow, count, tabs);
		if (isExtraWindow) scheduleForkWindowSessionSave();
	});
	ipcMain.handle(FORK_APP_WINDOW_CHANNELS.moveTabs, (event, request: unknown): ForkTabMoveOutcome => {
		const source = appWindowForIpcSender(event);
		return source == null ? 'refused' : moveForkWindowTabs(source, request);
	});
}

// Where the pointer let go of a tab, or null where nobody can tell: a Wayland compositor gives an app
// neither the pointer's place on the screen nor its windows' places.
function forkTabDropPoint(byPointer: boolean): Electron.Point | null {
	return byPointer && !isWaylandSession() ? screen.getCursorScreenPoint() : null;
}

function forkTabDropWindow(source: BrowserWindow, pointer: Electron.Point): BrowserWindow | null {
	const frontToBack = forkWindowStack
		.filter((window) => isAliveWindow(window) && window.isVisible() && !window.isMinimized())
		.reverse()
		.map((window) => ({window, bounds: window.getBounds()}));
	const target = forkTabDropTarget(frontToBack, pointer);
	return target !== source && target !== null && forkWindowTabs.countOf(target.webContents.id) > 0 ? target : null;
}

// A tab dragged off its strip, or "Move to new window" in its menu. The window the tab came from
// removes it only when told that another one has it, so nothing here can lose a tab.
function moveForkWindowTabs(source: BrowserWindow, request: unknown): ForkTabMoveOutcome {
	const move = readForkTabMove(request);
	if (move === null || !offersExtraAppWindows()) return 'refused';
	const pointer = forkTabDropPoint(move.byPointer);
	const target = pointer === null ? null : forkTabDropWindow(source, pointer);
	if (target !== null) {
		if (!forkWindowTabs.hasRoomFor(target.webContents.id, move.tabs.count)) return 'cap_reached';
		target.webContents.send(FORK_APP_WINDOW_CHANNELS.receiveTabs, move.tabs);
		target.focus();
		return 'other_window';
	}
	// It would only trade the window for another with the same tabs.
	if (move.isWholeWindow) return 'refused';
	const opened = openAppWindow({
		route: move.route,
		tabs: move.tabs,
		bounds:
			pointer === null
				? undefined
				: tornForkWindowBounds(source.getNormalBounds(), pointer, screen.getDisplayNearestPoint(pointer).workArea),
	});
	return opened === null ? 'refused' : 'new_window';
}

// Upstream sends a message about its tabs to the main window only.
export function sendToForkExtraAppWindows(channel: string, ...args: Array<unknown>): void {
	for (const window of forkExtraAppWindows) {
		if (isAliveWindow(window)) window.webContents.send(channel, ...args);
	}
}

export function applyForkExtraWindowTitlebarScale(contents: Electron.WebContents, scale: number): void {
	const window = appWindowForContents(contents);
	if (window != null && forkExtraAppWindows.has(window)) applyTitlebarScale(window, scale);
}

export function noteForkExtraWindowTabClosable(contents: Electron.WebContents, closable: boolean): void {
	if (isForkExtraAppWindowContents(contents)) forkWindowTabs.noteTabClosable(contents.id, closable);
}

// Cmd+W in an extra window: closes the tab in front, or the window when that is its last tab. A
// pinned tab next to others stays, and so does the window. False for any other window, which is
// upstream's to handle.
export function closeTabInForkExtraWindow(window: BrowserWindow | null): boolean {
	if (window === null || !forkExtraAppWindows.has(window) || !isAliveWindow(window)) return false;
	const contentsId = window.webContents.id;
	if (forkWindowTabs.isTabClosable(contentsId)) {
		window.webContents.send(DESKTOP_TABS_CHANNELS.notice, DesktopTabsNotice.CLOSE_TAB);
	} else if (forkWindowTabs.countOf(contentsId) <= 1) {
		closeWindowFromUser(window);
	}
	return true;
}

// "Close window" means the window in front. False when that is not an extra window.
export function closeFocusedForkExtraWindow(): boolean {
	const focused = BrowserWindow.getFocusedWindow();
	if (focused === null || !forkExtraAppWindows.has(focused)) return false;
	closeWindowFromUser(focused);
	return true;
}
