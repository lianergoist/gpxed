<?php
declare(strict_types=1);

/*
 * Forwards elevation lookups to Open Topo Data (SRTM 30 m), which sends no
 * CORS headers and therefore cannot be called directly from the browser.
 *
 * There is no login in the local editor, so to avoid becoming an open,
 * free relay:
 *   - only calls from the editor's own page (Origin/Referer on the same host),
 *   - only numbers in the lat,lon|lat,lon format and at most 100 points per call,
 *   - a simple limit per IP (RATE_MAX calls per RATE_WINDOW seconds).
 * Open Topo Data's public instance itself allows 1 call/second and
 * 1000 calls/day in total.
 */

const MAX_LOCATIONS = 100;
const RATE_MAX = 60;
const RATE_WINDOW = 600;

header('Content-Type: application/json; charset=UTF-8');
header('X-Content-Type-Options: nosniff');

function fail(int $code, string $message): never
{
    http_response_code($code);
    echo json_encode(['error' => $message]);
    exit;
}

// Same host as the page itself.
$host = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
$from = (string) ($_SERVER['HTTP_ORIGIN'] ?? $_SERVER['HTTP_REFERER'] ?? '');
$fromHost = strtolower((string) (parse_url($from, PHP_URL_HOST) ?? ''));
$port = parse_url($from, PHP_URL_PORT);
if ($port !== null && $port !== false) {
    $fromHost .= ':' . $port;
}
if ($host === '' || $fromHost !== $host) {
    fail(403, 'Only for use from GPXed.');
}

$locations = (string) ($_GET['locations'] ?? '');
if ($locations === '' || !preg_match('/^-?[0-9.]+,-?[0-9.]+(\|-?[0-9.]+,-?[0-9.]+)*$/', $locations)) {
    fail(400, 'Invalid locations format.');
}
if (substr_count($locations, '|') + 1 > MAX_LOCATIONS) {
    fail(400, 'At most ' . MAX_LOCATIONS . ' points per call.');
}

// Limit per IP: a small file per IP hash in the system's temp directory.
$ip = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
$dir = sys_get_temp_dir() . '/gpxed-elevation';
if (!is_dir($dir)) {
    @mkdir($dir, 0700, true);
}
$file = $dir . '/' . hash('sha256', $ip) . '.json';
$now = time();
$fh = @fopen($file, 'c+');
if ($fh !== false) {
    flock($fh, LOCK_EX);
    $hits = json_decode((string) stream_get_contents($fh), true);
    $hits = is_array($hits) ? array_values(array_filter($hits, fn ($t) => is_int($t) && $t > $now - RATE_WINDOW)) : [];
    if (count($hits) >= RATE_MAX) {
        flock($fh, LOCK_UN);
        fclose($fh);
        fail(429, 'Too many lookups. Try again in a moment.');
    }
    $hits[] = $now;
    ftruncate($fh, 0);
    rewind($fh);
    fwrite($fh, json_encode($hits));
    flock($fh, LOCK_UN);
    fclose($fh);
}

$url = 'https://api.opentopodata.org/v1/srtm30m?locations=' . rawurlencode($locations);
$context = stream_context_create([
    'http' => [
        'method' => 'GET',
        'timeout' => 15,
        'header' => "User-Agent: GPXed/1.0 (+https://rpix.dk/gpxed)\r\n",
        'ignore_errors' => true,
    ],
]);

$response = @file_get_contents($url, false, $context);
if ($response === false) {
    fail(502, "Could not contact the elevation API.");
}

$httpCode = 200;
foreach ($http_response_header ?? [] as $header) {
    if (preg_match('#^HTTP/\S+\s+(\d+)#', $header, $m)) {
        $httpCode = (int) $m[1];
    }
}
http_response_code($httpCode);
echo $response;
