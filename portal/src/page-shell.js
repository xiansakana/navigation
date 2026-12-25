const pageAsset = '/portal-page.js?v=3';
const paletteAsset = '/command-palette.js?v=3';
const scopeAsset = '/data-scope.js?v=2';
const navbarAsset = '/navbar-dropdown.js?v=13';
const userMenuAsset = '/portal-user-menu.js?v=user-menu-20261224';
const designAsset = '/design.css?v=design-8';
const styleAssets = ['/styles/tokens.css?v=1', '/styles/primitives.css?v=3'];

// Runtime UI layer: dialog owns confirm/alert/prompt, toast owns transient
// notices, portal-ui is the facade every module should call. Injecting all
// three everywhere removes the "which page has which helper" trap that used
// to force modules onto native window.confirm.
const bootAssets = ['/ui/icons.js?v=1', '/ui/input-guard.js?v=20261011-2'];
const uiRuntimeAssets = ['/dialog.js?v=3', '/toast.js?v=3', '/portal-ui.js?v=2'];
const sharedAssets = ['/ui/back-to-top.js?v=3'];
const pageAssets = [pageAsset, paletteAsset, scopeAsset, navbarAsset, userMenuAsset];

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasScript(html, src) {
    const path = src.split('?')[0];
    const pattern = new RegExp(
        `<script\\b[^>]*?\\ssrc\\s*=\\s*["']${escapeRegExp(path)}(?:\\?[^"']*)?["']`,
        'i'
    );
    return pattern.test(html);
}

function hasStyle(html, href) {
    const path = href.split('?')[0];
    const pattern = new RegExp(
        `<link\\b[^>]*?\\shref\\s*=\\s*["']${escapeRegExp(path)}(?:\\?[^"']*)?["']`,
        'i'
    );
    return pattern.test(html);
}

export function injectPageScripts(html) {
    const scripts = [...bootAssets, ...uiRuntimeAssets, ...sharedAssets, ...pageAssets]
        .filter(src => !hasScript(html, src))
        .map((src) => `<script defer src="${src}"></script>`).join('');
    const links = [...styleAssets, designAsset]
        .filter(href => !hasStyle(html, href))
        .map((href) => `<link rel="stylesheet" href="${href}">`).join('');
    const injected = links + scripts;
    return injected ? html.replace(/<\/head>/i, () => injected + '</head>') : html;
}
