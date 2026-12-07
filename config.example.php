<?php

/**
 * Site Review Recorder — config.
 *
 * Copy to `config.php` next to upload.php (or anywhere and point the
 * REVIEW_RECORDER_CONFIG environment variable at it). Never commit real keys.
 * Generate a key: php -r "echo bin2hex(random_bytes(16)), PHP_EOL;"
 */

return [
    // Reviewer name => key. The name is written into each recording's metadata.
    // Reviewer link: https://example.com/?review=<key>
    'keys' => [
        // 'anna' => 'paste-a-random-key-here',
    ],

    // Key for listing and downloading recordings (upload.php?action=list&admin=<key>).
    'admin_key' => '',

    // Where recordings are stored. Keep it OUTSIDE the webroot.
    'storage_dir' => dirname(__DIR__) . '/review-recordings',

    // Maximum size of a single recording, bytes.
    'max_bytes' => 1024 * 1024 * 1024,

    // Upload chunk size, bytes. Must stay below PHP post_max_size / upload_max_filesize
    // and the web server's request body limit (nginx client_max_body_size).
    'chunk_bytes' => 5 * 1024 * 1024,

    // Recordings older than this are deleted automatically. 0 disables cleanup.
    'retention_days' => 30,
];
