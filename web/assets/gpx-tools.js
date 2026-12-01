/* ------------------------------------------------------------------
   GpxTools — pure GPX operations on a loaded XML document.

   Shared with MitSpor. Nothing here touches the page or a server: all
   functions work on the object parse() returns, and the caller
   takes care of reading and saving the file.

     var gpx = GpxTools.parse(text);
     GpxTools.detectFields(gpx);              // ['ele', 'time', 'hr', ...]
     GpxTools.thinPlan(gpx, 5);               // tolerance in metres → { plans, total }
     GpxTools.applyThin(gpx, plan);
     GpxTools.stripField(gpx, 'time');        // number of values removed
     await GpxTools.fetchElevation(gpx, { proxyUrl, onProgress });
     GpxTools.serialize(gpx);                 // string
------------------------------------------------------------------- */
window.GpxTools = (function () {
    "use strict";

    function tagAll(root, tag) {
        return Array.prototype.slice.call(root.getElementsByTagNameNS("*", tag));
    }

    function firstText(root, tag) {
        var el = root.getElementsByTagNameNS("*", tag)[0];
        return el ? el.textContent.trim() : null;
    }

    function pointFromNode(node) {
        return {
            node: node,
            lat: parseFloat(node.getAttribute("lat")),
            lon: parseFloat(node.getAttribute("lon")),
            ele: firstText(node, "ele"),
            time: firstText(node, "time")
        };
    }

    // Loads a GPX file. Points are grouped per <trkseg>; if there are no
    // <trkpt> at all (a pure route file), <rtept> per <rte> are used instead —
    // the same rule as MitSpor's server ("prefer tracks").
    function parse(text) {
        var xml = new DOMParser().parseFromString(text, "application/xml");
        if (xml.querySelector("parsererror")) {
            throw new Error("Could not parse the GPX file.");
        }
        var ns = xml.documentElement.namespaceURI || "http://www.topografix.com/GPX/1/1";

        var segments = [];
        tagAll(xml, "trkseg").forEach(function (segEl) {
            var pts = tagAll(segEl, "trkpt").map(pointFromNode);
            pts.node = segEl;
            segments.push(pts);
        });

        if (segments.reduce(function (n, s) { return n + s.length; }, 0) === 0) {
            segments = [];
            tagAll(xml, "rte").forEach(function (rteEl) {
                var pts = tagAll(rteEl, "rtept").map(pointFromNode);
                pts.node = rteEl;
                segments.push(pts);
            });
        }

        return { xml: xml, ns: ns, segments: segments };
    }

    function serialize(gpx) {
        var out = new XMLSerializer().serializeToString(gpx.xml);
        if (out.indexOf("<?xml") !== 0) {
            out = '<?xml version="1.0" encoding="UTF-8"?>\n' + out;
        }
        return out;
    }

    function allPoints(gpx) {
        var all = [];
        gpx.segments.forEach(function (seg) { seg.forEach(function (p) { all.push(p); }); });
        return all;
    }

    function hasTimeData(gpx) {
        return allPoints(gpx).some(function (p) { return !!p.time; });
    }

    // ---------- Thin out points ----------
    // Thins by the shape of the track (Douglas-Peucker), not by time:
    // a point is only removed if the line without it deviates less than the
    // tolerance (metres) from the original track. Straight stretches lose
    // many points, while bends and winding paths are kept. Elevation is taken
    // into account when all the segment's points have one, so hilltops and
    // valleys are kept. Afterwards gaps are filled, so there are at most THIN_MAX_METERS and
    // (when there are timestamps) THIN_MAX_SECONDS between kept points,
    // so the elevation profile and speed still have resolution. Points are never moved.
    var THIN_MAX_METERS = 50;
    var THIN_MAX_SECONDS = 60;

    // The points in local metres around the segment's first point.
    function toMeters(seg) {
        var lat0 = seg[0].lat;
        var lon0 = seg[0].lon;
        var kx = 111320 * Math.cos(lat0 * Math.PI / 180);
        var ky = 110540;
        var useEle = seg.every(function (p) { return p.ele !== null && isFinite(parseFloat(p.ele)); });
        return seg.map(function (p) {
            return {
                x: (p.lon - lon0) * kx,
                y: (p.lat - lat0) * ky,
                z: useEle ? parseFloat(p.ele) : 0,
                t: p.time ? Date.parse(p.time) : NaN
            };
        });
    }

    function dist(a, b) {
        var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    // Squared distance from point p to the line segment a-b.
    function segmentDist2(p, a, b) {
        var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        var ex = p.x - a.x, ey = p.y - a.y, ez = p.z - a.z;
        var l2 = dx * dx + dy * dy + dz * dz;
        if (l2 > 0) {
            var t = Math.max(0, Math.min(1, (ex * dx + ey * dy + ez * dz) / l2));
            ex -= t * dx;
            ey -= t * dy;
            ez -= t * dz;
        }
        return ex * ex + ey * ey + ez * ez;
    }

    // Without recursion, so very long tracks do not blow the call stack.
    function douglasPeucker(m, keep, tolerance) {
        var t2 = tolerance * tolerance;
        var stack = [[0, m.length - 1]];
        while (stack.length) {
            var part = stack.pop();
            var a = part[0], b = part[1];
            var max = -1, index = -1;
            for (var i = a + 1; i < b; i++) {
                var d2 = segmentDist2(m[i], m[a], m[b]);
                if (d2 > max) {
                    max = d2;
                    index = i;
                }
            }
            if (index > 0 && max > t2) {
                keep[index] = 1;
                stack.push([a, index], [index, b]);
            }
        }
    }

    // Keeps extra points where there would otherwise be too far
    // (distance or time) between two kept points.
    function fillGaps(m, keep) {
        var last = 0;
        for (var i = 1; i < m.length; i++) {
            if (keep[i]) {
                last = i;
                continue;
            }
            var next = m[i + 1];
            var tooFar = dist(m[last], next) > THIN_MAX_METERS;
            var tooLong = !isNaN(m[last].t) && !isNaN(next.t) && (next.t - m[last].t) / 1000 > THIN_MAX_SECONDS;
            if (tooFar || tooLong) {
                keep[i] = 1;
                last = i;
            }
        }
    }

    function removalForSegment(seg, tolerance) {
        if (seg.length < 3) return [];
        // Points without valid coordinates cannot be assessed and are kept.
        var valid = seg.filter(function (p) { return isFinite(p.lat) && isFinite(p.lon); });
        if (valid.length < 3) return [];

        var m = toMeters(valid);
        var keep = new Uint8Array(valid.length);
        keep[0] = 1;
        keep[valid.length - 1] = 1;
        douglasPeucker(m, keep, tolerance);
        fillGaps(m, keep);

        return valid.filter(function (p, i) { return !keep[i]; });
    }

    function thinPlan(gpx, toleranceMeters) {
        var plans = gpx.segments.map(function (seg) { return removalForSegment(seg, toleranceMeters); });
        var total = plans.reduce(function (sum, arr) { return sum + arr.length; }, 0);
        return { plans: plans, total: total };
    }

    function applyThin(gpx, plan) {
        gpx.segments.forEach(function (seg, segIndex) {
            var removeSet = new Set(plan.plans[segIndex]);
            for (var i = seg.length - 1; i >= 0; i--) {
                if (removeSet.has(seg[i])) {
                    seg[i].node.parentNode.removeChild(seg[i].node);
                    seg.splice(i, 1);
                }
            }
        });
    }

    // ---------- Data fields ----------
    // Goes through all points and finds the fields the file actually
    // contains — both fixed elements (ele/time) and everything in <extensions>
    // (e.g. <gpxtpx:hr>), regardless of namespace prefix. lat/lon are deliberately NOT
    // included: they are coordinates, not a data type that can be removed.
    function detectFields(gpx) {
        var fields = new Set();

        function walkExtensions(node) {
            Array.prototype.forEach.call(node.children, function (child) {
                if (child.children.length > 0) {
                    walkExtensions(child);
                } else {
                    fields.add(child.localName || child.tagName);
                }
            });
        }

        allPoints(gpx).forEach(function (p) {
            Array.prototype.forEach.call(p.node.children, function (child) {
                var name = child.localName || child.tagName;
                if (name === "extensions") {
                    walkExtensions(child);
                } else {
                    fields.add(name);
                }
            });
        });

        return Array.from(fields);
    }

    // Removes all occurrences of a field from the file. Returns the count.
    function stripField(gpx, fieldName) {
        var nodes = tagAll(gpx.xml, fieldName);
        var POINT_TAGS = ["trkpt", "rtept", "wpt", "trkseg", "rte", "trk", "gpx"];

        nodes.forEach(function (node) {
            var parent = node.parentNode;
            parent.removeChild(node);

            // Also remove empty containers the field was in (e.g. <extensions> and
            // <gpxtpx:TrackPointExtension>), so they do not linger as
            // "empty fields" in the list. The point itself is never touched.
            while (parent && parent.nodeType === 1 &&
                   POINT_TAGS.indexOf(parent.localName) === -1 &&
                   parent.children.length === 0 && parent.textContent.trim() === "") {
                var up = parent.parentNode;
                up.removeChild(parent);
                parent = up;
            }
        });

        if (fieldName === "time" || fieldName === "ele") {
            allPoints(gpx).forEach(function (p) { p[fieldName] = null; });
        }
        return nodes.length;
    }

    // ---------- Elevation data from the internet ----------
    // Open Topo Data (SRTM 30m, free public instance) via our own
    // proxy. Max 100 locations per call and about 1 call/second — hence
    // batches with a short pause in between.
    function fetchElevation(gpx, options) {
        options = options || {};
        var proxyUrl = options.proxyUrl || "elevation-proxy.php";
        var onProgress = options.onProgress || function () {};
        // The app calls Open Topo Data directly via native HTTP (no CORS)
        // and passes its own fetch function. Differs from MitSpor.
        var doFetch = options.fetch || function (url) { return fetch(url); };
        var points = allPoints(gpx);
        var CHUNK_SIZE = 100;
        var elevations = [];

        function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

        function step(i) {
            if (i >= points.length) return Promise.resolve();
            var chunk = points.slice(i, i + CHUNK_SIZE);
            var locations = chunk.map(function (p) { return p.lat + "," + p.lon; }).join("|");

            return doFetch(proxyUrl + "?locations=" + locations)
                .then(function (res) {
                    if (!res.ok) throw new Error("The API responded with error " + res.status);
                    return res.json();
                })
                .then(function (data) {
                    if (!data.results) throw new Error("Unexpected response from the elevation API");
                    data.results.forEach(function (r) { elevations.push(r.elevation); });
                    onProgress(Math.min(i + CHUNK_SIZE, points.length), points.length);
                    return i + CHUNK_SIZE < points.length ? wait(1100) : null;
                })
                .then(function () { return step(i + CHUNK_SIZE); });
        }

        onProgress(0, points.length);

        return step(0).then(function () {
            var updated = 0;
            points.forEach(function (p, i) {
                var ele = elevations[i];
                if (ele === null || ele === undefined) return; // outside the dataset's coverage

                p.ele = String(Math.round(ele * 10) / 10);

                var eleEl = p.node.getElementsByTagNameNS(gpx.ns, "ele")[0];
                if (!eleEl) {
                    eleEl = gpx.xml.createElementNS(gpx.ns, "ele");
                    // According to the GPX schema, <ele> must come FIRST in a point (before <time> etc.)
                    p.node.insertBefore(eleEl, p.node.firstChild);
                }
                eleEl.textContent = p.ele;
                updated++;
            });
            return { updated: updated, total: points.length };
        });
    }

    return {
        parse: parse,
        serialize: serialize,
        allPoints: allPoints,
        pointCount: function (gpx) { return allPoints(gpx).length; },
        hasTimeData: hasTimeData,
        thinPlan: thinPlan,
        applyThin: applyThin,
        detectFields: detectFields,
        stripField: stripField,
        fetchElevation: fetchElevation
    };
})();
