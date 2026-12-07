# Site Review Recorder

Screen and voice recording widget for people who review a site before release. A reviewer
opens the site with a personal link, records the screen with comments spoken aloud and
the recording lands on the same server. Visitors without the link see nothing.

Plain PHP 7.4+ and vanilla JS. No build step, no dependencies, no engine lock-in.

## Install in 3 steps

1. **Copy the files** into any public directory of the site, e.g. `/review-recorder/`
   (`review.js`, `widget.js`, `widget.css`, `uploader.js`, `recorder.html`, `recorder.js`,
   `upload.php`).
2. **Configure.** Copy `config.example.php` to `config.php` next to `upload.php` (or put it
   anywhere and set the `REVIEW_RECORDER_CONFIG` env variable for PHP). Add reviewer keys,
   the admin key and `storage_dir` **outside the webroot**, writable by the PHP user.
3. **Include one line** on every page, before `</body>` or in `<head>`:

   ```html
   <script src="/review-recorder/review.js" defer></script>
   ```

Reviewer link: `https://example.com/?review=<key>`. The key is checked once, stored in a
cookie for 30 days and removed from the address bar. `?review=off` or the panel menu
«Выйти из режима приёмки» leaves review mode.

## How it works

- Without the cookie `review.js` exits immediately: no DOM, no requests.
- «Записать экран» opens a small recorder window on the same domain. The reviewer picks
  the site tab there; recording runs in that window, so navigating the site does not stop it.
  The floating panel on every page mirrors the state and controls the recorder over
  `BroadcastChannel`: pause, resume, stop, voice on/off (also before the start).
- Voice goes through a Web Audio gain node, so the mic can be muted, unmuted or granted
  mid-recording without restarting it.
- After stop: optional comment or task link, «Сохранить», chunked upload with progress.
  Pages visited during the recording are saved with time offsets.
- Phones and tablets cannot capture the screen from a web page: the panel offers to record
  with the built-in screen recorder and upload the file. Desktop has the same option in the menu.

## Storage and access

Each recording is `<storage_dir>/<id>.<ext>` plus `<id>.json` with date, reviewer, start page,
visited pages, comment, duration, size, user agent. Recordings older than `retention_days`
are deleted automatically (checked at most hourly on upload and list).

For the analyst (admin key in the `admin` parameter or `X-Review-Admin` header):

```
GET upload.php?action=list&admin=<key>               # JSON with metadata of all recordings
GET upload.php?action=download&id=<id>&admin=<key>   # the video file
```

If storage has to stay inside the webroot, deny it in the web server. Apache is covered by the
`.htaccess` the endpoint writes into the storage directory; nginx needs a rule:

```nginx
location ^~ /review-recorder/storage/ { deny all; }
```

Chunk size (`chunk_bytes`, 5 MB by default) must fit PHP `upload_max_filesize` /
`post_max_size` and nginx `client_max_body_size`. Requires the `mbstring` extension.

## Browser support

| Browser | Screen recording | Notes |
|---|---|---|
| Chrome, Edge, Opera, Yandex (desktop) | yes | full support, tab audio is not recorded |
| Firefox (desktop) | yes | no tab picker: choose the window or screen |
| Safari 15.4+ (macOS) | partly | records the screen or window; MP4 output |
| iOS, Android | no | upload a file from the built-in screen recorder |

The page must be served over HTTPS (or localhost). If the site sends `Permissions-Policy`,
it must allow `display-capture` and `microphone` for `self`; a `Content-Security-Policy`
must allow scripts, styles and `connect-src` for the recorder directory.
