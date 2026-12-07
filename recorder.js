/*
 * Site Review Recorder — recording controller. Runs in the recorder window
 * (recorder.html), so navigation in the site tab does not stop the recording.
 * Page widgets talk to it over BroadcastChannel 'review-recorder'.
 */
(function () {
  'use strict';

  const m = document.cookie.match(/(?:^|; )rr_key=([^;]*)/);
  const api = window.__reviewRecorder = {
    base: '',
    endpoint: 'upload.php',
    key: m ? decodeURIComponent(m[1]) : '',
    exit() { document.cookie = 'rr_key=; path=/; max-age=0'; },
  };
  api.expired = api.exit;

  const channel = new BroadcastChannel('review-recorder');
  const startPage = new URLSearchParams(location.search).get('page') || document.referrer || '';
  const state = {
    status: 'ready', // ready | recording | paused | stopped | uploading | saved | error
    mic: localStorage.getItem('rr_mic') !== '0',
    elapsed: 0, // ms recorded before `since`
    since: 0, // timestamp of the current running segment, 0 when not running
    progress: 0,
    message: '',
  };
  let display = null;
  let micStream = null;
  let audioCtx = null;
  let gain = null;
  let recorder = null;
  let parts = [];
  let blob = null;
  let pages = [];
  // Another recorder window is already busy: this idle one stays silent and closes,
  // otherwise page widgets get two alternating states and the panel blinks.
  let yielded = false;
  let announced = false;

  function publish() {
    if (!yielded && announced) channel.postMessage({ type: 'state', state });
    if (window.ReviewRecorderWidget) window.ReviewRecorderWidget.render(state);
  }

  function set(patch) {
    Object.assign(state, patch);
    publish();
  }

  function elapsedNow() {
    return state.elapsed + (state.since ? Date.now() - state.since : 0);
  }

  function pickMime() {
    const types = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    return types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  }

  async function attachMic() {
    if (micStream || !audioCtx) return;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      audioCtx.createMediaStreamSource(micStream).connect(gain);
    } catch (e) {
      set({ mic: false, message: 'Нет доступа к микрофону — запись идёт без голоса' });
    }
  }

  function releaseMedia() {
    [display, micStream].forEach((s) => s && s.getTracks().forEach((t) => t.stop()));
    display = micStream = null;
    if (audioCtx) audioCtx.close();
    audioCtx = gain = null;
  }

  const controller = {
    async start() {
      if (state.status !== 'ready' && state.status !== 'saved') return;
      try {
        display = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 24, max: 30 } },
          audio: false,
          selfBrowserSurface: 'exclude',
          surfaceSwitching: 'include',
        });
      } catch (e) {
        set({ status: 'ready', message: 'Запись не началась: вкладка не выбрана' });
        return;
      }
      // Audio always goes through a gain node: the mic can be muted, unmuted or
      // granted later without restarting MediaRecorder.
      audioCtx = new AudioContext();
      gain = audioCtx.createGain();
      gain.gain.value = state.mic ? 1 : 0;
      const dest = audioCtx.createMediaStreamDestination();
      gain.connect(dest);
      if (state.mic) await attachMic();
      const stream = new MediaStream([...display.getVideoTracks(), ...dest.stream.getAudioTracks()]);
      const mimeType = pickMime();
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2500000 });
      parts = [];
      blob = null;
      pages = startPage ? [{ t: 0, url: startPage }] : [];
      recorder.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
      recorder.onstop = () => {
        blob = new Blob(parts, { type: (recorder.mimeType || mimeType || 'video/webm').split(';')[0] });
        releaseMedia();
        set({ status: 'stopped', elapsed: elapsedNow(), since: 0 });
      };
      display.getVideoTracks()[0].addEventListener('ended', () => controller.stop());
      recorder.start(1000);
      set({ status: 'recording', elapsed: 0, since: Date.now(), progress: 0, message: '' });
    },
    pause() {
      if (state.status !== 'recording') return;
      recorder.pause();
      set({ status: 'paused', elapsed: elapsedNow(), since: 0 });
    },
    resume() {
      if (state.status !== 'paused') return;
      recorder.resume();
      set({ status: 'recording', since: Date.now() });
    },
    stop() {
      if (!recorder || recorder.state === 'inactive') return;
      state.elapsed = elapsedNow();
      state.since = 0;
      recorder.stop();
    },
    async mic(on) {
      localStorage.setItem('rr_mic', on ? '1' : '0');
      set({ mic: !!on, message: '' });
      if (gain) gain.gain.value = on ? 1 : 0;
      if (on) await attachMic();
    },
    page(url) {
      if ((state.status === 'recording' || state.status === 'paused') && url) {
        const last = pages[pages.length - 1];
        if (!last || last.url !== url) pages.push({ t: Math.round(elapsedNow() / 1000), url });
      }
    },
    async save(comment) {
      if (!blob || (state.status !== 'stopped' && state.status !== 'error')) return;
      set({ status: 'uploading', progress: 0, message: '' });
      try {
        await window.ReviewRecorderUpload(api.endpoint, api.key, blob, {
          source: 'screen', page: startPage, pages, comment, duration: state.elapsed / 1000,
        }, (p) => set({ progress: p }));
        blob = null;
        set({ status: 'saved', message: '' });
      } catch (e) {
        if (e.status === 403) api.expired();
        set({ status: 'error', message: 'Не удалось сохранить: ' + e.message });
      }
    },
    discard() {
      blob = null;
      set({ status: 'ready', elapsed: 0, since: 0, progress: 0, message: '' });
    },
    reset() {
      if (state.status === 'saved') set({ status: 'ready', elapsed: 0, progress: 0, message: '' });
    },
  };
  window.__rrController = controller;

  channel.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.type === 'state' && msg.state && msg.state.status !== 'ready' && state.status === 'ready') {
      yielded = true;
      window.close();
    }
    if (yielded) return;
    if (msg.type === 'hello') publish();
    if (msg.type === 'cmd' && typeof controller[msg.cmd] === 'function') controller[msg.cmd](msg.arg);
  };
  setInterval(publish, 1000);

  window.addEventListener('beforeunload', (e) => {
    if (['recording', 'paused', 'stopped', 'uploading', 'error'].includes(state.status)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  window.addEventListener('pagehide', () => { if (!yielded) channel.postMessage({ type: 'closed' }); });

  document.addEventListener('DOMContentLoaded', () => {
    window.ReviewRecorderWidget.mount('window');
    // Ask a possibly running recorder window to answer before announcing ourselves.
    channel.postMessage({ type: 'hello' });
    setTimeout(() => { announced = true; publish(); }, 300);
  });
})();
