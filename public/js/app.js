// JagaKerja Takaful: progressive enhancement. Every page works without this file.
(function () {
  'use strict';
  var S = {};
  try { S = JSON.parse(document.getElementById('jk-strings').textContent || '{}'); } catch (e) { S = {}; }
  var CSRF = document.body.getAttribute('data-csrf') || '';
  var LANG = document.body.getAttribute('data-lang') || 'en';
  function t(key, params) {
    var s = S[key] || key;
    if (params) Object.keys(params).forEach(function (k) { s = s.split('{' + k + '}').join(String(params[k])); });
    return s;
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  // ---- Mobile menu ----
  $all('.menu-toggle').forEach(function (d) {
    var header = d.closest('[data-header]');
    d.addEventListener('toggle', function () { header.classList.toggle('menu-open', d.open); });
  });

  // ---- Focus: move to the new heading after a step, or to the error summary ----
  var summary = $('[data-error-summary]');
  if (summary) { summary.focus(); }
  else if (document.body.hasAttribute('data-focus-heading')) {
    var h1 = $('main h1');
    if (h1) { if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: false }); }
  }
  // Jump links to fields (e.g. from readiness list) focus the field itself
  function focusHash() {
    if (!location.hash || location.hash.length < 2) return;
    var el = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (!el) return;
    var target = el.matches('input,select,textarea,fieldset,section,[tabindex]') ? el : el.querySelector('input,select,textarea');
    if (target && target.focus) { if (target.tagName === 'FIELDSET' || target.tagName === 'SECTION') target.setAttribute('tabindex', '-1'); target.focus(); }
  }
  window.addEventListener('hashchange', focusHash);
  if (!summary && !document.body.hasAttribute('data-focus-heading')) focusHash();

  // ---- Forms: offline guard and double-submit protection ----
  function showOffline(form) {
    var box = form.querySelector('.offline-msg');
    if (!box) {
      box = document.createElement('div');
      box.className = 'flash flash-error offline-msg';
      box.setAttribute('role', 'alert');
      form.insertBefore(box, form.firstChild);
    }
    box.textContent = t('common.offline');
  }
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() === 'get') return;
    if (form.hasAttribute('data-upload-form')) return; // handled by uploader
    if (navigator.onLine === false) { e.preventDefault(); showOffline(form); return; }
    if (form.dataset.submitting === '1') { e.preventDefault(); return; }
    form.dataset.submitting = '1';
    setTimeout(function () { form.dataset.submitting = ''; }, 8000);
  }, true);
  window.addEventListener('pageshow', function () { $all('form').forEach(function (f) { f.dataset.submitting = ''; }); });

  // ---- FAQ live search ----
  var faqSearch = $('[data-faq-search]');
  if (faqSearch) {
    faqSearch.addEventListener('input', function () {
      var q = faqSearch.value.trim().toLowerCase();
      var shown = 0;
      $all('[data-faq-text]').forEach(function (d) {
        var match = !q || d.getAttribute('data-faq-text').indexOf(q) !== -1;
        d.hidden = !match; if (match) shown++;
      });
      var empty = $('[data-faq-empty]');
      if (empty) { empty.hidden = shown > 0; empty.textContent = empty.textContent.replace(/"[^"]*"/, '"' + faqSearch.value + '"'); }
    });
  }

  // ---- RM6 split: animate once when visible ----
  if ('IntersectionObserver' in window && !document.body.classList.contains('low-data')) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('animate'); io.unobserve(en.target); } });
    }, { threshold: 0.4 });
    $all('[data-split]').forEach(function (el) { io.observe(el); });
  }

  // ---- Read aloud (optional; uses the browser's own text-to-speech) ----
  var play = $('[data-tts-play]'), stop = $('[data-tts-stop]'), fallback = $('[data-tts-fallback]');
  if (play) {
    if ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
      play.hidden = false;
      play.addEventListener('click', function () {
        window.speechSynthesis.cancel();
        var main = $('main');
        var clone = main.cloneNode(true);
        $all('.assist-bar, script, .visually-hidden, [aria-hidden="true"], form input[type=hidden]', clone).forEach(function (n) { n.remove(); });
        var text = clone.innerText || clone.textContent || '';
        var u = new SpeechSynthesisUtterance(text.replace(/\s+/g, ' ').trim().slice(0, 6000));
        u.lang = LANG === 'ms' ? 'ms-MY' : 'en-GB';
        var voices = window.speechSynthesis.getVoices();
        var v = voices.filter(function (x) { return x.lang && x.lang.toLowerCase().indexOf(LANG === 'ms' ? 'ms' : 'en') === 0; })[0];
        if (v) u.voice = v;
        u.onend = function () { stop.hidden = true; play.hidden = false; };
        u.onerror = function () { stop.hidden = true; play.hidden = false; };
        window.speechSynthesis.speak(u);
        play.hidden = true; stop.hidden = false; stop.focus();
      });
      stop.addEventListener('click', function () { window.speechSynthesis.cancel(); stop.hidden = true; play.hidden = false; play.focus(); });
    } else if (fallback) {
      fallback.hidden = false;
    }
  }

  // ---- Claim timeline: highlight entries added since the last visit ----
  $all('[data-timeline]').forEach(function (ol) {
    var key = 'jk-seen-' + ol.getAttribute('data-timeline');
    var last = Number(ol.getAttribute('data-last-event') || 0);
    var seen = 0;
    try { seen = Number(localStorage.getItem(key) || 0); } catch (e) { seen = last; }
    if (seen && last > seen) {
      $all('li[data-event-id]', ol).forEach(function (li) { if (Number(li.getAttribute('data-event-id')) > seen) li.classList.add('is-new'); });
    }
    try { localStorage.setItem(key, String(last)); } catch (e) { /* private mode */ }
  });

  // ---- Claim draft autosave ----
  var claimForm = $('form[data-autosave]');
  if (claimForm && window.fetch) {
    var url = claimForm.getAttribute('data-autosave');
    var statusEl = $('[data-save-status]');
    var failedEl = $('[data-save-failed]');
    var unsavedEl = $('[data-unsaved]');
    var dirty = {};       // field name -> true while not saved
    var inflight = null;  // snapshot being saved
    var timer = null;
    var LABELS = {
      child_id: t('cf.child_label'), hospital_name: t('cf.hospital_name'), hospital_type: t('cf.hospital_type'), admission_date: t('cf.admission'),
      discharge_date: t('cf.discharge'), admission_kind: t('cf.kind'), circumstances: t('cf.circumstances'), work_impact: t('cf.work_impact'), declaration: t('cf.sec.decl'),
    };
    function setStatus(state, text) { statusEl.setAttribute('data-state', state); statusEl.textContent = text; }
    function fieldValue(name) {
      var els = $all('[name="' + name + '"]').filter(function (el) { return el.form === claimForm; });
      if (!els.length) return undefined;
      var el = els[0];
      if (el.type === 'radio') { var c = els.filter(function (x) { return x.checked; })[0]; return c ? c.value : ''; }
      if (el.type === 'checkbox') return el.checked;
      return el.value;
    }
    function save() {
      clearTimeout(timer);
      var names = Object.keys(dirty);
      if (!names.length || inflight) return;
      if (navigator.onLine === false) { fail(); return; }
      var payload = {};
      names.forEach(function (n) { payload[n] = fieldValue(n); });
      inflight = payload;
      setStatus('saving', t('cf.saving'));
      fetch(url, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-CSRF-Token': CSRF }, body: JSON.stringify(payload) })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (data) {
          // Only clear fields whose value has not changed again while saving
          Object.keys(payload).forEach(function (n) { if (fieldValue(n) === payload[n]) delete dirty[n]; });
          inflight = null;
          var ready = $('[data-readiness]');
          if (ready && data.readinessHtml) { var w = document.createElement('div'); w.innerHTML = data.readinessHtml; ready.replaceWith(w.firstElementChild); }
          var nights = $('[data-nights]');
          if (nights && data.nightsHtml) { var w2 = document.createElement('div'); w2.innerHTML = data.nightsHtml; nights.replaceWith(w2.firstElementChild); }
          showFieldErrors(data.errors || {});
          failedEl.hidden = true;
          if (Object.keys(dirty).length) { setStatus('waiting', t('cf.waiting')); timer = setTimeout(save, 800); }
          else setStatus('saved', t('cf.saved_at', { time: data.savedAt || '' }));
        })
        .catch(function () { inflight = null; fail(); });
    }
    function fail() {
      setStatus('failed', t('cf.save_failed'));
      var names = Object.keys(dirty).map(function (n) { return LABELS[n] || n; });
      unsavedEl.textContent = t('cf.unsaved_fields', { fields: names.join(', ') });
      failedEl.hidden = false;
    }
    function showFieldErrors(errors) {
      $all('[data-autosave-error]').forEach(function (n) { n.remove(); });
      Object.keys(errors).forEach(function (name) {
        var wrap = $('[data-field="' + name + '"]');
        if (!wrap) return;
        var p = document.createElement('span');
        p.className = 'error-msg'; p.setAttribute('data-autosave-error', ''); p.textContent = errors[name];
        var label = wrap.querySelector('label, legend');
        if (label) label.insertAdjacentElement('afterend', p); else wrap.prepend(p);
      });
    }
    function onChange(e) {
      var el = e.target;
      if (!el.name || el.form !== claimForm || el.name === '_csrf' || el.name === 'action') return;
      dirty[el.name] = true;
      setStatus('waiting', t('cf.waiting'));
      clearTimeout(timer);
      timer = setTimeout(save, el.type === 'text' || el.tagName === 'TEXTAREA' ? 1200 : 300);
    }
    document.addEventListener('input', onChange);
    document.addEventListener('change', onChange);
    $('[data-retry]').addEventListener('click', save);
    window.addEventListener('online', function () { if (Object.keys(dirty).length) save(); });
    window.addEventListener('beforeunload', function (e) {
      if (Object.keys(dirty).length && !claimForm.dataset.submitting) { e.preventDefault(); e.returnValue = ''; }
    });
    // Plain submit (Save draft / Check my claim) sends everything; nothing is dirty after that.
    claimForm.addEventListener('submit', function () { dirty = {}; });
  }

  // ---- Document upload with camera, preview, rotate, compression, progress and retry ----
  $all('[data-uploader]').forEach(function (box) {
    var form = $('form[data-upload-form]', box);
    var inputs = $all('[data-file-input]', box);
    var preview = $('[data-preview]', box), tools = $('[data-tools]', box), progress = $('[data-progress]', box);
    var status = $('[data-status]', box), btn = $('[data-upload-btn]', box), list = $('[data-doc-list]', box);
    var url = box.getAttribute('data-url');
    var MAX = Number(box.getAttribute('data-max'));
    var current = null; // { blob, name, type, rotation, key, sourceImage }
    btn.hidden = true;

    function setMsg(text, cls) { status.textContent = text; status.className = 'up-status ' + (cls || ''); }
    function newKey() { return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2); }
    function mb(n) { return (n / 1024 / 1024).toFixed(1); }
    function reset() {
      current = null; preview.hidden = true; preview.innerHTML = ''; tools.hidden = true; btn.hidden = true; progress.hidden = true;
      inputs.forEach(function (i) { i.value = ''; });
    }
    function renderPreview() {
      preview.innerHTML = '';
      if (current.type === 'application/pdf') {
        var d = document.createElement('div'); d.className = 'pdf'; d.textContent = '📄 ' + current.name + ' (' + mb(current.blob.size) + ' MB)'; preview.appendChild(d);
        $('[data-rotate]', box).hidden = true;
      } else {
        var img = document.createElement('img'); img.alt = t('up.preview') || 'Preview'; img.src = URL.createObjectURL(current.blob); preview.appendChild(img);
        $('[data-rotate]', box).hidden = false;
      }
      preview.hidden = false; tools.hidden = false; btn.hidden = false;
    }
    // Downscale large photos to at most 2400 px on the long edge (keeps small print readable) and re-encode as JPEG.
    function processImage(file, rotation) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () {
          var maxEdge = 2400;
          var w = img.naturalWidth, h = img.naturalHeight;
          var scale = Math.min(1, maxEdge / Math.max(w, h));
          var sw = Math.round(w * scale), sh = Math.round(h * scale);
          var rot = ((rotation % 360) + 360) % 360;
          var canvas = document.createElement('canvas');
          canvas.width = rot % 180 === 0 ? sw : sh; canvas.height = rot % 180 === 0 ? sh : sw;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.translate(canvas.width / 2, canvas.height / 2); ctx.rotate(rot * Math.PI / 180);
          ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);
          canvas.toBlob(function (b) { b ? resolve(b) : reject(new Error('encode')); }, 'image/jpeg', 0.88);
        };
        img.onerror = function () { reject(new Error('decode')); };
        img.src = URL.createObjectURL(file);
      });
    }
    function choose(file) {
      if (!file) return;
      setMsg('', '');
      var type = file.type || '';
      var isPdf = type === 'application/pdf' || /\.pdf$/i.test(file.name);
      var isImg = /^image\//.test(type);
      if (!isPdf && !isImg) { setMsg(t('up.bad_type'), 'bad'); reset(); return; }
      if (isPdf) {
        if (file.size > MAX) { setMsg(t('up.too_big', { size: mb(file.size), mb: mb(MAX) }), 'bad'); reset(); return; }
        current = { blob: file, name: file.name, type: 'application/pdf', rotation: 0, key: newKey(), source: file };
        renderPreview(); btn.focus(); return;
      }
      processImage(file, 0).then(function (blob) {
        if (blob.size > MAX) { setMsg(t('up.too_big', { size: mb(blob.size), mb: mb(MAX) }), 'bad'); reset(); return; }
        var name = (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg';
        current = { blob: blob, name: name, type: 'image/jpeg', rotation: 0, key: newKey(), source: file };
        renderPreview();
        if (blob.size < file.size * 0.9) setMsg(t('up.compressed', { size: mb(blob.size) }), '');
        btn.focus();
      }).catch(function () {
        // The browser could not read this image (for example an unsupported format): send it as-is if it is small enough.
        if (file.size > MAX) { setMsg(t('up.too_big', { size: mb(file.size), mb: mb(MAX) }), 'bad'); reset(); return; }
        current = { blob: file, name: file.name, type: type, rotation: 0, key: newKey(), source: file };
        renderPreview();
      });
    }
    inputs.forEach(function (i) { i.addEventListener('change', function () { choose(i.files && i.files[0]); }); });
    $('[data-rotate]', box).addEventListener('click', function () {
      if (!current || current.type === 'application/pdf') return;
      current.rotation = (current.rotation + 90) % 360;
      processImage(current.source, current.rotation).then(function (b) { current.blob = b; current.key = newKey(); renderPreview(); });
    });
    $('[data-replace]', box).addEventListener('click', function () { inputs[0].click(); });
    $('[data-clear]', box).addEventListener('click', function () { reset(); setMsg('', ''); inputs[0].focus(); });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!current) { setMsg(t('up.none'), 'bad'); return; }
      if (navigator.onLine === false) { setMsg(t('up.failed'), 'bad'); return; }
      var fd = new FormData();
      fd.append('_csrf', CSRF);
      fd.append('upload_key', current.key); // same key on retry, so the server never stores a duplicate
      fd.append('file', current.blob, current.name);
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('Accept', 'application/json');
      progress.hidden = false; progress.value = 0; btn.disabled = true;
      xhr.upload.onprogress = function (ev) {
        if (ev.lengthComputable) { var pct = Math.round(ev.loaded / ev.total * 100); progress.value = pct; setMsg(t('up.uploading', { pct: pct }), ''); }
      };
      xhr.onload = function () {
        btn.disabled = false;
        var data = null;
        try { data = JSON.parse(xhr.responseText); } catch (err) { data = null; }
        if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) {
          var empty = $('[data-empty]', list); if (empty) empty.remove();
          if (!data.duplicate) {
            var li = document.createElement('li');
            var nm = document.createElement('span'); nm.className = 'name'; nm.textContent = data.doc.name; li.appendChild(nm);
            var a = document.createElement('a'); a.href = data.doc.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = t('up.open'); li.appendChild(a);
            var rf = document.createElement('form'); rf.method = 'post'; rf.action = data.doc.removeUrl; rf.className = 'inline-form';
            rf.innerHTML = '<input type="hidden" name="_csrf"><input type="hidden" name="return"><button class="btn btn-small btn-quiet"></button>';
            rf.querySelector('[name=_csrf]').value = CSRF;
            rf.querySelector('[name=return]').value = (form.querySelector('[name=return]') || {}).value || 'edit';
            rf.querySelector('button').textContent = t('up.remove');
            li.appendChild(rf);
            list.appendChild(li);
          }
          if (data.readinessHtml) { var r = $('[data-readiness]'); if (r) { var w = document.createElement('div'); w.innerHTML = data.readinessHtml; r.replaceWith(w.firstElementChild); } }
          reset();
          setMsg('✓ ' + t('up.saved', { name: data.doc.name }), 'ok');
        } else {
          progress.hidden = true;
          setMsg((data && data.message) || t('up.failed'), 'bad');
        }
      };
      xhr.onerror = function () { btn.disabled = false; progress.hidden = true; setMsg(t('up.failed'), 'bad'); };
      xhr.send(fd);
    });
  });
})();

// Simulator: keep each slider and its typed box in step; show the Wakalah share as 100 − Tabarru'.
(function () {
  document.querySelectorAll('[data-sync]').forEach(function (range) {
    var box = document.getElementById(range.getAttribute('data-sync'));
    if (!box) return;
    range.tabIndex = 0;
    var wak = document.querySelector('[data-wakalah]');
    var show = function () { if (wak && box.name === 'tabarruPct' && /^\d+$/.test(box.value) && +box.value <= 100) wak.textContent = (100 - +box.value) + '%'; };
    range.addEventListener('input', function () { box.value = box.name === 'contribution' || box.name === 'benefit' ? (+range.value).toFixed(2) : range.value; show(); });
    box.addEventListener('input', function () { if (box.value !== '' && !isNaN(+box.value)) range.value = box.value; show(); });
  });
})();

// Support reply templates: picking one fills the reply box, which stays editable.
(function () {
  document.querySelectorAll('select[data-template-for]').forEach(function (sel) {
    var box = document.getElementById(sel.getAttribute('data-template-for'));
    if (!box) return;
    sel.addEventListener('change', function () {
      if (!sel.value) return;
      if (box.value.trim() && !window.confirm(sel.getAttribute('data-replace-msg') || 'Replace what you have written?')) { sel.value = ''; return; }
      box.value = sel.value; box.focus();
    });
  });
})();
