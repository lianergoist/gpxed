/*
 * Light/dark theme. Loaded synchronously in <head> before the CSS, so a dark
 * page does not flash white while loading.
 *
 * The theme follows the device setting (prefers-color-scheme), also when it
 * changes while the page is open (e.g. automatic dark mode in the evening).
 *
 * Dark theme is set as data-theme="dark" on <html>; the CSS switches colours
 * with html[data-theme="dark"]. Light theme has no attribute.
 *
 * Based on MitSpor's tema.js, without MitSpor's manual light/dark choice
 * (the editor has no setting for it).
 */
(function () {
    var root = document.documentElement;
    var system = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

    function apply() {
        if (system && system.matches) root.setAttribute('data-theme', 'dark');
        else root.removeAttribute('data-theme');
    }

    apply();
    if (system) {
        if (system.addEventListener) system.addEventListener('change', apply);
        else if (system.addListener) system.addListener(apply); // older Safari
    }
})();
