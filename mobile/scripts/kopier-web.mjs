// Bygger appens www/ af editoren i ../web og appens egne filer i www-app/.
// Køres af "npm run web" (og "npm run sync"). www/ er ikke i git.
//
//  - ../web kopieres (uden PHP: appen har ingen server).
//  - www-app/* lægges i www/app/, og Capacitor-bibliotekerne fra
//    node_modules i www/app/vendor/.
//  - index.html får appens scripts sat ind: Capacitor + config-app.js
//    efter config.js, fil-app.js efter fil.js og app-native.js til sidst.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rod = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rod, '..', 'web');
const www = join(rod, 'www');

rmSync(www, { recursive: true, force: true });
cpSync(web, www, { recursive: true, filter: (src) => !src.endsWith('.php') });
mkdirSync(join(www, 'app', 'vendor'), { recursive: true });
for (const f of readdirSync(join(rod, 'www-app'))) {
    cpSync(join(rod, 'www-app', f), join(www, 'app', f));
}

// Filnavn i www/app/vendor/ -> kilde(r) i node_modules (lagt efter hinanden).
const vendor = {
    'capacitor.js': ['@capacitor/core/dist/capacitor.js'],
    'app.js': ['@capacitor/app/dist/plugin.js'],
    'share.js': ['@capacitor/share/dist/plugin.js'],
    'file-picker.js': ['@capawesome/capacitor-file-picker/dist/plugin.js'],
    // Filesystem bruger hjælpebiblioteket synapse via den globale variabel
    // "synapse", men synapse.js lægger sig i "outsystemsSynapse".
    'filesystem.js': [
        '@capacitor/synapse/dist/synapse.js',
        { code: 'var synapse = window.outsystemsSynapse;' },
        '@capacitor/filesystem/dist/plugin.js',
    ],
};
for (const [target, sources] of Object.entries(vendor)) {
    const parts = sources.map((s) => (typeof s === 'string' ? readFileSync(join(rod, 'node_modules', s), 'utf8') : s.code));
    writeFileSync(join(www, 'app', 'vendor', target), parts.join('\n;\n'));
}

// Scripts ind i index.html. Stopper med en fejl, hvis et ankerpunkt mangler.
const tag = (src) => `<script src="${src}"></script>`;
let html = readFileSync(join(www, 'index.html'), 'utf8');
function after(pattern, insert) {
    const m = html.match(pattern);
    if (!m) {
        console.error(`kopier-web: fandt ikke ${pattern} i index.html`);
        process.exit(1);
    }
    html = html.replace(m[0], m[0] + '\n' + insert);
}
after(/<script src="config\.js[^"]*"><\/script>/, [
    ...Object.keys(vendor).map((f) => tag(`app/vendor/${f}`)),
    tag('app/config-app.js'),
].join('\n'));
after(/<script src="fil\.js[^"]*"><\/script>/, tag('app/fil-app.js'));
after(/<script src="app\.js[^"]*"><\/script>/, tag('app/app-native.js'));
writeFileSync(join(www, 'index.html'), html);

console.log('kopier-web: www/ er bygget af ../web og www-app/');
