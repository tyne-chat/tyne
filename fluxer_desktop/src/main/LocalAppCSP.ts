// SPDX-License-Identifier: AGPL-3.0-or-later

const DESKTOP_CEILING_CONNECT_SOURCES: ReadonlyArray<string> = Object.freeze(['https:', 'wss:', 'blob:', 'data:']);
const DESKTOP_CEILING_IMAGE_SOURCES: ReadonlyArray<string> = Object.freeze(['https:', 'blob:', 'data:']);
const DESKTOP_CEILING_MEDIA_SOURCES: ReadonlyArray<string> = Object.freeze(['https:', 'blob:', 'data:']);

const FRAME_SOURCES: ReadonlyArray<string> = Object.freeze([
	'https://www.youtube-nocookie.com/embed/',
	'https://www.youtube.com/embed/',
	'https://www.youtube.com/s/player/',
]);

const IMAGE_SOURCES: ReadonlyArray<string> = Object.freeze([
	'https://*.fluxer.app',
	'https://i.ytimg.com',
	'https://*.youtube.com',
	'https://*.fluxer.media',
	'https://fluxer.media',
]);

const MEDIA_SOURCES: ReadonlyArray<string> = Object.freeze([
	'https://*.fluxer.app',
	'https://*.youtube.com',
	'https://*.fluxer.media',
	'https://fluxer.media',
]);

const SCRIPT_SOURCES: ReadonlyArray<string> = Object.freeze(['https://*.fluxer.app']);

const STYLE_SOURCES: ReadonlyArray<string> = Object.freeze([
	'https://*.fluxer.app',
	'https://*.fluxer.com',
	'https://fluxer.com',
	'https://fonts.googleapis.com',
	'https://api.fonts.coollabs.io',
]);

const FONT_SOURCES: ReadonlyArray<string> = Object.freeze([
	'https://*.fluxer.app',
	'https://*.fluxer.com',
	'https://fluxer.com',
	'https://fonts.gstatic.com',
	'https://cdn.fonts.coollabs.io',
]);

const CONNECT_SOURCES: ReadonlyArray<string> = Object.freeze([
	'https://*.fluxer.app',
	'wss://*.fluxer.app',
	'https://*.fluxer.media',
	'wss://*.fluxer.media',
	'https://fluxerstatus.com',
	'https://fluxer.media',
]);

const LOOPBACK_HTTP_SOURCES: ReadonlyArray<string> = Object.freeze([
	'http://localhost:*',
	'http://*.localhost:*',
	'http://127.0.0.1:*',
]);

const WORKER_SOURCES: ReadonlyArray<string> = Object.freeze(['https://*.fluxer.app', 'blob:']);

const MANIFEST_SOURCES: ReadonlyArray<string> = Object.freeze(['https://*.fluxer.app']);

const SELF_SOURCE = "'self'";
const NONE_SOURCE = "'none'";
const DIRECTIVE_SEPARATOR = '; ';

interface LocalAppCSPRequest {
	readonly nonce: string;
	readonly instanceOrigins?: ReadonlyArray<string>;
}

export function buildLocalAppCSP({nonce, instanceOrigins = []}: LocalAppCSPRequest): string {
	const cleartextSources = [...LOOPBACK_HTTP_SOURCES];
	extendFrom(cleartextSources, instanceOrigins.filter(isCleartextOriginSource));
	const instanceSources = instanceOrigins.filter(
		(origin) => isCleartextOriginSource(origin) || isSecureOriginSource(origin),
	);

	const directives: Array<string> = [];

	directives.push(`default-src ${SELF_SOURCE}`);

	const script = [SELF_SOURCE, `'nonce-${nonce}'`, "'wasm-unsafe-eval'", 'blob:'];
	extendFrom(script, SCRIPT_SOURCES);
	directives.push(`script-src ${script.join(' ')}`);

	const style = [SELF_SOURCE, "'unsafe-inline'"];
	extendFrom(style, STYLE_SOURCES);
	extendFrom(style, instanceSources);
	directives.push(`style-src ${style.join(' ')}`);

	const image = [SELF_SOURCE, 'blob:', 'data:'];
	extendFrom(image, IMAGE_SOURCES);
	extendFrom(image, DESKTOP_CEILING_IMAGE_SOURCES);
	extendFrom(image, cleartextSources);
	directives.push(`img-src ${image.join(' ')}`);

	const media = [SELF_SOURCE, 'blob:'];
	extendFrom(media, MEDIA_SOURCES);
	extendFrom(media, DESKTOP_CEILING_MEDIA_SOURCES);
	extendFrom(media, cleartextSources);
	directives.push(`media-src ${media.join(' ')}`);

	const font = [SELF_SOURCE, 'blob:', 'data:'];
	extendFrom(font, FONT_SOURCES);
	extendFrom(font, instanceSources);
	directives.push(`font-src ${font.join(' ')}`);

	const connect = [SELF_SOURCE, 'blob:', 'data:'];
	extendFrom(connect, CONNECT_SOURCES);
	extendFrom(connect, DESKTOP_CEILING_CONNECT_SOURCES);
	extendFrom(connect, cleartextSources);
	extendFrom(
		connect,
		cleartextSources.map((source) => `ws:${source.slice('http:'.length)}`),
	);
	directives.push(`connect-src ${connect.join(' ')}`);

	const frame = [SELF_SOURCE];
	extendFrom(frame, FRAME_SOURCES);
	directives.push(`frame-src ${frame.join(' ')}`);

	const worker = [SELF_SOURCE, 'blob:'];
	extendFrom(worker, WORKER_SOURCES);
	directives.push(`worker-src ${worker.join(' ')}`);

	const manifest = [SELF_SOURCE];
	extendFrom(manifest, MANIFEST_SOURCES);
	directives.push(`manifest-src ${manifest.join(' ')}`);

	directives.push(`object-src ${NONE_SOURCE}`);
	directives.push(`base-uri ${SELF_SOURCE}`);
	directives.push(`frame-ancestors ${NONE_SOURCE}`);
	forkDropFluxerHostSources(directives, instanceSources);

	return directives.join(DIRECTIVE_SEPARATOR);
}

function isCleartextOriginSource(origin: string): boolean {
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	return url.protocol === 'http:' && url.origin === origin && !url.hostname.startsWith('[');
}

function isSecureOriginSource(origin: string): boolean {
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	return url.protocol === 'https:' && url.origin === origin && !url.hostname.startsWith('[');
}

function extendFrom(target: Array<string>, defaults: ReadonlyArray<string>): void {
	for (const source of defaults) {
		if (!target.includes(source)) {
			target.push(source);
		}
	}
}

// Fork: Tyne's builds name no Fluxer host in the bundled app's CSP (tyne-chat/tyne#1035). Upstream
// allows Fluxer's web, media, status and marketing hosts for scripts, workers, the manifest, styles
// and fonts, which widens what an injected script or a custom CSS could load, and for images, media
// and connections, which the https: and wss: ceilings already allow. The origins of the instances
// the app is set up for (instanceOrigins) stay, even on a Fluxer host. Builds with upstream's
// identity (FLUXER_FORK_IDENTITY=0) keep upstream's list.
const FORK_FLUXER_HOST_SOURCE = /^(?:https|wss):\/\/(?:\*\.)?(?:[a-z0-9-]+\.)*fluxer[a-z0-9-]*\.[a-z]+$/u;

function forkDropFluxerHostSources(directives: Array<string>, instanceSources: ReadonlyArray<string>): void {
	if (process.env.FLUXER_FORK_IDENTITY !== '1') {
		return;
	}
	for (const [index, directive] of directives.entries()) {
		const [name, ...sources] = directive.split(' ');
		const kept = sources.filter((source) => !FORK_FLUXER_HOST_SOURCE.test(source) || instanceSources.includes(source));
		directives[index] = [name, ...kept].join(' ');
	}
}
