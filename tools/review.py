#!/usr/bin/env python3
"""Разбор записей приёмки: список, скачивание, расшифровка речи и кадры по времени.

  review.py list  --url <адрес upload.php>
  review.py fetch --url <адрес upload.php> --out <каталог> [--host stage.example.com] [id ...]
  review.py parse <запись.json | видео> [--model large-v3-turbo] [--every 0]

Доступ — только из окружения: REVIEW_ADMIN_KEY; за basic auth ещё HTTP_USER и HTTP_PASS.
parse работает локально: нужны ffmpeg и пакет faster-whisper. Запись никуда не отправляется,
из сети один раз скачивается сама модель.
"""
import argparse
import base64
import json
import os
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import wave
from pathlib import Path


def request(url, params):
    key = os.environ.get('REVIEW_ADMIN_KEY')
    if not key:
        sys.exit('Нет REVIEW_ADMIN_KEY в окружении')
    req = urllib.request.Request(url + '?' + urllib.parse.urlencode(params), headers={'X-Review-Admin': key})
    if os.environ.get('HTTP_USER'):
        pair = f"{os.environ['HTTP_USER']}:{os.environ.get('HTTP_PASS', '')}"
        req.add_header('Authorization', 'Basic ' + base64.b64encode(pair.encode()).decode())
    try:
        return urllib.request.urlopen(req, timeout=60)
    except urllib.error.HTTPError as e:
        hint = {401: 'проверьте HTTP_USER / HTTP_PASS', 403: 'неверный REVIEW_ADMIN_KEY'}.get(e.code, 'проверьте --url')
        sys.exit(f'HTTP {e.code}: {hint}')


def items(args):
    with request(args.url, {'action': 'list'}) as r:
        found = json.load(r)['items']
    if args.host:
        found = [i for i in found if urllib.parse.urlsplit(i['page']).hostname == args.host]
    return found


def clock(sec):
    return f'{int(sec) // 60:02d}:{int(sec) % 60:02d}'


def cmd_list(args):
    for i in items(args):
        print(i['id'], clock(i['duration_sec'] or 0), i['page'], '|', i['comment'] or '—')


def cmd_fetch(args):
    found = items(args)
    missing = set(args.ids) - {i['id'] for i in found}
    if missing:
        sys.exit('Нет таких записей: ' + ', '.join(sorted(missing)))
    out = Path(args.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)
    for i in found:
        if args.ids and i['id'] not in args.ids:
            continue
        video = out / Path(i['file']).name
        if not (video.exists() and video.stat().st_size == i['size']):
            with request(args.url, {'action': 'download', 'id': i['id']}) as r, open(video, 'wb') as f:
                shutil.copyfileobj(r, f)
            if video.stat().st_size != i['size']:
                sys.exit(f"{video}: размер {video.stat().st_size}, ожидался {i['size']}")
        meta = out / (i['id'] + '.json')
        meta.write_text(json.dumps(i, ensure_ascii=False, indent=2))
        print(meta)


def page_at(pages, t):
    """Страница, открытая на секунде t (таймлайн из JSON записи)."""
    url = ''
    for p in pages:
        if p['t'] <= t:
            url = p['url']
    return url or (pages[0]['url'] if pages else '')


def speech(wav, model):
    try:
        import numpy
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit('Нет faster-whisper: python3 -m venv venv && venv/bin/pip install faster-whisper')
    threads = max(1, (os.cpu_count() or 2) // 2)
    engine = WhisperModel(model, device='cpu', compute_type='int8', cpu_threads=threads,
                          download_root=os.environ.get('REVIEW_MODELS'))
    # Без связи с прошлым текстом модель не зацикливается на паузах
    # Готовый массив 16 кГц вместо файла: не зависим от версии PyAV внутри faster-whisper
    with wave.open(str(wav)) as f:
        audio = numpy.frombuffer(f.readframes(f.getnframes()), numpy.int16).astype(numpy.float32) / 32768
    segments, _ = engine.transcribe(audio, language='ru', vad_filter=True,
                                    condition_on_previous_text=False, word_timestamps=True)
    return phrases([w for s in segments for w in s.words])


def phrases(words):
    """Режет речь на короткие фразы: модель склеивает и полминуты в один кусок, а кадр нужен на каждое замечание."""
    found = []
    for w in words:
        last = found[-1] if found else None
        if (not last or last['text'].endswith(('.', '?', '!')) or w.start - last['end'] > 1
                or (last['end'] - last['start'] > 6 and last['text'].endswith(',')) or last['end'] - last['start'] > 12):
            found.append({'start': w.start, 'end': w.end, 'text': w.word.strip()})
        else:
            last['text'] += w.word
            last['end'] = w.end
    return found


def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-v', 'fatal', '-y', *map(str, args)], check=True)


def cmd_parse(args):
    src = Path(args.record).expanduser()
    meta = json.loads(src.read_text()) if src.suffix == '.json' else {'file': src.name, 'pages': []}
    video = src.parent / Path(meta['file']).name
    out = src.parent / (video.stem + '-разбор')
    if out.exists():
        shutil.rmtree(out)
    out.mkdir()
    # У webm из браузера нет длительности и индекса: пересборка нужна, чтобы искать кадр по времени
    work = out / 'video.mkv'
    ffmpeg('-i', video, '-c', 'copy', work)
    ffmpeg('-i', work, '-vn', '-ar', 16000, '-ac', 1, out / 'voice.wav')
    pages = meta.get('pages') or []
    found = speech(out / 'voice.wav', args.model)
    marks = [(s['start'], s['end'], s['text']) for s in found]
    marks += [(p['t'], p['t'], '(открыта страница)') for p in pages]
    if args.every:
        marks += [(t, t, '(кадр)') for t in range(0, int(meta.get('duration_sec') or 0), args.every)]
    lines = [f'# Запись {video.stem}', '', f"Комментарий: {meta.get('comment') or '—'}", '',
             '| Время | Кадр | Страница | Речь |', '|---|---|---|---|']
    for start, end, text in sorted(marks):
        # Переход виден не сразу: страница ещё грузится
        at = (start + end) / 2 if end > start else start + 1
        name = f"{clock(at).replace(':', '-')}.jpg"
        if not (out / name).exists():
            ffmpeg('-ss', f'{at:.2f}', '-i', work, '-frames:v', 1, '-q:v', 3, out / name)
        shot = name if (out / name).exists() else '—'
        lines.append(f'| {clock(start)} | {shot} | {page_at(pages, start)} | {text.replace("|", "/")} |')
    work.unlink()
    (out / 'разбор.md').write_text('\n'.join(lines) + '\n')
    print(out / 'разбор.md')


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(required=True)
    for name, fn in (('list', cmd_list), ('fetch', cmd_fetch)):
        s = sub.add_parser(name)
        s.add_argument('--url', required=True)
        s.add_argument('--host', help='только записи, начатые на этом домене')
        s.set_defaults(fn=fn)
    s.add_argument('--out', required=True)
    s.add_argument('ids', nargs='*')
    s = sub.add_parser('parse')
    s.add_argument('record')
    s.add_argument('--model', default='large-v3-turbo')
    s.add_argument('--every', type=int, default=0, help='дополнительно кадр каждые N секунд')
    s.set_defaults(fn=cmd_parse)
    args = p.parse_args()
    args.fn(args)


if __name__ == '__main__':
    main()
