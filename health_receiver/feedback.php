<?php
// Coach feedback from the Health Coach iOS app (availability, how you feel, illness,
// session ratings, core sessions per week). Stored in inbox/ for the Mac's sync,
// which imports it into strava.db (health_inbox.py) and publishes it with the plan.
// Deployed by deploy_health_receiver.py, which fills in the token hash.
header('Content-Type: application/json');
const TOKEN_SHA256 = '__TOKEN_SHA256__';
const TYPES = ['avail', 'pattern', 'feel', 'sick', 'well', 'rpe', 'core',
               'block', 'week_easy', 'long_day', 'hours_week', 'move', 'skip',   // season plan inputs (B59)
               'note',                                                   // coach chat note (B75)
               'terms', 'focus', 'modules',                              // settings: plain terms (B65), focus preset (B62)
               'style', 'crunch', 'rhythm',                              // training style, time-crunched (B80), recovery rhythm (B81)
               'sport', 'runpace',                                       // sport mode, run threshold pace override (B85)
               'venue',                                                  // indoor / outdoor per weekday (B82)
               'strength'];                                              // strength profile (B93)
const SETTING_VALUES = ['terms' => ['expert', 'plain'], 'focus' => ['performance', 'fitness', 'health'],
                        'style' => ['balanced', 'polarised', 'sweetspot'], 'crunch' => ['on', 'off'], 'rhythm' => ['auto', '2+1', '3+1'],
                        'sport' => ['cycling', 'running', 'both']];
const PLAN_TYPES = ['block', 'week_easy', 'long_day', 'hours_week', 'move', 'skip'];
const BLOCK_REASONS = ['holiday', 'travel', 'illness', 'other'];

// B93 strength profile, same rules as cleanStrength in cloud/src/model/load_model.js; null = not an object (invalid).
function sp_days($v) {
    if (!is_array($v)) return [];
    $d = [];
    foreach ($v as $x) if ((is_int($x) || (is_float($x) && floor($x) == $x)) && $x >= 1 && $x <= 7) $d[(int)$x] = (int)$x;
    sort($d);
    return array_values($d);
}
function sp_kg($v, $lo, $hi) {
    if (!(is_int($v) || is_float($v)) || !is_finite((float)$v) || $v < $lo || $v > $hi) return null;
    $r = floor($v * 2 + 0.5) / 2;
    return $r == floor($r) ? (int)$r : $r;
}
function clean_strength($p) {
    if (!is_array($p) || (count($p) && array_keys($p) === range(0, count($p) - 1))) return null;
    $list = function ($v, $allowed) { return is_array($v) ? array_values(array_filter($allowed, function ($x) use ($v) { return in_array($x, $v, true); })) : []; };
    $kb = [];
    if (isset($p['kbKg']) && is_array($p['kbKg'])) { foreach ($p['kbKg'] as $v) { $k = sp_kg($v, 2, 48); if ($k !== null && !in_array($k, $kb)) $kb[] = $k; } sort($kb); $kb = array_slice($kb, 0, 8); }
    $skip = [];
    if (isset($p['skip']) && is_array($p['skip'])) foreach ($p['skip'] as $x) if (is_string($x) && preg_match('/^[a-z][a-z0-9_]{1,31}$/', $x) && !in_array($x, $skip, true)) $skip[] = $x;
    $m = $p['minutes'] ?? null;
    return [
        'where' => in_array($p['where'] ?? null, ['home', 'gym', 'both'], true) ? $p['where'] : 'home',
        'gym' => ($p['gym'] ?? null) === true, 'gymDays' => sp_days($p['gymDays'] ?? null),
        'equip' => $list($p['equip'] ?? null, ['mat', 'band', 'miniband', 'dumbbells', 'kettlebell', 'barbell', 'bench', 'pullup', 'swissball', 'trx', 'box', 'roller', 'rower', 'bodyweight']),
        'dbMax' => sp_kg($p['dbMax'] ?? null, 1, 80),
        'dbKind' => in_array($p['dbKind'] ?? null, ['adjustable', 'fixed'], true) ? $p['dbKind'] : null, 'kbKg' => $kb,
        'minutes' => (is_int($m) || is_float($m)) && in_array((float)$m, [15.0, 30.0, 45.0, 60.0], true) ? (int)$m : null,
        'focus' => $list($p['focus'] ?? null, ['core', 'strength', 'resilience', 'mobility', 'bone']),
        'exp' => in_array($p['exp'] ?? null, ['none', 'some', 'experienced'], true) ? $p['exp'] : 'some',
        'skip' => array_slice($skip, 0, 40), 'days' => sp_days($p['days'] ?? null),
    ];
}
function iso_day($v) {
    if (!is_string($v) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m)) return false;
    return checkdate((int)$m[2], (int)$m[3], (int)$m[1]);
}
// Same rules as planFields in cloud/src/athlete_do.js and load_model.clean_plan; null = drop the entry.
function plan_fields($e, $row) {
    unset($row['date']);
    if (array_key_exists('value', $e) && $e['value'] === null) { $row['value'] = null; return $row; }
    switch ($e['type']) {
        case 'block':
            if (!iso_day($e['from'] ?? null) || !iso_day($e['to'] ?? null) || $e['to'] < $e['from']) return null;
            if ((strtotime($e['to']) - strtotime($e['from'])) / 86400 > 59.5) return null;
            $row += ['from' => $e['from'], 'to' => $e['to'], 'date' => $e['to'],
                     'reason' => in_array($e['reason'] ?? '', BLOCK_REASONS, true) ? $e['reason'] : 'other'];
            break;
        case 'week_easy':
            if (!iso_day($e['monday'] ?? null)) return null;
            $row += ['monday' => $e['monday'], 'date' => $e['monday']];
            break;
        case 'long_day':
            $w = $e['weekday'] ?? null;
            if ($w === null) $row['weekday'] = null;
            elseif (is_numeric($w) && (int)$w == $w && $w >= 1 && $w <= 7) $row['weekday'] = (int)$w;
            else return null;
            break;
        case 'hours_week':
            $h = $e['hours'] ?? null;
            if ($h === null) $row['hours'] = null;
            elseif (is_numeric($h) && $h >= 0 && $h <= 40) $row['hours'] = round($h * 4) / 4;
            else return null;
            if (isset($e['monday'])) { if (!iso_day($e['monday'])) return null; $row += ['monday' => $e['monday'], 'date' => $e['monday']]; }
            break;
        case 'move':
            if (!iso_day($e['from'] ?? null) || !iso_day($e['to'] ?? null) || $e['from'] === $e['to']) return null;
            $row += ['from' => $e['from'], 'to' => $e['to'], 'date' => max($e['from'], $e['to'])];
            break;
        case 'skip':
            if (!iso_day($e['date'] ?? null)) return null;
            $row['date'] = $e['date'];
            break;
    }
    return $row;
}
const TAGS = ['legs', 'stress', 'sleep', 'sore'];

function fail($code, $msg) { http_response_code($code); echo json_encode(['ok' => false, 'error' => $msg]); exit; }

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST only');
$token = $_SERVER['HTTP_X_UPLOAD_TOKEN'] ?? '';
if (!hash_equals(TOKEN_SHA256, hash('sha256', $token))) fail(403, 'forbidden');

$data = json_decode(file_get_contents('php://input', false, null, 0, 200000), true);
if (!is_array($data) || !isset($data['entries']) || !is_array($data['entries'])) fail(400, 'expected {"entries": [...]}');

$out = [];
foreach ($data['entries'] as $e) {
    if (!is_array($e) || !in_array($e['type'] ?? '', TYPES, true)) continue;
    $id = preg_replace('/[^\w-]/', '', (string)($e['id'] ?? ''));
    if ($id === '' || strlen($id) > 60) continue;
    $row = ['id' => $id, 'type' => $e['type']];
    if (isset($e['created']) && preg_match('/^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/', $e['created'])) $row['created'] = $e['created'];
    if (isset($e['date']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $e['date'])) $row['date'] = $e['date'];
    if ($e['type'] === 'note') {   // same rules as noteFields in cloud/src/athlete_do.js
        if (array_key_exists('value', $e) && $e['value'] === null) { unset($row['date']); $row['value'] = null; $out[] = $row; continue; }
        $text = is_string($e['text'] ?? null) ? trim(preg_replace('/[\x00-\x1f\x7f]/', ' ', $e['text'])) : '';
        $text = mb_substr($text, 0, 280);
        if (!isset($row['date']) || $text === '') continue;
        $row['text'] = $text;
        $out[] = $row;
        continue;
    }
    if ($e['type'] === 'modules') {   // B62, same rules as cleanModules in cloud/src/model/load_model.js
        unset($row['date']);
        if (array_key_exists('value', $e) && $e['value'] === null) { $row['value'] = null; $out[] = $row; continue; }
        if (!isset($e['modules']) || !is_array($e['modules'])) continue;
        $m = [];
        foreach (array_slice($e['modules'], 0, 40, true) as $k => $on) if (preg_match('/^[A-Za-z]{1,24}$/', (string)$k) && is_bool($on)) $m[(string)$k] = $on;
        $row['modules'] = (object)$m;
        $out[] = $row;
        continue;
    }
    if ($e['type'] === 'venue') {   // B82, same rules as cleanVenue in cloud/src/model/load_model.js
        unset($row['date']);
        if (!isset($e['venue']) || !is_array($e['venue'])) continue;
        $d = [];
        foreach ($e['venue'] as $k => $v) if (preg_match('/^[1-7]$/', (string)$k) && in_array($v, ['auto', 'indoor', 'outdoor'], true)) $d[(string)$k] = $v;
        $row['venue'] = (object)$d;
        $out[] = $row;
        continue;
    }
    if ($e['type'] === 'strength') {   // B93: the cleaned profile; value null clears it
        unset($row['date']);
        if (array_key_exists('value', $e) && $e['value'] === null) { $row['value'] = null; $out[] = $row; continue; }
        $p = clean_strength($e['strength'] ?? null);
        if ($p === null) continue;
        $row['strength'] = $p;
        $out[] = $row;
        continue;
    }
    if (isset(SETTING_VALUES[$e['type']])) {   // terms / focus / style / crunch / rhythm: a known value or the entry is dropped
        if (!in_array($e['value'] ?? null, SETTING_VALUES[$e['type']], true)) continue;
        $row['value'] = $e['value'];
        $out[] = $row;
        continue;
    }
    if ($e['type'] === 'runpace') {   // B85: 150-600 s/km, or null = automatic
        $v = $e['value'] ?? null;
        if ($v !== null && !(is_numeric($v) && $v + 0 >= 150 && $v + 0 <= 600)) continue;
        $row['value'] = $v === null ? null : $v + 0;
        $out[] = $row;
        continue;
    }
    if (in_array($e['type'], PLAN_TYPES, true)) {
        $row = plan_fields($e, $row);
        if ($row !== null) $out[] = $row;
        continue;
    }
    if (array_key_exists('minutes', $e)) $row['minutes'] = is_numeric($e['minutes']) ? max(0, min(600, (int)$e['minutes'])) : null;
    if (array_key_exists('value', $e)) {
        $v = $e['value'];
        $row['value'] = is_numeric($v) ? $v + 0 : (in_array($v, ['neck', 'body'], true) ? $v : null);
    }
    if (isset($e['activity']) && is_numeric($e['activity'])) $row['activity'] = (int)$e['activity'];
    if (isset($e['tags']) && is_array($e['tags'])) $row['tags'] = array_values(array_intersect($e['tags'], TAGS));
    if (isset($e['days']) && is_array($e['days'])) {
        $days = [];
        foreach ($e['days'] as $k => $m) if (preg_match('/^[1-7]$/', (string)$k)) $days[(string)$k] = is_numeric($m) ? max(0, min(600, (int)$m)) : null;
        $row['days'] = (object)$days;
    }
    $out[] = $row;
}
if (!$out) fail(400, 'no valid entries');

$dir = __DIR__ . '/inbox';
if (!is_dir($dir) && !mkdir($dir, 0750, true)) fail(500, 'cannot create inbox');
if (!file_exists("$dir/.htaccess")) {
    file_put_contents("$dir/.htaccess",
        "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n");
}
$t = microtime(true);
$name = sprintf('feedback_%s%06dZ_%s.json', gmdate('Ymd\THis', (int)$t), (int)(($t - floor($t)) * 1e6), bin2hex(random_bytes(3)));
if (file_put_contents("$dir/$name", json_encode(['received_at' => gmdate('c'), 'entries' => $out])) === false) fail(500, 'cannot write');
echo json_encode(['ok' => true, 'entries' => count($out)]);
