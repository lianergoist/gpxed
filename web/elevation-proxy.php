<?php
declare(strict_types=1);

/*
 * Videresender højdeopslag til Open Topo Data (SRTM 30 m), som ikke sender
 * CORS-headere og derfor ikke kan kaldes direkte fra browseren.
 *
 * Der er intet login i den lokale editor, så for ikke at blive et åbent,
 * gratis relæ:
 *   - kun kald fra editorens egen side (Origin/Referer på samme vært),
 *   - kun tal i lat,lon|lat,lon-formatet og højst 100 punkter pr. kald,
 *   - simpel begrænsning pr. IP (RATE_MAX kald pr. RATE_WINDOW sekunder).
 * Open Topo Datas offentlige instans tillader selv 1 kald/sekund og
 * 1000 kald/dag i alt.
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

// Samme vært som siden selv.
$host = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
$from = (string) ($_SERVER['HTTP_ORIGIN'] ?? $_SERVER['HTTP_REFERER'] ?? '');
$fromHost = strtolower((string) (parse_url($from, PHP_URL_HOST) ?? ''));
$port = parse_url($from, PHP_URL_PORT);
if ($port !== null && $port !== false) {
    $fromHost .= ':' . $port;
}
if ($host === '' || $fromHost !== $host) {
    fail(403, 'Kun til brug fra GPX-editoren.');
}

$locations = (string) ($_GET['locations'] ?? '');
if ($locations === '' || !preg_match('/^-?[0-9.]+,-?[0-9.]+(\|-?[0-9.]+,-?[0-9.]+)*$/', $locations)) {
    fail(400, 'Ugyldigt format på locations.');
}
if (substr_count($locations, '|') + 1 > MAX_LOCATIONS) {
    fail(400, 'Højst ' . MAX_LOCATIONS . ' punkter pr. kald.');
}

// Begrænsning pr. IP: en lille fil pr. IP-hash i systemets temp-mappe.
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
        fail(429, 'For mange opslag. Prøv igen om lidt.');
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
        'header' => "User-Agent: GPX-editor/1.0\r\n",
        'ignore_errors' => true,
    ],
]);

$response = @file_get_contents($url, false, $context);
if ($response === false) {
    fail(502, "Kunne ikke kontakte højdedata-API'et.");
}

$httpCode = 200;
foreach ($http_response_header ?? [] as $header) {
    if (preg_match('#^HTTP/\S+\s+(\d+)#', $header, $m)) {
        $httpCode = (int) $m[1];
    }
}
http_response_code($httpCode);
echo $response;
