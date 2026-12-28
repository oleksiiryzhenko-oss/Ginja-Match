import appConfig from '../../app.json';

// Change only if the main screen has another name in Stack.Navigator.
export const APP_RETURN_SCREEN = 'Home';

export function isAppReturnUrl(url) {
	if (typeof url !== 'string' || /[\r\n]/.test(url)) return false;
	const configured = appConfig.expo?.scheme;
	const schemes = Array.isArray(configured) ? configured : [configured];
	const match = /^([a-z][a-z0-9+.-]*):\/\/return\/?(?:[?#][^\r\n]*)?$/i.exec(url);
	return Boolean(match && schemes.some(
		(scheme) => typeof scheme === 'string' && scheme.toLowerCase() === match[1].toLowerCase(),
	));
}
