// The buttons in the WebView's alert/confirm/prompt dialogs in the phone's language.
// Capacitor hard-codes "Cancel" and "OK"/"Ok" on both Android and iOS.
// Runs automatically after npm install/npm ci (postinstall).
//
//  - Android: the system's own translated strings (android.R.string.cancel/ok).
//  - iOS: UIKit has no public translated "Cancel", so the text is chosen from
//    the phone's preferred language (Danish, English, German, French, Spanish).
//
// Based on the MitSpor app's patch script (which hard-codes Danish).
// Stops with an error if the files do not look as expected (e.g. after a
// Capacitor upgrade), so the fix does not silently disappear.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID = 'node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/BridgeWebChromeClient.java';
const IOS = 'node_modules/@capacitor/ios/Capacitor/Capacitor/WebViewDelegationHandler.swift';

// Swift expression that gives "Cancel"/"OK" in the phone's language.
const iosCancel = '(["da": "Annuller", "de": "Abbrechen", "fr": "Annuler", "es": "Cancelar"][String((Locale.preferredLanguages.first ?? "en").prefix(2))] ?? "Cancel")';

const patches = [
    { file: ANDROID, original: '.setNegativeButton("Cancel",', patched: '.setNegativeButton(android.R.string.cancel,', count: 2 },
    { file: ANDROID, original: '.setPositiveButton("OK",', patched: '.setPositiveButton(android.R.string.ok,', count: 3 },
    { file: IOS, original: 'UIAlertAction(title: "Cancel",', patched: `UIAlertAction(title: ${iosCancel},`, count: 2 },
    { file: IOS, original: 'UIAlertAction(title: "Ok",', patched: 'UIAlertAction(title: "OK",', count: 3 },
];

for (const { file, original, patched, count } of patches) {
    const path = join(root, file);
    const content = readFileSync(path, 'utf8');
    const found = content.split(original).length - 1;
    const already = content.split(patched).length - 1;
    if (found === count) {
        writeFileSync(path, content.split(original).join(patched));
        console.log(`patch-dialogs: ${original} -> language-dependent in ${file}`);
    } else if (found === 0 && already >= count) {
        console.log(`patch-dialogs: already patched in ${file}`);
    } else {
        console.error(`patch-dialogs: ${file} does not look as expected (new Capacitor version?). Found ${found} of ${count} × ${original}`);
        process.exit(1);
    }
}
