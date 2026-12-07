<?php

/**
 * Site Review Recorder — upload endpoint. PHP 7.4+, no dependencies.
 *
 * Reviewer actions (POST, field `key`):
 *   check                                     -> {ok, name}
 *   init   size, mime, source, page, comment, duration, pages(JSON) -> {ok, id, chunk_bytes}
 *   chunk  id, index, file(blob)              -> {ok}
 *   finish id, chunks                         -> {ok, id, size}
 * Admin actions (GET or POST, `admin` field/param or X-Review-Admin header):
 *   list                                      -> {ok, items:[meta...]}
 *   download id                               -> file
 */

declare(strict_types=1);

const RR_ID_RE = '/^\d{8}-\d{6}-[0-9a-f]{8}$/';
const RR_TYPES = [
    'video/webm' => 'webm',
    'video/mp4' => 'mp4',
    'video/quicktime' => 'mov',
    'video/x-matroska' => 'mkv',
    'video/3gpp' => '3gp',
];

function rr_reply(int $code, array $data): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Robots-Tag: noindex');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function rr_fail(int $code, string $error): void
{
    rr_reply($code, ['ok' => false, 'error' => $error]);
}

function rr_config(): array
{
    $path = getenv('REVIEW_RECORDER_CONFIG') ?: __DIR__ . '/config.php';
    if (!is_file($path)) {
        rr_fail(500, 'not configured');
    }
    $config = require $path;
    $config += [
        'keys' => [],
        'admin_key' => '',
        'storage_dir' => dirname(__DIR__) . '/review-recordings',
        'max_bytes' => 1024 * 1024 * 1024,
        'chunk_bytes' => 5 * 1024 * 1024,
        'retention_days' => 30,
    ];
    return $config;
}

function rr_param(string $name, int $max = 2000): string
{
    $value = $_POST[$name] ?? $_GET[$name] ?? '';
    return is_string($value) ? mb_substr(trim($value), 0, $max) : '';
}

/** Reviewer name for a valid key, or null. */
function rr_reviewer(array $config, string $key): ?string
{
    if ($key === '') {
        return null;
    }
    foreach ($config['keys'] as $name => $secret) {
        if (is_string($secret) && strlen($secret) >= 16 && hash_equals($secret, $key)) {
            return (string)$name;
        }
    }
    return null;
}

function rr_is_admin(array $config): bool
{
    $key = $_SERVER['HTTP_X_REVIEW_ADMIN'] ?? rr_param('admin', 200);
    return strlen((string)$config['admin_key']) >= 16 && hash_equals((string)$config['admin_key'], (string)$key);
}

function rr_storage(array $config): string
{
    $dir = rtrim((string)$config['storage_dir'], '/');
    if (!is_dir($dir . '/tmp') && !@mkdir($dir . '/tmp', 0750, true)) {
        rr_fail(500, 'storage is not writable');
    }
    // Defence in depth for setups that keep storage inside the webroot (Apache only;
    // nginx needs a deny rule, see README).
    if (!is_file($dir . '/.htaccess')) {
        @file_put_contents($dir . '/.htaccess', "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n");
    }
    return $dir;
}

function rr_rmdir(string $dir): void
{
    foreach (glob($dir . '/*') ?: [] as $file) {
        @unlink($file);
    }
    @rmdir($dir);
}

/** Deletes expired recordings and abandoned uploads, at most once an hour. */
function rr_cleanup(array $config, string $dir): void
{
    $marker = $dir . '/tmp/.cleanup';
    if (is_file($marker) && filemtime($marker) > time() - 3600) {
        return;
    }
    @touch($marker);
    foreach (glob($dir . '/tmp/*', GLOB_ONLYDIR) ?: [] as $tmp) {
        if (filemtime($tmp) < time() - 86400) {
            rr_rmdir($tmp);
        }
    }
    $days = (int)$config['retention_days'];
    if ($days <= 0) {
        return;
    }
    foreach (glob($dir . '/*.json') ?: [] as $metaFile) {
        if (filemtime($metaFile) < time() - $days * 86400) {
            $meta = json_decode((string)file_get_contents($metaFile), true);
            if (is_array($meta) && isset($meta['file'])) {
                @unlink($dir . '/' . basename((string)$meta['file']));
            }
            @unlink($metaFile);
        }
    }
}

function rr_tmp(string $dir, string $id): string
{
    if (!preg_match(RR_ID_RE, $id) || !is_file($dir . '/tmp/' . $id . '/meta.json')) {
        rr_fail(404, 'unknown upload');
    }
    return $dir . '/tmp/' . $id;
}

function rr_init(array $config, string $dir, string $reviewer): void
{
    $size = (int)rr_param('size', 20);
    $mime = strtolower(explode(';', rr_param('mime', 100))[0]);
    if ($size <= 0 || $size > (int)$config['max_bytes']) {
        rr_fail(413, 'file is too large');
    }
    if (!isset(RR_TYPES[$mime])) {
        rr_fail(415, 'unsupported video type');
    }
    $pages = json_decode(rr_param('pages', 20000), true);
    $id = gmdate('Ymd-His') . '-' . bin2hex(random_bytes(4));
    $meta = [
        'id' => $id,
        'created_at' => gmdate('c'),
        'reviewer' => $reviewer,
        'source' => rr_param('source', 20) === 'file' ? 'file' : 'screen',
        'page' => rr_param('page'),
        'pages' => is_array($pages) ? array_slice($pages, 0, 500) : [],
        'comment' => rr_param('comment', 5000),
        'duration_sec' => (int)rr_param('duration', 10),
        'mime' => $mime,
        'size' => $size,
        'file' => $id . '.' . RR_TYPES[$mime],
        'user_agent' => mb_substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 500),
        'original_name' => rr_param('name', 255),
    ];
    mkdir($dir . '/tmp/' . $id, 0750);
    file_put_contents($dir . '/tmp/' . $id . '/meta.json', json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    rr_reply(200, ['ok' => true, 'id' => $id, 'chunk_bytes' => (int)$config['chunk_bytes']]);
}

function rr_chunk(array $config, string $dir): void
{
    $tmp = rr_tmp($dir, rr_param('id', 40));
    $index = rr_param('index', 10);
    $file = $_FILES['file'] ?? null;
    if (!ctype_digit($index) || !is_array($file) || ($file['error'] ?? 1) !== UPLOAD_ERR_OK) {
        rr_fail(400, 'bad chunk');
    }
    if ((int)$file['size'] > (int)$config['chunk_bytes']) {
        rr_fail(413, 'chunk is too large');
    }
    $meta = json_decode((string)file_get_contents($tmp . '/meta.json'), true);
    $have = 0;
    foreach (glob($tmp . '/*.part') ?: [] as $part) {
        $have += (int)filesize($part);
    }
    if ($have + (int)$file['size'] > (int)$meta['size']) {
        rr_fail(413, 'more data than declared');
    }
    if (!move_uploaded_file($file['tmp_name'], sprintf('%s/%06d.part', $tmp, (int)$index))) {
        rr_fail(500, 'cannot store chunk');
    }
    rr_reply(200, ['ok' => true]);
}

function rr_finish(string $dir): void
{
    $tmp = rr_tmp($dir, rr_param('id', 40));
    $count = (int)rr_param('chunks', 10);
    $meta = json_decode((string)file_get_contents($tmp . '/meta.json'), true);
    $target = $dir . '/' . $meta['file'];
    $out = fopen($target . '.partial', 'wb');
    for ($i = 0; $i < $count; $i++) {
        $part = sprintf('%s/%06d.part', $tmp, $i);
        $in = is_file($part) ? fopen($part, 'rb') : false;
        if ($in === false) {
            fclose($out);
            @unlink($target . '.partial');
            rr_fail(400, 'missing chunk ' . $i);
        }
        stream_copy_to_stream($in, $out);
        fclose($in);
    }
    fclose($out);
    $size = (int)filesize($target . '.partial');
    if ($size !== (int)$meta['size']) {
        @unlink($target . '.partial');
        rr_fail(400, 'size mismatch');
    }
    rename($target . '.partial', $target);
    $meta['completed_at'] = gmdate('c');
    file_put_contents($dir . '/' . $meta['id'] . '.json', json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT));
    rr_rmdir($tmp);
    rr_reply(200, ['ok' => true, 'id' => $meta['id'], 'size' => $size]);
}

function rr_list(string $dir): void
{
    $items = [];
    foreach (glob($dir . '/*.json') ?: [] as $metaFile) {
        $meta = json_decode((string)file_get_contents($metaFile), true);
        if (is_array($meta)) {
            $items[] = $meta;
        }
    }
    usort($items, static function (array $a, array $b): int {
        return strcmp($b['id'], $a['id']);
    });
    rr_reply(200, ['ok' => true, 'items' => $items]);
}

function rr_download(string $dir): void
{
    $id = rr_param('id', 40);
    $metaFile = $dir . '/' . $id . '.json';
    if (!preg_match(RR_ID_RE, $id) || !is_file($metaFile)) {
        rr_fail(404, 'not found');
    }
    $meta = json_decode((string)file_get_contents($metaFile), true);
    $file = $dir . '/' . basename((string)$meta['file']);
    if (!is_file($file)) {
        rr_fail(404, 'not found');
    }
    header('Content-Type: application/octet-stream');
    header('Content-Length: ' . filesize($file));
    header('Content-Disposition: attachment; filename="' . basename($file) . '"');
    header('Cache-Control: no-store');
    readfile($file);
    exit;
}

$config = rr_config();
$action = rr_param('action', 20);
$dir = rr_storage($config);

if ($action === 'list' || $action === 'download') {
    if (!rr_is_admin($config)) {
        rr_fail(403, 'forbidden');
    }
    rr_cleanup($config, $dir);
    $action === 'list' ? rr_list($dir) : rr_download($dir);
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    rr_fail(405, 'POST only');
}
$reviewer = rr_reviewer($config, rr_param('key', 200));
if ($reviewer === null) {
    rr_fail(403, 'invalid review key');
}

if ($action === 'check') {
    rr_reply(200, ['ok' => true, 'name' => $reviewer]);
} elseif ($action === 'init') {
    rr_cleanup($config, $dir);
    rr_init($config, $dir, $reviewer);
} elseif ($action === 'chunk') {
    rr_chunk($config, $dir);
} elseif ($action === 'finish') {
    rr_finish($dir);
}
rr_fail(400, 'unknown action');
