import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { fileURLToPath } from 'url';
import Store from 'electron-store';
import path from 'path';
import os from 'os';

import { killAllEngines, clearCache, addEngine, getSavedEngines, renderEngineGrid,
	removeEngine, sendManualUciToEngine } from './engine.js';
import { startLocalWSS, stopLocalWSS, sendEnginesList } from './server.js';

export let mainWindow = null;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const store = new Store();

const appPagePath = path.join(__dirname, '..', 'ui', 'index.html');

function isAppPage(url) {
	try {
		return path.resolve(fileURLToPath(url)) === path.resolve(appPagePath);
	} catch {
		return false;
	}
}

// IPC can add and launch executables, so only the app's own page may call it
function handleTrustedIpc(channel, handler) {
	ipcMain.handle(channel, (event, ...args) => {
		if(!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
			|| !event.senderFrame || event.senderFrame !== event.sender.mainFrame
			|| !isAppPage(event.senderFrame.url)) {
			throw new Error(`Rejected IPC request from an untrusted sender: ${channel}`);
		}

		return handler(event, ...args);
	});
}

app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-raf-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

function getExecutableExtensions() {
    const platform = os.platform();

    if(platform === 'win32') return ['exe', 'bat', 'cmd'];
    if(platform === 'darwin') return ['app', 'command'];
    if(platform === 'linux') return ['sh', 'bin', 'run'];

    return [];
}

function createWindow() {
	const win = new BrowserWindow({
		title: 'Advanced Chess Assistance Server (Beta)',
		width: 735,
		height: 800,
		icon: path.join(__dirname, '..', 'ui', 'favicon.ico'),
		webPreferences: {
			preload: path.join(__dirname, 'preload.js'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false
		}
	});

	win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	win.webContents.on('will-navigate', (event, targetUrl) => {
		if(!isAppPage(targetUrl)) event.preventDefault();
	});

	win.loadFile(appPagePath);

	return win;
}

function createAndTrackWindow({ startServer = false } = {}) {
	mainWindow = createWindow();
	mainWindow.setMenu(null);

	mainWindow.webContents.once('did-finish-load', () => {
		if(startServer) startLocalWSS();

		renderEngineGrid();
	});

	return mainWindow;
}

// Two copies fighting over port 2800 just means the second one has no working server
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if(!hasSingleInstanceLock) app.quit();

app.on('second-instance', () => {
	if(!mainWindow || mainWindow.isDestroyed()) return;

	if(mainWindow.isMinimized()) mainWindow.restore();

	mainWindow.focus();
});

app.whenReady().then(() => {
	if(!hasSingleInstanceLock) return;

	createAndTrackWindow({ 'startServer': true });

	handleTrustedIpc('killAllEngines',
		async (event) => killAllEngines());

	handleTrustedIpc('clearCache',
		async (event) => clearCache());

	handleTrustedIpc('getSavedEngines',
		async (event) => getSavedEngines());

	handleTrustedIpc('sendEnginesList',
		async (event) => sendEnginesList());

	handleTrustedIpc('sendManualUciToEngine',
		async (event, cmd, identifierObj) => sendManualUciToEngine(cmd, identifierObj));

	handleTrustedIpc('addEngine',
		async (event, fileInfo, title) => addEngine(fileInfo, title));

	handleTrustedIpc('removeEngine',
		async (event, enginePath) => removeEngine(enginePath));
	
	handleTrustedIpc('openExternal', async (event, rawUrl) => {
		const url = typeof rawUrl === 'string' && URL.canParse(rawUrl) ? new URL(rawUrl) : null;

		if(url?.protocol !== 'https:' || url.username || url.password)
			throw new Error('Only HTTPS external links are allowed.');

		await shell.openExternal(url.href);
	});

	handleTrustedIpc('pickFile', async () => {
		const result = await dialog.showOpenDialog(mainWindow, {
			properties: ['openFile'],
			filters: [{
				name: 'Executables',
				extensions: getExecutableExtensions()
			}]
		});

		if(!result.canceled) return result.filePaths[0];

		return null;
	});

    console.log('Ready!');
});

app.on('before-quit', () => {
	killAllEngines();
	stopLocalWSS();
});

app.on('window-all-closed', () => {
	if(process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
	if(BrowserWindow.getAllWindows().length === 0) createAndTrackWindow();
});