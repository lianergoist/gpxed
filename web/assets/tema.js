/*
 * Lyst/mørkt tema. Indlæses synkront i <head> før CSS'en, så en mørk side
 * ikke blinker hvid ved indlæsning.
 *
 * Som standard (Automatisk) følger temaet enhedens indstilling
 * (prefers-color-scheme), også når den skifter, mens siden er åben. Vælger
 * man Lyst eller Mørkt under Profil og konto i kontrolpanelet, gemmes valget
 * i localStorage (kun en visningsindstilling, intet personligt). Automatisk
 * sletter valget igen.
 *
 * Mørkt tema sættes som data-tema="moerk" på <html>; CSS'en skifter farver
 * med html[data-tema="moerk"]. Lyst tema har ingen attribut.
 *
 * Radioknapperne med data-tema-valg (value auto, lys eller moerk) vælger
 * tema; de markeres her, så de altid passer til det gemte valg.
 */
(function () {
    var NOEGLE = 'mitspor-tema';
    var root = document.documentElement;
    var system = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

    // 'auto', 'lys' eller 'moerk'.
    function valg() {
        var v = null;
        try { v = localStorage.getItem(NOEGLE); } catch (e) { /* privat tilstand */ }
        return v === 'moerk' || v === 'lys' ? v : 'auto';
    }

    function oensketMoerk() {
        var v = valg();
        if (v === 'moerk') return true;
        if (v === 'lys') return false;
        return !!(system && system.matches);
    }

    function erMoerk() {
        return root.getAttribute('data-tema') === 'moerk';
    }

    function opdaterValg() {
        var v = valg();
        document.querySelectorAll('input[data-tema-valg]').forEach(function (r) {
            r.checked = r.value === v;
        });
    }

    function anvend() {
        var foer = erMoerk();
        var moerk = oensketMoerk();
        if (moerk) root.setAttribute('data-tema', 'moerk');
        else root.removeAttribute('data-tema');
        opdaterValg();
        if (foer !== moerk) {
            document.dispatchEvent(new CustomEvent('mitspor-tema', { detail: { moerk: moerk } }));
        }
    }

    function saetValg(v) {
        try {
            if (v === 'lys' || v === 'moerk') localStorage.setItem(NOEGLE, v);
            else localStorage.removeItem(NOEGLE);
        } catch (e) { /* privat tilstand: valget gælder kun denne side */ }
        anvend();
    }

    if (oensketMoerk()) root.setAttribute('data-tema', 'moerk');

    window.mitsporTema = { erMoerk: erMoerk, valg: valg, saetValg: saetValg };

    // Enheden skifter (fx automatisk mørkt om aftenen): følg med, medmindre
    // man selv har valgt.
    if (system) {
        if (system.addEventListener) system.addEventListener('change', anvend);
        else if (system.addListener) system.addListener(anvend); // ældre Safari
    }

    // Et valg i en anden fane slår også igennem her.
    window.addEventListener('storage', function (e) {
        if (e.key === NOEGLE || e.key === null) anvend();
    });

    document.addEventListener('change', function (e) {
        var r = e.target;
        if (r && r.matches && r.matches('input[data-tema-valg]') && r.checked) saetValg(r.value);
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', opdaterValg);
    } else {
        opdaterValg();
    }
})();
