import { createNavigationContainerRef } from '@react-navigation/native';
import { APP_RETURN_SCREEN, isAppReturnUrl } from './appReturn';

export const navigationRef = createNavigationContainerRef();

const pendingActions = [];
let appDataReady = false;
let pendingReturn = false;
let returnReceived = false;
let lastReturnAt = -Infinity;

function flushReturn() {
	if (!pendingReturn || !appDataReady || !navigationRef.isReady()) return;
	pendingReturn = false;
	const now = Date.now();
	if (now - lastReturnAt < 1500) return;
	lastReturnAt = now;
	const state = navigationRef.getRootState();
	if (state?.routes?.length === 1 && navigationRef.getCurrentRoute()?.name === 'Today') return;
	navigationRef.resetRoot({
		index: 0,
		routes: [{ name: APP_RETURN_SCREEN, params: { screen: 'Today' } }],
	});
}

export function handleAppLink(url) {
	if (!isAppReturnUrl(url)) return false;
	returnReceived = true;
	pendingReturn = true;
	flushReturn();
	return true;
}

export function setAppDataReady(ready) {
	appDataReady = ready;
	flushReturn();
}

// Prevent unfinished startup work from overriding a return received in this session.
export function hasAppReturn() {
	return returnReceived;
}

function runOrQueue(action) {
	if (navigationRef.isReady()) {
		action();
		return;
	}

	pendingActions.push(action);
}

export function onNavigationReady() {
	while (pendingActions.length > 0) {
		const action = pendingActions.shift();
		action?.();
	}
	flushReturn();
}

export function navigate(name, params) {
	runOrQueue(() => {
		navigationRef.navigate(name, params);
	});
}

export function replace(name, params) {
	runOrQueue(() => {
		navigationRef.resetRoot({
			index: 0,
			routes: [{ name, params }],
		});
	});
}
