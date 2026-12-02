<?php
// The Health Coach iOS app calls this when it opens: it leaves a request in inbox/
// that sync_watch.py on the Mac picks up (Strava + Apple Health import + rebuild).
// Deployed by deploy_health_receiver.py, which fills in the token hash.
header('Content-Type: application/json');
const TOKEN_SHA256 = '__TOKEN_SHA256__';

function fail($code, $msg) { http_response_code($code); echo json_encode(['ok' => false, 'error' => $msg]); exit; }

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST only');
$token = $_SERVER['HTTP_X_UPLOAD_TOKEN'] ?? '';
if (!hash_equals(TOKEN_SHA256, hash('sha256', $token))) fail(403, 'forbidden');

$dir = __DIR__ . '/inbox';
if (!is_dir($dir) && !mkdir($dir, 0750, true)) fail(500, 'cannot create inbox');
if (!file_exists("$dir/.htaccess")) {
    file_put_contents("$dir/.htaccess",
        "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n");
}
// One pending request is enough: keep the newest only
foreach (glob("$dir/sync_request_*.json") ?: [] as $old) @unlink($old);
$name = 'sync_request_' . gmdate('Ymd\THis') . 'Z.json';
if (file_put_contents("$dir/$name", json_encode(['requested_at' => gmdate('c')])) === false) fail(500, 'cannot write');
echo json_encode(['ok' => true, 'requested_at' => gmdate('c')]);
