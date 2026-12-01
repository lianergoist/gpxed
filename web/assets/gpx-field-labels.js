/**
 * Names for known GPX/extension data fields (e.g. <hr>, <cad>, <power>
 * from Garmin/Suunto/Wahoo etc.). Used by the "Delete data fields" dialog;
 * app.js translates them with t().
 *
 * A field that is not listed here is not an error — it is simply shown
 * with its own raw name from the file instead (see gpxFieldLabel()).
 *
 * Shared with MitSpor (without MitSpor's display settings for route pages).
 */
window.GPX_FIELD_LABELS = {
    time: "Time",
    ele: "Elevation",
    hr: "Heart rate",
    heartrate: "Heart rate",
    cad: "Cadence",
    cadence: "Cadence",
    atemp: "Temperature",
    temp: "Temperature",
    power: "Power (watts)",
    speed: "Speed (from file)",
    course: "Course",
    bearing: "Course",
    sat: "Satellites",
    hdop: "GPS accuracy (HDOP)",
    vdop: "GPS accuracy (VDOP)",
    pdop: "GPS accuracy (PDOP)",
    geoidheight: "Geoid height",
    fix: "GPS fix type",
    magvar: "Magnetic variation"
};

// Returns the name of a known field, otherwise the field's own raw name
// from the file, unchanged.
window.gpxFieldLabel = function (name) {
    return window.GPX_FIELD_LABELS[name.toLowerCase()] || name;
};
