// Knapperne i WebViewets alert/confirm/prompt-dialoger på telefonens sprog.
// Capacitor skriver "Cancel" og "OK"/"Ok" fast i koden på både Android og
// iOS. Køres automatisk efter npm install/npm ci (postinstall).
//
//  - Android: systemets egne, oversatte tekster (android.R.string.cancel/ok).
//  - iOS: UIKit har ingen offentlig oversat "Annuller", så teksten vælges ud
//    fra telefonens foretrukne sprog (dansk, engelsk, tysk, fransk, spansk).
//
// Bygger på MitSpor-appens patch-dialoger.mjs (som skriver dansk fast).
// Stopper med en fejl, hvis filerne ikke ser ud som forventet (fx efter en
// opgradering af Capacitor), så rettelsen ikke stille forsvinder.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rod = join(dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID = 'node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/BridgeWebChromeClient.java';
const IOS = 'node_modules/@capacitor/ios/Capacitor/Capacitor/WebViewDelegationHandler.swift';

// Swift-udtryk, der giver "Annuller"/"OK" på telefonens sprog.
const iosCancel = '(["da": "Annuller", "de": "Abbrechen", "fr": "Annuler", "es": "Cancelar"][String((Locale.preferredLanguages.first ?? "en").prefix(2))] ?? "Cancel")';

const rettelser = [
    { fil: ANDROID, original: '.setNegativeButton("Cancel",', rettet: '.setNegativeButton(android.R.string.cancel,', antal: 2 },
    { fil: ANDROID, original: '.setPositiveButton("OK",', rettet: '.setPositiveButton(android.R.string.ok,', antal: 3 },
    { fil: IOS, original: 'UIAlertAction(title: "Cancel",', rettet: `UIAlertAction(title: ${iosCancel},`, antal: 2 },
    { fil: IOS, original: 'UIAlertAction(title: "Ok",', rettet: 'UIAlertAction(title: "OK",', antal: 3 },
];

for (const { fil, original, rettet, antal } of rettelser) {
    const sti = join(rod, fil);
    const indhold = readFileSync(sti, 'utf8');
    const fundet = indhold.split(original).length - 1;
    const allerede = indhold.split(rettet).length - 1;
    if (fundet === antal) {
        writeFileSync(sti, indhold.split(original).join(rettet));
        console.log(`patch-dialoger: ${original} -> sprog-afhængig i ${fil}`);
    } else if (fundet === 0 && allerede >= antal) {
        console.log(`patch-dialoger: allerede rettet i ${fil}`);
    } else {
        console.error(`patch-dialoger: ${fil} ser ikke ud som forventet (ny version af Capacitor?). Fandt ${fundet} af ${antal} × ${original}`);
        process.exit(1);
    }
}
