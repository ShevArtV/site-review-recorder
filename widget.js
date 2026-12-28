/*
 * Site Review Recorder — widget UI (Shadow DOM). mount('page') renders the
 * floating panel on site pages, mount('window') renders the recorder window.
 */
(function () {
  'use strict';

  const api = window.__reviewRecorder;
  const I = {
    rec: '<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>',
    pause: '<path d="M9 6v12M15 6v12"/>',
    play: '<path d="M8 5.5v13l10-6.5z" fill="currentColor"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    micOff: '<path d="M15 9.5V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.6 2.5M5.5 11a6.5 6.5 0 0 0 10.3 5.3M18.5 11c0 .8-.1 1.5-.4 2.2M12 17.5V21M4 4l16 16"/>',
    upload: '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    min: '<path d="M6 12h12"/>',
    more: '<circle cx="6" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="18" cy="12" r="1.2" fill="currentColor"/>',
    window: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M3.5 9h17"/>',
  };
  const icon = (name) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + I[name] + '</svg>';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const fmt = (ms) => {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return (h ? h + ':' : '') + mm + ':' + ss;
  };
  const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia && window.MediaRecorder)
    && !(matchMedia('(pointer: coarse)').matches && !matchMedia('(hover: hover)').matches);

  let mode = 'page';
  let root = null;
  let shadow = null;
  let host = null;
  let channel = null;
  let state = { status: 'none', mic: localStorage.getItem('rr_mic') !== '0' };
  let lastSeen = 0;
  let view = canRecord ? 'rec' : 'file'; // rec | file
  let collapsed = false;
  let menuOpen = false;
  let comment = '';
  let file = { status: 'idle', progress: 0, message: '' };

  function send(cmd, arg) {
    if (mode === 'window') window.__rrController[cmd](arg);
    else channel.postMessage({ type: 'cmd', cmd, arg });
  }

  const RECORDER_NAME = 'review-recorder';
  const RECORDER_FEATURES = 'popup,width=340,height=180';
  const recorderUrl = () => api.base + 'recorder.html?page=' + encodeURIComponent(location.href);

  function openRecorder() {
    window.open(recorderUrl(), RECORDER_NAME, RECORDER_FEATURES);
  }

  // Bring the already open recorder window to front; reopen it only if it is gone.
  function focusRecorder() {
    const w = window.open('', RECORDER_NAME, RECORDER_FEATURES);
    if (!w) return;
    let blank = false;
    try { blank = w.location.href === 'about:blank'; } catch (e) { /* cross-origin: real window */ }
    if (blank) w.location.href = recorderUrl();
    else w.focus();
  }

  // Recorder window: fit its height to the content of the current state.
  function fitWindow() {
    if (mode !== 'window' || !root) return;
    const diff = Math.ceil(root.getBoundingClientRect().height) - window.innerHeight;
    if (diff) { try { window.resizeBy(0, diff); } catch (e) { /* not resizable */ } }
  }

  function btn(action, label, iconName, cls, extra) {
    return '<button type="button" class="' + (cls || '') + '" data-a="' + action + '"' + (extra || '')
      + ' aria-label="' + esc(label) + '" title="' + esc(label) + '">' + (iconName ? icon(iconName) : '')
      + (cls && cls.indexOf('text') !== -1 ? '<span>' + esc(label) + '</span>' : '') + '</button>';
  }

  function micBtn() {
    return btn('mic', state.mic ? 'Голос записывается — выключить' : 'Голос выключен — включить',
      state.mic ? 'mic' : 'micOff', 'icon toggle' + (state.mic ? ' on' : ''), ' aria-pressed="' + state.mic + '"');
  }

  function progress(p) {
    const pct = Math.round(p * 100);
    return '<div class="bar" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100">'
      + '<i style="width:' + pct + '%"></i></div><p class="note">Загрузка… ' + pct + '%</p>';
  }

  // Update the progress bar in place (full render recreates the panel and restarts its animation).
  function updateProgress(p) {
    const bar = root && root.querySelector('.bar');
    if (!bar) return false;
    const pct = Math.round(p * 100);
    bar.setAttribute('aria-valuenow', pct);
    bar.firstElementChild.style.width = pct + '%';
    bar.nextElementSibling.textContent = 'Загрузка… ' + pct + '%';
    return true;
  }

  function commentField() {
    return '<label class="field"><span>Комментарий или ссылка на задачу</span>'
      + '<textarea rows="2" data-f="comment" placeholder="Необязательно">' + esc(comment) + '</textarea></label>';
  }

  function recBody() {
    const s = state.status;
    const msg = state.message ? '<p class="note warn">' + esc(state.message) + '</p>' : '';
    if (s === 'none') {
      return '<div class="row">' + btn('open', 'Записать экран', 'rec', 'text primary') + micBtn() + '</div>'
        + '<p class="note">Откроется окно записи — в нём выберите эту вкладку. Запись не прервётся при переходах по страницам.</p>';
    }
    if (s === 'ready') {
      const main = mode === 'window'
        ? btn('start', 'Выбрать вкладку и начать', 'rec', 'text primary')
        : btn('focus', 'Перейти к окну записи', 'window', 'text');
      const hint = mode === 'window'
        ? 'В списке выберите вкладку сайта. Это окно можно свернуть — запись продолжится при переходах по страницам.'
        : 'Нажмите в окне записи «Выбрать вкладку и начать».';
      return '<div class="row">' + main + micBtn() + '</div><p class="note">' + hint + '</p>' + msg;
    }
    if (s === 'recording' || s === 'paused') {
      return '<div class="row live"><span class="dot' + (s === 'paused' ? ' paused' : '') + '"></span>'
        + '<span class="timer" data-timer>' + fmt(state.elapsed) + '</span>'
        + (s === 'recording' ? btn('pause', 'Пауза', 'pause', 'icon') : btn('resume', 'Продолжить', 'play', 'icon'))
        + micBtn() + btn('stop', 'Остановить', 'stop', 'icon stop') + '</div>' + msg
        + (mode === 'window' ? '<p class="note">Окно можно свернуть: управлять записью удобно и с панели на сайте.</p>' : '');
    }
    if (s === 'stopped' || s === 'error') {
      return '<p class="note">Запись ' + fmt(state.elapsed) + ' готова к отправке.</p>' + commentField()
        + '<div class="row">' + btn('save', s === 'error' ? 'Повторить отправку' : 'Сохранить', 'upload', 'text primary')
        + btn('discard', 'Удалить', '', 'text ghost') + '</div>' + msg;
    }
    if (s === 'uploading') return progress(state.progress || 0);
    if (s === 'saved') {
      return '<p class="done">' + icon('check') + 'Запись сохранена. Спасибо!</p>'
        + '<div class="row">' + btn('reset', 'Новая запись', 'rec', 'text') + '</div>';
    }
    return '';
  }

  function fileBody() {
    const hint = canRecord ? 'Загрузите готовое видео с экрана.'
      : 'На телефоне запишите экран встроенной записью экрана и загрузите файл сюда.';
    if (file.status === 'uploading') return progress(file.progress);
    if (file.status === 'saved') {
      return '<p class="done">' + icon('check') + 'Файл сохранён. Спасибо!</p>'
        + '<div class="row">' + btn('file-again', 'Загрузить ещё', 'upload', 'text') + '</div>';
    }
    return '<p class="note">' + hint + '</p>'
      + '<label class="pick"><input type="file" accept="video/*" data-f="file">' + icon('upload')
      + '<span data-fname>' + (file.blob ? esc(file.blob.name) : 'Выбрать видео') + '</span></label>'
      + commentField()
      + '<div class="row">' + btn('file-send', 'Отправить', 'upload', 'text primary', file.blob ? '' : ' disabled')
      + (canRecord ? btn('to-rec', 'Назад', '', 'text ghost') : '') + '</div>'
      + (file.message ? '<p class="note warn">' + esc(file.message) + '</p>' : '');
  }

  function chip() {
    const map = { recording: ['Идёт запись', 'live'], paused: ['Пауза', ''], uploading: ['Загрузка', ''], saved: ['Сохранено', 'ok'] };
    const c = map[state.status];
    return c ? '<span class="chip ' + c[1] + '">' + c[0] + '</span>' : '';
  }

  function render() {
    if (!root) return;
    const active = shadow && shadow.activeElement;
    const keep = active && active.dataset && active.dataset.f === 'comment';
    if (collapsed && mode === 'page') {
      const live = state.status === 'recording' || state.status === 'paused';
      root.innerHTML = '<button type="button" class="fab' + (live ? ' live' : '') + '" data-a="expand" aria-label="Открыть панель приёмки">'
        + (live ? '<span class="dot' + (state.status === 'paused' ? ' paused' : '') + '"></span><span class="timer" data-timer>' + fmt(state.elapsed) + '</span>' : icon('rec'))
        + '</button>';
      tick();
      return;
    }
    const shown = !!root.querySelector('.panel');
    root.innerHTML = '<section class="panel ' + mode + (shown ? ' still' : '') + '" aria-label="Запись для приёмки">'
      + '<header><strong>Приёмка</strong>' + chip()
      + (mode === 'page' ? btn('menu', 'Ещё', 'more', 'icon small', ' aria-expanded="' + menuOpen + '"') + btn('collapse', 'Свернуть', 'min', 'icon small') : '')
      + '</header>'
      + (menuOpen ? '<nav class="menu">'
        + (canRecord ? '<button type="button" data-a="' + (view === 'file' ? 'to-rec' : 'to-file') + '">' + (view === 'file' ? 'Запись экрана' : 'Загрузить видеофайл') + '</button>' : '')
        + '<button type="button" data-a="exit">Выйти из режима приёмки</button></nav>' : '')
      + '<div class="body">' + (view === 'file' && mode === 'page' ? fileBody() : recBody()) + '</div></section>';
    if (keep) {
      const ta = root.querySelector('[data-f="comment"]');
      if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
    }
    fitWindow();
    tick();
  }

  function tick() {
    const el = root && root.querySelector('[data-timer]');
    if (el && state.status === 'recording') el.textContent = fmt(state.elapsed + (Date.now() - state.since));
  }

  async function sendFile() {
    file.status = 'uploading';
    file.progress = 0;
    render();
    try {
      await window.ReviewRecorderUpload(api.endpoint, api.key, file.blob, {
        source: 'file', page: location.href, comment, name: file.blob.name,
      }, (p) => { file.progress = p; if (view === 'file') updateProgress(p) || render(); });
      file = { status: 'saved', progress: 1, message: '' };
      comment = '';
    } catch (e) {
      if (e.status === 403) api.expired();
      file.status = 'idle';
      file.message = e.status === 413 ? 'Файл слишком большой' : e.status === 415 ? 'Это не видеофайл' : 'Не удалось отправить: ' + e.message;
    }
    render();
  }

  const actions = {
    open: openRecorder,
    focus: focusRecorder,
    start: () => send('start'),
    pause: () => send('pause'),
    resume: () => send('resume'),
    stop: () => send('stop'),
    mic: () => { state.mic = !state.mic; localStorage.setItem('rr_mic', state.mic ? '1' : '0'); send('mic', state.mic); render(); },
    save: () => { send('save', comment); comment = ''; },
    discard: () => { if (confirm('Удалить запись без отправки?')) send('discard'); },
    reset: () => send('reset'),
    collapse: () => { collapsed = true; menuOpen = false; sessionStorage.setItem('rr_collapsed', '1'); render(); },
    expand: () => { collapsed = false; sessionStorage.removeItem('rr_collapsed'); render(); },
    menu: () => { menuOpen = !menuOpen; render(); },
    'to-file': () => { view = 'file'; menuOpen = false; render(); },
    'to-rec': () => { view = 'rec'; menuOpen = false; render(); },
    'file-send': sendFile,
    'file-again': () => { file = { status: 'idle', progress: 0, message: '' }; render(); },
    exit: () => {
      const live = ['recording', 'paused', 'stopped', 'uploading'].includes(state.status);
      if (live && !confirm('Запись не сохранена. Всё равно выйти?')) return;
      api.exit();
      host.remove();
      root = null;
    },
  };

  function onClick(e) {
    const el = e.target.closest('[data-a]');
    if (el && !el.disabled && actions[el.dataset.a]) actions[el.dataset.a]();
  }

  function onInput(e) {
    const f = e.target.dataset.f;
    if (f === 'comment') comment = e.target.value;
    if (f === 'file') {
      file.blob = e.target.files[0] || null;
      file.message = '';
      render();
    }
  }

  function corner(position) {
    const y = /^top-/.test(position) ? 'top' : 'bottom';
    const x = /-left$/.test(position) ? 'left' : 'right';
    return x + ':16px;' + y + ':16px;';
  }

  window.ReviewRecorderWidget = {
    mount(m) {
      mode = m;
      host = document.createElement('div');
      host.setAttribute('data-review-recorder', '');
      host.style.cssText = mode === 'page'
        ? 'all:initial;position:fixed;z-index:2147483000;' + corner(api.position)
        : 'all:initial;display:block;';
      host.style.visibility = 'hidden';
      shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('link');
      style.rel = 'stylesheet';
      style.href = api.base + 'widget.css';
      style.onload = style.onerror = () => { host.style.visibility = ''; fitWindow(); };
      shadow.appendChild(style);
      const box = document.createElement('div');
      shadow.appendChild(box);
      root = box;
      box.addEventListener('click', onClick);
      box.addEventListener('input', onInput);
      box.addEventListener('change', onInput);
      document.body.appendChild(host);
      collapsed = mode === 'page' && sessionStorage.getItem('rr_collapsed') === '1';
      if (mode === 'page') {
        channel = new BroadcastChannel('review-recorder');
        channel.onmessage = (e) => {
          const msg = e.data || {};
          if (msg.type === 'state') { lastSeen = Date.now(); this.render(msg.state); }
          if (msg.type === 'closed') { lastSeen = 0; this.render({ status: 'none' }); }
        };
        channel.postMessage({ type: 'hello' });
        channel.postMessage({ type: 'cmd', cmd: 'page', arg: location.href });
        setInterval(() => {
          if (lastSeen && Date.now() - lastSeen > 3000) { lastSeen = 0; this.render({ status: 'none' }); }
        }, 1000);
      }
      setInterval(tick, 500);
      render();
    },
    render(next) {
      const key = () => state.status + '|' + state.mic + '|' + state.message;
      const pct = () => Math.round((state.progress || 0) * 100);
      const prev = key();
      const prevPct = pct();
      state = Object.assign({ mic: state.mic }, next);
      if (prev !== key()) render();
      else if (pct() !== prevPct && state.status === 'uploading' && !(mode === 'page' && view === 'file')) {
        updateProgress(state.progress) || render();
      }
    },
  };
})();
