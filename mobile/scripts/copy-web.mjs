// Builds the app's www/ from the editor in ../web and the app's own files in www-app/.
// Run by "npm run web" (and "npm run sync"). www/ is not in git.
//
//  - ../web is copied (without PHP: the app has no server).
//  - www-app/* goes into www/app/, and the Capacitor libraries from
//    node_modules into www/app/vendor/.
//  - index.html gets the app's scripts inserted: Capacitor + config-app.js
//    after config.js, file-app.js after file.js and app-native.js last.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, '..', 'web');
const www = join(root, 'www');

rmSync(www, { recursive: true, force: true });
cpSync(web, www, { recursive: true, filter: (src) => !src.endsWith('.php') });
mkdirSync(join(www, 'app', 'vendor'), { recursive: true });
for (const f of readdirSync(join(root, 'www-app'))) {
    cpSync(join(root, 'www-app', f), join(www, 'app', f));
}

// File name in www/app/vendor/ -> source(s) in node_modules (concatenated).
const vendor = {
    'capacitor.js': ['@capacitor/core/dist/capacitor.js'],
    'app.js': ['@capacitor/app/dist/plugin.js'],
    'share.js': ['@capacitor/share/dist/plugin.js'],
    'file-picker.js': ['@capawesome/capacitor-file-picker/dist/plugin.js'],
    // Filesystem uses the helper library synapse through the global variable
    // "synapse", but synapse.js registers itself as "outsystemsSynapse".
    'filesystem.js': [
        '@capacitor/synapse/dist/synapse.js',
        { code: 'var synapse = window.outsystemsSynapse;' },
        '@capacitor/filesystem/dist/plugin.js',
    ],
};
for (const [target, sources] of Object.entries(vendor)) {
    const parts = sources.map((s) => (typeof s === 'string' ? readFileSync(join(root, 'node_modules', s), 'utf8') : s.code));
    writeFileSync(join(www, 'app', 'vendor', target), parts.join('\n;\n'));
}

// Scripts into index.html. Stops with an error if an anchor is missing.
const tag = (src) => `<script src="${src}"></script>`;
let html = readFileSync(join(www, 'index.html'), 'utf8');
function after(pattern, insert) {
    const m = html.match(pattern);
    if (!m) {
        console.error(`copy-web: did not find ${pattern} in index.html`);
        process.exit(1);
    }
    html = html.replace(m[0], m[0] + '\n' + insert);
}
after(/<script src="config\.js[^"]*"><\/script>/, [
    ...Object.keys(vendor).map((f) => tag(`app/vendor/${f}`)),
    tag('app/config-app.js'),
].join('\n'));
after(/<script src="file\.js[^"]*"><\/script>/, tag('app/file-app.js'));
after(/<script src="app\.js[^"]*"><\/script>/, tag('app/app-native.js'));
writeFileSync(join(www, 'index.html'), html);

console.log('copy-web: www/ is built from ../web and www-app/');
