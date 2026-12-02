<?php
// Receives daily Apple Health metrics from the Health Coach iOS app and stores
// them in inbox/ (not web-readable). daily_sync.py on the Mac fetches the files
// via FTP, imports them into strava.db and deletes them here.
// Deployed by deploy_health_receiver.py, which fills in the token hash.
header('Content-Type: application/json');
const TOKEN_SHA256 = '__TOKEN_SHA256__';
const FIELDS = ['hrv_ms', 'resting_hr', 'sleep_hours', 'steps', 'vo2max', 'weight_kg',
    // sleep detail and overnight vitals (B57); same names as cloud/src/model/health_ingest.js
    'sleep_core_min', 'sleep_deep_min', 'sleep_rem_min', 'sleep_unspec_min', 'sleep_awake_min', 'sleep_inbed_min',
    'sleep_awakenings', 'sleep_onset_min', 'sleep_wake_min', 'resp_rate', 'spo2_pct', 'wrist_temp_c',
    'hrv_night_ms', 'hr_night_min', 'hr_day_bpm', 'active_kcal'];   // the last two: daily scores (B58)

function fail($code, $msg) { http_response_code($code); echo json_encode(['ok' => false, 'error' => $msg]); exit; }

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST only');
$token = $_SERVER['HTTP_X_UPLOAD_TOKEN'] ?? '';
if (!hash_equals(TOKEN_SHA256, hash('sha256', $token))) fail(403, 'forbidden');

$body = file_get_contents('php://input', false, null, 0, 2000000);
$data = json_decode($body, true);
if (!is_array($data) || !isset($data['days']) || !is_array($data['days'])) fail(400, 'expected {"days": [...]}');

$days = [];
foreach ($data['days'] as $d) {
    if (!is_array($d) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $d['date'] ?? '')) continue;
    $row = ['date' => $d['date']];
    foreach (FIELDS as $k) {
        if (isset($d[$k]) && is_numeric($d[$k])) $row[$k] = $d[$k] + 0;
    }
    if (count($row) > 1) $days[] = $row;
}
if (!$days) fail(400, 'no valid days');

$dir = __DIR__ . '/inbox';
if (!is_dir($dir) && !mkdir($dir, 0750, true)) fail(500, 'cannot create inbox');
if (!file_exists("$dir/.htaccess")) {
    file_put_contents("$dir/.htaccess",
        "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n");
}
// microseconds in the name keep uploads in order (newest wins on import)
$t = microtime(true);
$name = sprintf('health_%s%06dZ_%s.json', gmdate('Ymd\THis', (int)$t), (int)(($t - floor($t)) * 1e6), bin2hex(random_bytes(3)));
$payload = [
    'received_at' => gmdate('c'),
    'source' => substr(preg_replace('/[^\w .-]/', '', $data['source'] ?? 'ios_healthkit'), 0, 40),
    'days' => $days,
];
if (file_put_contents("$dir/$name", json_encode($payload)) === false) fail(500, 'cannot write');
echo json_encode(['ok' => true, 'days' => count($days), 'file' => $name]);
