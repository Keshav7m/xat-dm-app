/* XAT DM Practice — a single-page app with no build step.
   Everything is stored in this browser's localStorage. */
(() => {
  'use strict';

  const STORE_KEY = 'xatdm.v1';      // { sets: [...], lastExport: ISO string | null }
  const ACTIVE_KEY = 'xatdm.active'; // the running attempt: { setId, startedAt, answers, current }
  const UI_KEY = 'xatdm.ui';         // library sort choice
  const DURATION = 300;              // seconds per attempt (5:00)

  /* ================= helpers ================= */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = encodeURIComponent;
  const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  const pad = n => String(n).padStart(2, '0');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const clone = o => JSON.parse(JSON.stringify(o));
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const dateStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  function fmtDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
    return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : '—';
  }
  function fmtDateTime(iso) {
    const d = new Date(iso);
    return isNaN(d) ? '—' : `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const fmtClock = sec => { sec = Math.max(0, Math.ceil(sec)); return `${Math.floor(sec / 60)}:${pad(sec % 60)}`; };
  const fmtTaken = sec => { sec = Math.max(0, Math.round(Number(sec) || 0)); return `${Math.floor(sec / 60)}:${pad(sec % 60)}`; };

  /* ================= storage ================= */
  function loadDb() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return { sets: [], lastExport: null };
      const d = JSON.parse(raw);
      return { sets: Array.isArray(d.sets) ? d.sets : [], lastExport: d.lastExport || null };
    } catch (e) {
      return { sets: [], lastExport: null };
    }
  }
  let db = loadDb();
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(db));
      return true;
    } catch (e) {
      toast('Could not save. Browser storage may be full or blocked.', 'error');
      return false;
    }
  }
  function getActive() {
    try { return JSON.parse(localStorage.getItem(ACTIVE_KEY) || 'null'); } catch (e) { return null; }
  }
  function setActive(a) {
    try {
      if (a) localStorage.setItem(ACTIVE_KEY, JSON.stringify(a));
      else localStorage.removeItem(ACTIVE_KEY);
    } catch (e) { toast('Could not save your answers. Browser storage may be blocked.', 'error'); }
  }
  const remaining = a => DURATION - (Date.now() - a.startedAt) / 1000;

  let ui = { sort: 'id', dir: 1, q: '' };
  try { Object.assign(ui, JSON.parse(localStorage.getItem(UI_KEY) || '{}'), { q: '' }); } catch (e) { /* keep defaults */ }
  const saveUi = () => { try { localStorage.setItem(UI_KEY, JSON.stringify({ sort: ui.sort, dir: ui.dir })); } catch (e) { /* not important */ } };

  /* ================= data helpers ================= */
  const findSet = id => db.sets.find(s => s.id === id);
  function attemptTime(a) {
    const t = Date.parse(a.submitted_at || '');
    if (!isNaN(t)) return t;
    const d = Date.parse((a.date || '') + 'T12:00:00');
    return isNaN(d) ? 0 : d;
  }
  function lastAttempt(set) {
    let last = null;
    for (const a of set.attempts) if (!last || attemptTime(a) >= attemptTime(last)) last = a;
    return last;
  }
  function bestAttempt(set) {
    let best = null;
    for (const a of set.attempts) {
      if (!best || a.score / (a.total || 1) > best.score / (best.total || 1)) best = a;
    }
    return best;
  }
  const scoreStr = a => (a ? `${a.score}/${a.total}` : '—');
  function uniqueId(base) {
    let n = 2;
    while (findSet(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  }
  function unsavedSinceBackup() {
    if (!db.sets.length) return false;
    if (!db.lastExport) return true;
    const t = Date.parse(db.lastExport);
    return db.sets.some(s => s.attempts.some(a => attemptTime(a) > t)) || db.sets.some(s => (s._addedAt || 0) > t);
  }

  /* ================= validation ================= */
  // Checks one set object. Returns { errors, set, ignoredAttempts }.
  function validateSet(raw, { keepAttempts }) {
    const errors = [];
    const E = m => errors.push(m);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { errors: ['This is not a set (expected an object with "id", "company", "caselet" and "questions").'], set: null, ignoredAttempts: 0 };
    const isStr = v => typeof v === 'string';
    const filled = v => isStr(v) && v.trim() !== '';

    if (!filled(raw.id)) E('"id" is missing or empty.');
    if (!filled(raw.company)) E('"company" is missing or empty.');
    if (!filled(raw.caselet)) E('"caselet" is missing or empty.');
    if (!Array.isArray(raw.questions) || !raw.questions.length) E('"questions" must be a list with at least one question.');

    const questions = [];
    const numbers = new Set();
    (Array.isArray(raw.questions) ? raw.questions : []).forEach((q, i) => {
      if (!q || typeof q !== 'object' || Array.isArray(q)) { E(`Question #${i + 1} is not an object.`); return; }
      const at = `Question ${Number.isInteger(q.number) ? q.number : '#' + (i + 1)}`;
      if (!Number.isInteger(q.number)) E(`${at}: "number" must be a whole number.`);
      else if (numbers.has(q.number)) E(`${at}: this question number is used twice.`);
      else numbers.add(q.number);

      if (q.extra_context != null && !isStr(q.extra_context)) E(`${at}: "extra_context" must be text.`);
      if (!filled(q.prompt)) E(`${at}: "prompt" is missing or empty.`);

      const items = [];
      if (q.items != null) {
        if (!Array.isArray(q.items)) E(`${at}: "items" must be a list (it can be empty).`);
        else q.items.forEach((it, j) => {
          const key = it && (isStr(it.key) || typeof it.key === 'number') ? String(it.key) : '';
          if (!key.trim()) E(`${at}, item ${j + 1}: "key" is missing.`);
          if (!it || !filled(it.text)) E(`${at}, item ${key || j + 1}: "text" is missing or empty.`);
          items.push({ key, text: it && isStr(it.text) ? it.text : '' });
        });
      }

      const options = [];
      const keys = new Set();
      if (!Array.isArray(q.options) || q.options.length < 2) E(`${at}: "options" must be a list with at least two options.`);
      else q.options.forEach((o, j) => {
        const key = o && (isStr(o.key) || typeof o.key === 'number') ? String(o.key).trim() : '';
        if (!key) E(`${at}, option ${j + 1}: "key" is missing.`);
        else if (keys.has(key)) E(`${at}: option key "${key}" is used twice.`);
        keys.add(key);
        if (!o || !filled(o.text)) E(`${at}, option ${key || j + 1}: "text" is missing or empty.`);
        if (o && o.why_wrong != null && !isStr(o.why_wrong)) E(`${at}, option ${key}: "why_wrong" must be text.`);
        options.push({ key, text: o && isStr(o.text) ? o.text : '', why_wrong: o && isStr(o.why_wrong) ? o.why_wrong : '' });
      });

      const answer = isStr(q.answer) ? q.answer.trim() : '';
      if (!answer) E(`${at}: "answer" is missing.`);
      else if (keys.size && !keys.has(answer)) E(`${at}: "answer" is "${answer}", but there is no option with that key.`);

      if (!isStr(q.must_do)) E(`${at}: "must_do" is missing.`);
      let whyRight = q.why_right;
      if (!Array.isArray(whyRight)) E(`${at}: "why_right" must be a list of points.`);
      else if (whyRight.some(p => !isStr(p))) E(`${at}: every point in "why_right" must be text.`);

      let trap = q.closest_trap == null ? '' : q.closest_trap;
      if (!isStr(trap)) E(`${at}: "closest_trap" must be an option key or empty.`);
      else {
        trap = trap.trim();
        if (trap && keys.size && !keys.has(trap)) E(`${at}: "closest_trap" is "${trap}", but there is no option with that key.`);
        else if (trap && trap === answer) E(`${at}: "closest_trap" can't be the same as the answer.`);
      }

      questions.push({
        number: q.number,
        extra_context: isStr(q.extra_context) ? q.extra_context : '',
        prompt: isStr(q.prompt) ? q.prompt : '',
        items,
        options,
        answer,
        must_do: isStr(q.must_do) ? q.must_do : '',
        why_right: Array.isArray(whyRight) ? whyRight.filter(isStr) : [],
        closest_trap: isStr(trap) ? trap : '',
      });
    });
    questions.sort((a, b) => a.number - b.number);

    let attempts = [];
    let ignoredAttempts = 0;
    if (raw.attempts != null && !Array.isArray(raw.attempts)) {
      if (keepAttempts) E('"attempts" must be a list.');
    } else if (Array.isArray(raw.attempts)) {
      if (!keepAttempts) ignoredAttempts = raw.attempts.length;
      else raw.attempts.forEach((a, j) => {
        const at = `Attempt ${j + 1}`;
        if (!a || typeof a !== 'object') { E(`${at} is not an object.`); return; }
        if (!isStr(a.date) || !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) E(`${at}: "date" must look like 2026-12-12.`);
        if (!Number.isInteger(a.score) || a.score < 0) E(`${at}: "score" must be a whole number.`);
        if (!Number.isInteger(a.total) || a.total < 1) E(`${at}: "total" must be a whole number above 0.`);
        if (typeof a.time_seconds !== 'number' || a.time_seconds < 0) E(`${at}: "time_seconds" must be a number.`);
        if (a.answers != null && (typeof a.answers !== 'object' || Array.isArray(a.answers))) E(`${at}: "answers" must be an object.`);
        attempts.push(clone(a));
      });
    }

    if (errors.length) return { errors, set: null, ignoredAttempts };
    return {
      errors,
      ignoredAttempts,
      set: { id: raw.id.trim(), company: raw.company.trim(), caselet: raw.caselet, questions, attempts },
    };
  }

  // A file may hold one set, a list of sets, or a backup ({ sets: [...] }).
  function collectSets(parsed) {
    let list = null;
    if (Array.isArray(parsed)) list = parsed;
    else if (parsed && typeof parsed === 'object') list = Array.isArray(parsed.sets) ? parsed.sets : [parsed];
    if (!list) return { error: 'The file must contain a set, a list of sets, or a backup.' };
    if (!list.length) return { error: 'The file contains no sets.' };
    return { list };
  }

  /* ================= small UI pieces ================= */
  const view = $('#view');

  function toast(html, kind = '') {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.innerHTML = html;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), 7000);
  }

  // Modal dialog. Resolves with the clicked action's value, or null on Escape.
  function dialog({ title, body, actions }) {
    return new Promise(resolve => {
      const d = document.createElement('dialog');
      d.className = 'dlg';
      d.innerHTML = `<h2>${esc(title)}</h2><div class="dlg-body">${body}</div>
        <div class="dlg-actions">${actions.map((a, i) => `<button type="button" class="btn ${a.cls || ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>`;
      document.body.appendChild(d);
      let value = null;
      d.addEventListener('click', e => {
        const b = e.target.closest('[data-i]');
        if (b) { value = actions[+b.dataset.i].value; d.close(); }
      });
      d.addEventListener('close', () => { d.remove(); resolve(value); });
      d.showModal();
      const focusIdx = actions.findIndex(a => a.focus);
      if (focusIdx >= 0) d.querySelector(`[data-i="${focusIdx}"]`).focus();
    });
  }
  const info = (title, body) => dialog({ title, body, actions: [{ label: 'OK', value: true, cls: 'btn-primary', focus: true }] });

  function setHeader(html) { $('#header-left').innerHTML = html; }
  function crumbs(parts) {
    return `<nav class="crumbs" aria-label="Breadcrumb">${parts.map(([label, href], i) =>
      (i ? '<span class="sep">/</span>' : '') + (href ? `<a href="${href}">${esc(label)}</a>` : `<span>${esc(label)}</span>`)).join('')}</nav>`;
  }
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function autosize(el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 3 + 'px'; }
  const formatWhy = s => {
    const i = s.indexOf(' — ');
    return i > 0 && i < 60 ? `<b>${esc(s.slice(0, i))}</b> — ${esc(s.slice(i + 3))}` : esc(s);
  };

  /* ================= illustrations (simple line drawings) ================= */
  const INK = '#161412', CREAM = '#FCEFD8', YEL = '#F8DB45', ORA = '#FF7433', SAGE = '#9DBB72';
  const svgOpen = vb => `<svg class="illus" viewBox="${vb}" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`;
  const ILLUS = {
    desk: svgOpen('0 0 260 190') + `
      <circle cx="208" cy="44" r="22" fill="${ORA}"/>
      <path d="M194 38c8-6 18-5 25 1M192 50c10-7 22-6 30 1" stroke="${CREAM}"/>
      <path d="M30 64h34a8 8 0 0 0-7-11 11 11 0 0 0-20 1 7 7 0 0 0-7 10z" fill="${CREAM}"/>
      <path d="M16 152h228M38 152v30M222 152v30"/>
      <path d="M68 148l57-10V84l-57 10z" fill="${CREAM}"/>
      <path d="M125 138l57 10V94l-57-10z" fill="${CREAM}"/>
      <path d="M79 106l36-6M79 117l36-6M79 128l26-4.5M135 100l36 6M135 111l36 6M135 122l28 5" stroke-width="1.5"/>
      <path d="M140 146l42-24 5 8-42 24z" fill="${YEL}"/>
      <path d="M140 146l-9 7 4-10"/>
      <path d="M200 120h22v32h-22z" fill="${YEL}"/>
      <path d="M222 126h5a6 6 0 0 1 0 12h-5"/>
      <path d="M206 110c-3-4 3-6 0-10M216 110c-3-4 3-6 0-10" stroke-width="1.5"/>
      <path d="M46 138v-26"/>
      <path d="M46 126c-10-2-15-10-13-17 9 2 13 9 13 17zM46 118c8-4 14-12 12-19-8 2-12 10-12 19z" fill="${SAGE}"/>
      <path d="M35 152l3-14h16l3 14z" fill="${ORA}"/>
    </svg>`,
    clock: svgOpen('0 0 220 180') + `
      <path d="M34 26h88l20 20v112H34z" fill="${CREAM}"/>
      <path d="M122 26v20h20"/>
      <path d="M50 62h60M50 76h72M50 90h48M50 104h64M50 118h40" stroke-width="1.5"/>
      <circle cx="150" cy="118" r="42" fill="${YEL}"/>
      <circle cx="150" cy="118" r="31" fill="${CREAM}"/>
      <path d="M143 66h14v10h-14z" fill="${ORA}"/>
      <path d="M182 82l7-7" stroke-width="3"/>
      <path d="M150 92v5M150 139v5M124 118h5M171 118h5" stroke-width="1.5"/>
      <path d="M150 118V100M150 118l12 8" stroke-width="2.5"/>
      <circle cx="150" cy="118" r="3" fill="${INK}"/>
    </svg>`,
    done: svgOpen('0 0 200 170') + `
      <rect x="48" y="26" width="94" height="128" fill="${CREAM}"/>
      <rect x="76" y="16" width="38" height="18" fill="${YEL}"/>
      <path d="M64 66l8 8 14-16M64 98l8 8 14-16" stroke="${ORA}" stroke-width="3.5"/>
      <path d="M98 68h30M98 100h30M64 130h58" stroke-width="1.5"/>
      <circle cx="160" cy="44" r="15" fill="${ORA}"/>
      <path d="M26 54v10M21 59h10M168 132v10M163 137h10" stroke-width="1.5"/>
    </svg>`,
    upload: svgOpen('0 0 150 110') + `
      <path d="M30 34h52l14 14v52H30z" fill="${YEL}"/>
      <path d="M46 20h52l14 14v60H46z" fill="${CREAM}"/>
      <path d="M98 20v14h14"/>
      <path d="M79 82V48M66 61l13-13 13 13" stroke="${ORA}" stroke-width="3.5"/>
    </svg>`,
  };
  const ICON_SEARCH = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.3-4.3"/></svg>';
  const ICON_SORT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4"/></svg>';

  /* ================= chrome: nav, banner, header-right ================= */
  const routePath = () => location.hash.replace(/^#/, '') || '/';

  function refreshChrome() {
    const path = routePath();
    const section = path.startsWith('/add') ? 'add' : path.startsWith('/settings') ? 'settings' : 'library';
    $$('.nav a').forEach(a => a.classList.toggle('active', a.dataset.section === section));

    let a = getActive();
    if (a && !findSet(a.setId)) { setActive(null); a = null; }
    const onIt = a && path === `/attempt/${enc(a.setId)}`;
    $('#banner').innerHTML = a && !onIt
      ? `<a class="banner" href="#/attempt/${enc(a.setId)}"><span><b>Attempt running</b> · ${esc(a.setId)} · ${esc(findSet(a.setId).company)}</span>
         <span class="banner-right"><span data-timer>${fmtClock(remaining(a))}</span> left · Resume →</span></a>`
      : '';
    const attempts = db.sets.reduce((n, s) => n + s.attempts.length, 0);
    $('#header-right').innerHTML = `<span class="store-dot"></span><span>${plural(db.sets.length, 'set')} · ${plural(attempts, 'attempt')} · saved in this browser</span>`;
  }

  /* ================= timer (one loop for the whole app) ================= */
  let finalizing = false;
  function tick() {
    const a = getActive();
    if (!a) return;
    const rem = remaining(a);
    $$('[data-timer]').forEach(el => {
      el.textContent = fmtClock(rem);
      el.classList.toggle('danger', rem <= 60);
    });
    if (rem <= 0) finalize(true);
  }

  // Ends the running attempt, scores it and saves it.
  function finalize(auto) {
    if (finalizing) return;
    const a = getActive();
    if (!a) return;
    finalizing = true;
    try {
      db = loadDb(); // pick up changes from other tabs first
      const set = findSet(a.setId);
      setActive(null);
      if (!set) { refreshChrome(); return; }
      if (set.attempts.some(x => x.started_at === a.startedAt)) { refreshChrome(); return; } // another tab saved it already

      const elapsed = Math.min(DURATION, Math.max(0, Math.round((Date.now() - a.startedAt) / 1000)));
      const answers = {};
      let score = 0;
      for (const q of set.questions) {
        const k = (a.answers && a.answers[q.number]) || null;
        answers[q.number] = k;
        if (k && k === q.answer) score++;
      }
      const attempt = {
        date: dateStr(new Date(a.startedAt)),
        score,
        total: set.questions.length,
        time_seconds: auto ? DURATION : elapsed,
        answers,
        started_at: a.startedAt,
        submitted_at: new Date().toISOString(),
      };
      if (auto) attempt.auto_submitted = true;
      set.attempts.push(attempt);
      save();
      const idx = set.attempts.length - 1;
      const resultsHash = `#/results/${enc(set.id)}/${idx}`;
      const path = routePath();
      if (!auto || path === `/attempt/${enc(set.id)}`) {
        $$('dialog[open]').forEach(d => d.close()); // e.g. a "Submit?" box left open when time ran out
        location.replace(resultsHash);
      } else {
        toast(`Time's up on <b>${esc(set.id)}</b>. It was submitted automatically. <a href="${resultsHash}">See results</a>`);
        if (path === '/' || path.startsWith('/set/')) render(); else refreshChrome();
      }
    } finally {
      finalizing = false;
    }
  }

  async function startAttempt(id) {
    const set = findSet(id);
    if (!set) return;
    const a = getActive();
    if (a && a.setId !== id && findSet(a.setId)) {
      const v = await dialog({
        title: 'Another attempt is running',
        body: `<p>You have an unfinished attempt on <b>${esc(a.setId)}</b> with ${fmtClock(remaining(a))} left. Finish it, or let it run out, before starting a new one.</p>`,
        actions: [{ label: 'Cancel', value: null }, { label: 'Go to that attempt', value: 'go', cls: 'btn-primary', focus: true }],
      });
      if (v === 'go') location.hash = `#/attempt/${enc(a.setId)}`;
      return;
    }
    if (!a || a.setId !== id) setActive({ setId: id, startedAt: Date.now(), answers: {}, current: 0 });
    const target = `#/attempt/${enc(id)}`;
    if (location.hash === target) render(); else location.hash = target;
  }

  /* ================= views ================= */

  function notFound(msg = 'That set was not found. It may have been deleted.') {
    setHeader(crumbs([['Library', '#/'], ['Not found']]));
    view.innerHTML = `<div class="panel" style="max-width:560px"><h2>Nothing here</h2><p style="margin:10px 0 18px">${esc(msg)}</p><a class="btn btn-primary" href="#/">Go to library</a></div>`;
  }

  /* ---------- Library ---------- */
  const SORTS = {
    id: { label: 'Set ID', dir: 1, cmp: (a, b) => natural(a.id, b.id) },
    company: { label: 'Company', dir: 1, cmp: (a, b) => natural(a.company, b.company) },
    attempts: { label: 'Attempts', dir: -1, cmp: (a, b) => a.attempts.length - b.attempts.length },
    last: { label: 'Last attempted', dir: -1, cmp: (a, b) => (lastAttempt(a) ? attemptTime(lastAttempt(a)) : 0) - (lastAttempt(b) ? attemptTime(lastAttempt(b)) : 0) },
  };

  function viewLibrary() {
    if (!SORTS[ui.sort]) ui.sort = 'id';
    setHeader(`<label class="search">${ICON_SEARCH}<input id="q" type="search" placeholder="Search by set ID or company" value="${esc(ui.q)}" aria-label="Search sets"></label>`);

    if (!db.sets.length) {
      view.innerHTML = `
        <div class="empty">
          ${ILLUS.desk}
          <div>
            <h2>Your library is empty</h2>
            <p>Add your Decision Making sets as JSON files. Each set gets its own page, where you can attempt it as often as you like and see every past score.</p>
            <div class="row gap"><a class="btn btn-primary btn-lg" href="#/add">Add sets</a><a class="btn" href="#/settings">Import a backup</a></div>
          </div>
        </div>`;
      $('#q').disabled = true;
      return;
    }

    const attempts = db.sets.reduce((n, s) => n + s.attempts.length, 0);
    view.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Library</h1>
          <p class="muted">${plural(db.sets.length, 'set')} · ${plural(attempts, 'attempt')} so far</p>
          ${unsavedSinceBackup() ? `<p class="backup-hint">You have changes that aren't in a backup yet. <a href="#/settings">Export a backup</a></p>` : ''}
        </div>
        <div class="row gap">
          <label class="select">Sort by
            <select id="sort">${Object.entries(SORTS).map(([k, s]) => `<option value="${k}" ${k === ui.sort ? 'selected' : ''}>${s.label}</option>`).join('')}</select>
          </label>
          <button class="btn dir-btn" id="dir" type="button" title="Reverse the order" aria-label="Reverse the order">${ICON_SORT}</button>
          <a class="btn btn-primary" href="#/add">+ Add set</a>
        </div>
      </div>
      <div id="cards"></div>`;

    drawCards();
    $('#q').addEventListener('input', e => { ui.q = e.target.value; drawCards(); });
    $('#sort').addEventListener('change', e => { ui.sort = e.target.value; ui.dir = SORTS[ui.sort].dir; saveUi(); drawCards(); });
    $('#dir').addEventListener('click', () => { ui.dir = -ui.dir; saveUi(); drawCards(); });
  }

  function drawCards() {
    const box = $('#cards');
    if (!box) return;
    const q = ui.q.trim().toLowerCase();
    const s = SORTS[ui.sort];
    const list = db.sets
      .filter(x => !q || x.id.toLowerCase().includes(q) || x.company.toLowerCase().includes(q))
      .sort((a, b) => s.cmp(a, b) * ui.dir || natural(a.id, b.id));
    if (!list.length) {
      box.innerHTML = `<div class="notice">No sets match “${esc(ui.q)}”. Try a set ID like SET-4 or part of a company name.</div>`;
      return;
    }
    box.innerHTML = `<div class="cards">${list.map(set => {
      const last = lastAttempt(set);
      return `<a class="card" href="#/set/${enc(set.id)}">
        <div class="card-top"><span class="set-id">${esc(set.id)}</span><span class="tag${set.attempts.length ? '' : ' new'}">${plural(set.questions.length, 'question')}</span></div>
        <div class="company">${esc(set.company)}</div>
        <dl class="meta">
          <div><dt>Attempts</dt><dd>${set.attempts.length}</dd></div>
          <div><dt>Last</dt><dd>${last ? fmtDate(last.date) : '—'}</dd></div>
          <div><dt>Last score</dt><dd>${scoreStr(last)}</dd></div>
        </dl>
      </a>`;
    }).join('')}</div>`;
  }

  /* ---------- Set page ---------- */
  function viewSet(id) {
    const set = findSet(id);
    if (!set) return notFound();
    setHeader(crumbs([['Library', '#/'], [set.id]]));
    const a = getActive();
    const running = a && a.setId === id;
    const last = lastAttempt(set);
    const best = bestAttempt(set);
    const rows = set.attempts.map((x, i) => ({ x, i })).sort((p, q) => attemptTime(q.x) - attemptTime(p.x));

    view.innerHTML = `
      <div class="stack">
        <section class="panel set-hero">
          <div>
            <div class="eyebrow">Decision Making set</div>
            <h1>${esc(set.id)}</h1>
            <p class="company-l">${esc(set.company)}</p>
            <dl class="stats">
              <div><dt>Questions</dt><dd>${set.questions.length}</dd></div>
              <div><dt>Attempts</dt><dd>${set.attempts.length}</dd></div>
              <div><dt>Best</dt><dd>${scoreStr(best)}</dd></div>
              <div><dt>Last</dt><dd>${scoreStr(last)}</dd></div>
            </dl>
            <div class="row gap">
              <button class="btn btn-primary btn-lg" id="start" type="button">${running ? `Resume attempt · <span data-timer>${fmtClock(remaining(a))}</span>` : 'Start attempt'}</button>
              <a class="btn" href="#/edit/${enc(set.id)}">Edit</a>
              <button class="btn btn-danger" id="del" type="button">Delete</button>
            </div>
            <p class="muted small">5:00 on the clock, no pause. The caselet stays hidden until you start.</p>
          </div>
          ${ILLUS.clock}
        </section>
        <section class="panel">
          <h2>Past attempts</h2>
          ${rows.length ? `
          <table class="attempts">
            <thead><tr><th>#</th><th>Date</th><th>Score</th><th>Time taken</th><th></th></tr></thead>
            <tbody>${rows.map(({ x, i }) => `
              <tr>
                <td>${i + 1}</td>
                <td>${fmtDate(x.date)}</td>
                <td class="num">${x.score}/${x.total}</td>
                <td>${fmtTaken(x.time_seconds)}${x.auto_submitted ? ' <span class="tag warn">Time ran out</span>' : ''}</td>
                <td><a href="#/results/${enc(set.id)}/${i}">Review →</a></td>
              </tr>`).join('')}
            </tbody>
          </table>` : '<p class="muted" style="margin-top:10px">No attempts yet. Your first one will show up here.</p>'}
        </section>
      </div>`;

    $('#start').addEventListener('click', () => startAttempt(id));
    $('#del').addEventListener('click', async () => {
      const ok = await dialog({
        title: `Delete ${set.id}?`,
        body: `<p>This removes <b>${esc(set.id)} · ${esc(set.company)}</b> and its ${plural(set.attempts.length, 'attempt')} from this browser.</p><p>This can't be undone unless you have a backup.</p>`,
        actions: [{ label: 'Cancel', value: false, focus: true }, { label: 'Delete set', value: true, cls: 'btn-danger solid' }],
      });
      if (!ok) return;
      db.sets = db.sets.filter(s => s.id !== id);
      const act = getActive();
      if (act && act.setId === id) setActive(null);
      save();
      toast(`Deleted ${esc(id)}.`);
      location.hash = '#/';
    });
  }

  /* ---------- Attempt ---------- */
  function viewAttempt(id) {
    const set = findSet(id);
    if (!set) return notFound();
    setHeader(crumbs([['Library', '#/'], [set.id, `#/set/${enc(set.id)}`], ['Attempt']]));
    const a = getActive();
    if (!a || a.setId !== id) return attemptCover(set, a);
    if (remaining(a) <= 0) { finalize(true); return; }
    view.classList.add('flush');
    drawAttempt(set);
  }

  function attemptCover(set, other) {
    const blocked = other && findSet(other.setId);
    view.innerHTML = `
      <div class="cover">
        ${ILLUS.clock}
        <div>
          <div class="eyebrow">Ready when you are</div>
          <h1>${esc(set.id)}</h1>
          <p class="company-l" style="margin-bottom:0">${esc(set.company)} · ${plural(set.questions.length, 'question')}</p>
          <ul>
            <li>The caselet and questions appear when you start.</li>
            <li>You have <b>5:00</b>, and the clock can't be paused.</li>
            <li>You can move between questions and change answers anytime.</li>
            <li>At 0:00 it submits by itself. Unanswered questions count as skipped.</li>
          </ul>
          ${blocked
            ? `<p class="notice">You have an unfinished attempt on <b>${esc(other.setId)}</b>. <a href="#/attempt/${enc(other.setId)}">Go to it</a></p>`
            : `<button class="btn btn-primary btn-lg" id="start" type="button">Start attempt</button>`}
        </div>
      </div>`;
    const b = $('#start');
    if (b) b.addEventListener('click', () => startAttempt(set.id));
  }

  function drawAttempt(set) {
    const a = getActive();
    view.innerHTML = `
      <div class="attempt">
        <div class="att-bar">
          <div class="att-title"><span class="set-id">${esc(set.id)}</span><span class="muted">${esc(set.company)}</span></div>
          <nav class="qnav" id="qnav" aria-label="Questions"></nav>
          <div class="att-right">
            <div class="timer${remaining(a) <= 60 ? ' danger' : ''}" data-timer role="timer" aria-label="Time left">${fmtClock(remaining(a))}</div>
            <button class="btn btn-primary" id="submit" type="button">Submit</button>
          </div>
        </div>
        <div class="att-body">
          <section class="pane caselet-pane" aria-label="Caselet"><div class="pane-label">Caselet</div><div class="caselet">${esc(set.caselet)}</div></section>
          <section class="pane q-pane" id="qpane" aria-live="polite"></section>
        </div>
      </div>`;
    drawQuestion(set);
    $('#submit').addEventListener('click', () => confirmSubmit(set));
    $('#qnav').addEventListener('click', e => {
      const b = e.target.closest('[data-goto]');
      if (b) goTo(set, +b.dataset.goto);
    });
  }

  function curIndex(set, a) { return Math.max(0, Math.min(a.current || 0, set.questions.length - 1)); }

  function drawQuestion(set) {
    const a = getActive();
    if (!a) return;
    const i = curIndex(set, a);
    const q = set.questions[i];
    const mine = a.answers[q.number];
    const lastQ = i === set.questions.length - 1;

    $('#qnav').innerHTML = set.questions.map((x, j) => {
      const ans = a.answers[x.number];
      return `<button type="button" class="qchip${j === i ? ' current' : ''}${ans ? ' done' : ''}" data-goto="${j}" ${j === i ? 'aria-current="true"' : ''}>Q${x.number}${ans ? `<small>${esc(ans)}</small>` : ''}</button>`;
    }).join('');

    const pane = $('#qpane');
    pane.innerHTML = `
      <div class="pane-label">Question ${i + 1} of ${set.questions.length}</div>
      ${q.extra_context ? `<div class="context">${esc(q.extra_context)}</div>` : ''}
      ${itemsHtml(q.items)}
      <p class="prompt">${esc(q.prompt)}</p>
      <div class="options" role="group" aria-label="Options">
        ${q.options.map(o => `<button type="button" class="option${mine === o.key ? ' selected' : ''}" data-key="${esc(o.key)}" aria-pressed="${mine === o.key}">
          <span class="okey">${esc(o.key)}</span><span>${esc(o.text)}</span></button>`).join('')}
      </div>
      <div class="q-foot">
        <button class="btn" type="button" data-move="-1" ${i === 0 ? 'disabled' : ''}>← Previous</button>
        <button class="btn btn-ghost" type="button" id="clear" ${mine ? '' : 'disabled'}>Clear answer</button>
        ${lastQ ? '<button class="btn btn-yellow" type="button" id="finish">Finish →</button>' : '<button class="btn" type="button" data-move="1">Next →</button>'}
      </div>
      <p class="hint">Keyboard: press A–E to answer, ← → to move between questions.</p>`;

    pane.querySelectorAll('.option').forEach(b => b.addEventListener('click', () => choose(set, b.dataset.key)));
    pane.querySelectorAll('[data-move]').forEach(b => b.addEventListener('click', () => goTo(set, i + +b.dataset.move)));
    $('#clear').addEventListener('click', () => choose(set, null));
    const fin = $('#finish');
    if (fin) fin.addEventListener('click', () => confirmSubmit(set));
  }

  function itemsHtml(items) {
    if (!items || !items.length) return '';
    return `<ul class="items">${items.map(it => it.key.length > 6
      ? `<li class="wide"><span class="ikey">${esc(it.key)}</span><span>${esc(it.text)}</span></li>`
      : `<li><span class="ikey">${esc(it.key)}</span><span>${esc(it.text)}</span></li>`).join('')}</ul>`;
  }

  function choose(set, key) {
    const a = getActive();
    if (!a || a.setId !== set.id) return render();
    const q = set.questions[curIndex(set, a)];
    if (key) a.answers[q.number] = key; else delete a.answers[q.number];
    setActive(a);
    drawQuestion(set);
  }

  function goTo(set, i) {
    const a = getActive();
    if (!a || a.setId !== set.id) return render();
    if (i < 0 || i >= set.questions.length) return;
    a.current = i;
    setActive(a);
    drawQuestion(set);
    $('#qpane').scrollTop = 0;
  }

  async function confirmSubmit(set) {
    const a = getActive();
    if (!a || a.setId !== set.id) return render();
    const answered = set.questions.filter(q => a.answers[q.number]).length;
    const left = set.questions.length - answered;
    const ok = await dialog({
      title: 'Submit this attempt?',
      body: `<p>You've answered ${answered} of ${set.questions.length}.${left ? ` ${left === 1 ? 'The unanswered question counts' : `The ${left} unanswered questions count`} as skipped.` : ''}</p><p>Time left: <b data-timer>${fmtClock(remaining(a))}</b></p>`,
      actions: [{ label: 'Keep working', value: false, focus: true }, { label: 'Submit', value: true, cls: 'btn-primary' }],
    });
    if (ok && getActive()) finalize(false);
  }

  /* ---------- Results ---------- */
  function viewResults(id, idx) {
    const set = findSet(id);
    if (!set) return notFound();
    const at = set.attempts[idx];
    if (!at) return notFound('That attempt was not found.');
    setHeader(crumbs([['Library', '#/'], [set.id, `#/set/${enc(set.id)}`], [`Attempt ${idx + 1}`]]));
    const has = at.answers && typeof at.answers === 'object';

    view.innerHTML = `
      <div class="stack">
        <section class="panel res-hero">
          <div class="res-score"><div class="big">${at.score}<span>/${at.total}</span></div><div class="small">score</div></div>
          <div class="res-meta">
            <h1>${esc(set.id)} <span class="muted">· ${esc(set.company)}</span></h1>
            <p>Attempt ${idx + 1} · ${fmtDate(at.date)} · Time taken <b>${fmtTaken(at.time_seconds)}</b>
              ${at.auto_submitted ? ' · <span class="tag warn">Submitted at 0:00</span>' : ''}</p>
            <div class="row gap"><button class="btn btn-primary" id="again" type="button">Attempt again</button><a class="btn" href="#/set/${enc(set.id)}">Back to set</a></div>
          </div>
          ${ILLUS.done}
        </section>
        ${has ? '' : '<p class="notice">Your answers weren\'t recorded for this attempt, so only the correct answers are shown.</p>'}
        <details class="panel"><summary>Read the caselet again</summary><div class="caselet">${esc(set.caselet)}</div></details>
        ${set.questions.map(q => resultQuestion(q, has ? (at.answers[q.number] || null) : undefined, has)).join('')}
      </div>`;
    $('#again').addEventListener('click', () => startAttempt(set.id));
  }

  function resultQuestion(q, mine, has) {
    let status = '';
    if (has) {
      if (!mine) status = '<span class="tag skip">Skipped</span>';
      else if (mine === q.answer) status = '<span class="tag ok">Correct</span>';
      else status = '<span class="tag bad">Wrong</span>';
    }
    return `
      <article class="panel">
        <header class="rq-head"><h2>Question ${q.number}</h2>${status}</header>
        ${q.extra_context ? `<details class="ctx"><summary>Question context</summary><div class="context">${esc(q.extra_context)}</div></details>` : ''}
        ${itemsHtml(q.items)}
        <p class="prompt">${esc(q.prompt)}</p>
        <div class="rq-summary">
          ${has ? `<span>Your answer: <b>${mine ? esc(mine) : 'Skipped'}</b></span>` : ''}
          <span>Correct answer: <b>${esc(q.answer)}</b></span>
          ${q.closest_trap ? `<span>Closest trap: <b>${esc(q.closest_trap)}</b></span>` : ''}
        </div>
        ${(q.must_do || q.why_right.length) ? `<div class="explain">
          ${q.must_do ? `<h3>What the answer must do</h3><p>${esc(q.must_do)}</p>` : ''}
          ${q.why_right.length ? `<h3>Why ${esc(q.answer)} is right</h3><ul>${q.why_right.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
        </div>` : ''}
        <h3 class="opts-h">All options</h3>
        <ul class="ropts">${q.options.map(o => {
          const correct = o.key === q.answer;
          const picked = has && o.key === mine;
          const trap = o.key === q.closest_trap;
          return `<li class="ropt${correct ? ' is-correct' : ''}${picked && !correct ? ' is-wrong' : ''}">
            <div class="ropt-head"><span class="okey">${esc(o.key)}</span><span>${esc(o.text)}</span>
              <span class="tags">${correct ? '<span class="tag ok">Correct</span>' : ''}${picked ? '<span class="tag mine">Your answer</span>' : ''}${trap ? '<span class="tag trap">Closest trap</span>' : ''}</span></div>
            ${!correct && o.why_wrong ? `<p class="why">${formatWhy(o.why_wrong)}</p>` : ''}
          </li>`;
        }).join('')}</ul>
      </article>`;
  }

  /* ---------- Add sets ---------- */
  let staged = []; // { label, set, errors, ignored, dup, action }

  function viewAdd() {
    setHeader(crumbs([['Library', '#/'], ['Add sets']]));
    view.innerHTML = `
      <div class="page-head"><div><h1>Add sets</h1><p class="muted">Upload one or more set files (.json). A file can hold one set or a list of sets.</p></div></div>
      <label class="dropzone" id="drop">
        ${ILLUS.upload}
        <div>
          <h2>Choose files or drop them here</h2>
          <p class="muted">Each file is checked before anything is added. You'll see a preview first.</p>
        </div>
        <input type="file" id="files" accept=".json,application/json" multiple hidden>
      </label>
      <div id="staging"></div>`;
    const drop = $('#drop');
    $('#files').addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); });
    drawStaging();
  }

  async function addFiles(files) {
    for (const f of files) {
      let parsed;
      try {
        parsed = JSON.parse(await f.text());
      } catch (e) {
        staged.push({ label: f.name, errors: [`This file isn't valid JSON (${e.message}).`] });
        continue;
      }
      const { list, error } = collectSets(parsed);
      if (error) { staged.push({ label: f.name, errors: [error] }); continue; }
      list.forEach((raw, i) => {
        const r = validateSet(raw, { keepAttempts: false });
        const rawId = raw && typeof raw.id === 'string' ? raw.id : '';
        staged.push({
          label: list.length > 1 ? `${f.name} · set ${i + 1}${rawId ? ` (${rawId})` : ''}` : f.name,
          set: r.set,
          errors: r.errors,
          ignored: r.ignoredAttempts,
          action: null,
        });
      });
    }
    drawStaging();
  }

  function drawStaging() {
    const box = $('#staging');
    if (!box) return;
    if (!staged.length) { box.innerHTML = ''; return; }

    // mark duplicates: already in the library, or earlier in this upload
    const seen = new Set(db.sets.map(s => s.id));
    staged.forEach(e => {
      if (!e.set) return;
      e.dup = seen.has(e.set.id);
      e.dupInLibrary = !!findSet(e.set.id);
      if (!e.dup) e.action = null;
      seen.add(e.set.id);
    });
    const good = staged.filter(e => e.set);
    const bad = staged.filter(e => !e.set);
    const undecided = good.filter(e => e.dup && !e.action).length;

    box.innerHTML = `
      <div class="stage-head">
        <h2>${good.length ? `${plural(good.length, 'set')} ready` : 'Nothing ready to add'}${bad.length ? ` · <span style="color:var(--red)">${bad.length} with problems</span>` : ''}</h2>
        <button class="btn btn-sm" id="clear-stage" type="button">Clear list</button>
      </div>
      <div class="stage-list">
        ${staged.map((e, i) => e.set ? `
          <div class="stage">
            <div class="stage-top">
              <div><span class="set-id">${esc(e.set.id)}</span> <span class="muted">· ${esc(e.set.company)} · ${plural(e.set.questions.length, 'question')}</span></div>
              <div class="row gap"><span class="file">${esc(e.label)}</span><button class="btn btn-sm btn-ghost" data-remove="${i}" type="button">Remove</button></div>
            </div>
            <div class="stage-body">
              <p class="excerpt">${esc(e.set.caselet.slice(0, 260))}${e.set.caselet.length > 260 ? '…' : ''}</p>
              <details><summary class="small">Preview questions</summary>
                <ol class="qpreview">${e.set.questions.map(q => `<li>${esc(q.prompt.slice(0, 180))}${q.prompt.length > 180 ? '…' : ''} <span class="muted">(answer ${esc(q.answer)})</span></li>`).join('')}</ol>
              </details>
              ${e.ignored ? `<p class="small muted" style="margin-top:8px">This file lists ${plural(e.ignored, 'attempt')}. ${e.ignored === 1 ? 'It is' : 'They are'} ignored: new sets start with zero attempts.</p>` : ''}
              ${e.dup ? `
                <div class="dup" role="radiogroup" aria-label="What to do with ${esc(e.set.id)}">
                  <span><b>${esc(e.set.id)}</b> ${e.dupInLibrary ? 'is already in your library.' : 'appears more than once in this upload.'}</span>
                  <label><input type="radio" name="act-${i}" value="replace" ${e.action === 'replace' ? 'checked' : ''}> Replace it${e.dupInLibrary ? ' (keeps your attempt history)' : ''}</label>
                  <label><input type="radio" name="act-${i}" value="keep" ${e.action === 'keep' ? 'checked' : ''}> Keep both (adds as ${esc(e.set.id)}-2 or similar)</label>
                </div>` : ''}
            </div>
          </div>` : `
          <div class="stage bad">
            <div class="stage-top"><b>${esc(e.label)}</b><button class="btn btn-sm btn-ghost" data-remove="${i}" type="button">Remove</button></div>
            <div class="stage-body"><p style="margin-bottom:6px">This can't be added until these are fixed:</p><ul class="errors">${e.errors.slice(0, 25).map(m => `<li>${esc(m)}</li>`).join('')}${e.errors.length > 25 ? `<li>…and ${e.errors.length - 25} more</li>` : ''}</ul></div>
          </div>`).join('')}
      </div>
      <div class="addbar">
        <span class="muted">${undecided ? `Choose replace or keep both for ${plural(undecided, 'set')}.` : bad.length && good.length ? 'Files with problems will be skipped.' : ''}</span>
        <button class="btn btn-primary btn-lg" id="commit" type="button" ${!good.length || undecided ? 'disabled' : ''}>Add ${good.length ? plural(good.length, 'set') : 'sets'}</button>
      </div>`;

    $('#clear-stage').addEventListener('click', () => { staged = []; drawStaging(); });
    $$('[data-remove]', box).forEach(b => b.addEventListener('click', () => { staged.splice(+b.dataset.remove, 1); drawStaging(); }));
    $$('.dup input', box).forEach(r => r.addEventListener('change', () => {
      staged[+r.name.split('-')[1]].action = r.value;
      drawStaging();
    }));
    $('#commit').addEventListener('click', commitAdd);
  }

  function commitAdd() {
    let added = 0, replaced = 0, copies = 0;
    const now = Date.now();
    for (const e of staged.filter(x => x.set)) {
      const s = clone(e.set);
      s.attempts = [];
      s._addedAt = now;
      const existing = findSet(s.id);
      if (existing && e.action === 'replace') {
        s.attempts = existing.attempts;
        db.sets[db.sets.indexOf(existing)] = s;
        replaced++;
      } else if (existing) {
        s.id = uniqueId(s.id);
        db.sets.push(s);
        copies++;
      } else {
        db.sets.push(s);
        added++;
      }
    }
    if (!save()) return;
    staged = [];
    const parts = [];
    if (added) parts.push(`added ${plural(added, 'set')}`);
    if (replaced) parts.push(`replaced ${replaced}`);
    if (copies) parts.push(`kept ${copies} as ${copies === 1 ? 'a copy' : 'copies'}`);
    toast(`Done: ${parts.join(', ')}.`);
    location.hash = '#/';
  }

  /* ---------- Edit ---------- */
  let editDirty = false;

  function viewEdit(id) {
    const set = findSet(id);
    if (!set) return notFound();
    setHeader(crumbs([['Library', '#/'], [set.id, `#/set/${enc(set.id)}`], ['Edit']]));
    const ta = (path, val, rows = 2, ph = '') => `<textarea data-f="${path}" rows="${rows}" placeholder="${esc(ph)}">${esc(val)}</textarea>`;

    view.innerHTML = `
      <form id="editform" novalidate>
        <div class="page-head"><div><h1>Edit ${esc(set.id)}</h1><p class="muted">Change any text, then save. The set ID and the number of questions and options stay the same.</p></div></div>
        <div id="edit-errors"></div>
        <section class="panel">
          <div class="field"><label for="f-company">Company</label><input id="f-company" data-f="company" value="${esc(set.company)}"></div>
          <div class="field"><label>Caselet</label>${ta('caselet', set.caselet, 8)}</div>
        </section>
        ${set.questions.map((q, qi) => `
        <section class="panel">
          <h2>Question ${q.number}</h2>
          <div class="field"><label>Extra context</label><span class="help">Scenario text for this question. Can be empty.</span>${ta(`q.${qi}.extra_context`, q.extra_context, 3)}</div>
          ${q.items.length ? `<div class="field"><span class="lbl">Items</span>${q.items.map((it, ii) => `
            <div class="item-row"><input data-f="q.${qi}.items.${ii}.key" value="${esc(it.key)}" aria-label="Item key">${ta(`q.${qi}.items.${ii}.text`, it.text, 2)}</div>`).join('')}</div>` : ''}
          <div class="field"><label>Prompt</label>${ta(`q.${qi}.prompt`, q.prompt, 2)}</div>
          <div class="field"><span class="lbl">Options</span>
            <div class="opt-edit-head"><span></span><span>Option text</span><span>Why it's wrong</span></div>
            ${q.options.map((o, oi) => `
            <div class="opt-edit"><span class="okey">${esc(o.key)}</span>${ta(`q.${qi}.options.${oi}.text`, o.text, 2)}${ta(`q.${qi}.options.${oi}.why_wrong`, o.why_wrong, 2, o.key === q.answer ? 'Correct answer: leave empty' : '')}</div>`).join('')}
          </div>
          <div class="field two">
            <div class="field"><label>Answer</label><select data-f="q.${qi}.answer">${q.options.map(o => `<option ${o.key === q.answer ? 'selected' : ''}>${esc(o.key)}</option>`).join('')}</select></div>
            <div class="field"><label>Closest trap</label><select data-f="q.${qi}.closest_trap"><option value="">None</option>${q.options.map(o => `<option ${o.key === q.closest_trap ? 'selected' : ''}>${esc(o.key)}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label>What the answer must do</label>${ta(`q.${qi}.must_do`, q.must_do, 2)}</div>
          <div class="field"><label>Why it's right</label><span class="help">One point per line.</span>${ta(`q.${qi}.why_right`, q.why_right.join('\n'), 3)}</div>
        </section>`).join('')}
        <div class="savebar">
          <span class="muted" id="dirty-note"></span>
          <a class="btn" href="#/set/${enc(set.id)}">Cancel</a>
          <button class="btn btn-primary" type="submit">Save changes</button>
        </div>
      </form>`;

    const form = $('#editform');
    requestAnimationFrame(() => $$('textarea', form).forEach(autosize));
    form.addEventListener('input', e => {
      if (e.target.tagName === 'TEXTAREA') autosize(e.target);
      if (!editDirty) { editDirty = true; $('#dirty-note').textContent = 'Unsaved changes'; }
    });
    form.addEventListener('change', () => { if (!editDirty) { editDirty = true; $('#dirty-note').textContent = 'Unsaved changes'; } });
    form.addEventListener('submit', e => {
      e.preventDefault();
      const draft = clone(set);
      $$('[data-f]', form).forEach(el => {
        const p = el.dataset.f.split('.');
        const v = el.value;
        if (p[0] !== 'q') { draft[p[0]] = v; return; }
        const q = draft.questions[+p[1]];
        if (p[2] === 'items' || p[2] === 'options') q[p[2]][+p[3]][p[4]] = v;
        else if (p[2] === 'why_right') q.why_right = v.split('\n').map(s => s.trim()).filter(Boolean);
        else q[p[2]] = v;
      });
      const { errors, set: clean } = validateSet(draft, { keepAttempts: true });
      if (errors.length) {
        $('#edit-errors').innerHTML = `<div class="errorbox"><b>Not saved. Please fix:</b><ul>${errors.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>`;
        view.scrollTop = 0;
        return;
      }
      clean.id = set.id;
      if (set._addedAt) clean._addedAt = set._addedAt;
      const fresh = findSet(set.id);
      if (!fresh) { toast('This set no longer exists, so nothing was saved.', 'error'); return; }
      clean.attempts = fresh.attempts; // keep attempts made in another tab meanwhile
      db.sets[db.sets.indexOf(fresh)] = clean;
      if (!save()) return;
      editDirty = false;
      toast(`Saved changes to ${esc(set.id)}.`);
      location.hash = `#/set/${enc(set.id)}`;
    });
  }

  /* ---------- Settings ---------- */
  function viewSettings() {
    setHeader(crumbs([['Settings']]));
    const attempts = db.sets.reduce((n, s) => n + s.attempts.length, 0);
    const stale = unsavedSinceBackup();
    view.innerHTML = `
      <div class="settings stack">
        <div class="page-head"><div><h1>Settings</h1></div></div>
        <section class="panel">
          <h2>Backup</h2>
          <p style="margin-top:10px">Your sets and attempts live only in this browser. Export a backup now and then and keep the file somewhere safe, like Google Drive.</p>
          <p>Last export: <span class="last-export${stale ? ' stale' : ''}">${db.lastExport ? fmtDateTime(db.lastExport) : 'never'}</span>${stale && db.lastExport ? ' · <span class="small">you have changes since then</span>' : ''}</p>
          <div class="row gap">
            <button class="btn btn-primary" id="export" type="button" ${db.sets.length ? '' : 'disabled'}>Export backup</button>
            <label class="btn" tabindex="0" id="import-label">Import backup<input type="file" id="import" accept=".json,application/json" hidden></label>
          </div>
          <p class="small muted">Import adds the sets from a backup file, with their attempts. If a set ID is already in your library, you choose whether to replace it, keep both, or skip it.</p>
        </section>
        <section class="panel">
          <h2>About storage</h2>
          <ul>
            <li>Right now this browser holds ${plural(db.sets.length, 'set')} and ${plural(attempts, 'attempt')}.</li>
            <li>Data belongs to this browser and this web address. Vercel preview links keep separate data, so always open your main address.</li>
            <li>Clearing this site's browser data, or using a private window, starts you from an empty library.</li>
            <li>A running attempt is saved as you go, so refreshing the page or switching tabs is safe.</li>
          </ul>
        </section>
      </div>`;

    $('#export').addEventListener('click', () => {
      const payload = { app: 'xat-dm-practice', version: 1, exported_at: new Date().toISOString(), sets: db.sets.map(s => { const c = clone(s); delete c._addedAt; return c; }) };
      download(`xat-dm-backup-${dateStr()}.json`, JSON.stringify(payload, null, 2));
      db.lastExport = payload.exported_at;
      save();
      toast(`Backup downloaded: ${plural(db.sets.length, 'set')}, ${plural(attempts, 'attempt')}.`);
      render();
    });
    $('#import-label').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#import').click(); } });
    $('#import').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importBackup(f); });
  }

  async function importBackup(file) {
    let parsed;
    try { parsed = JSON.parse(await file.text()); } catch (e) {
      return info('Could not read that file', `<p><b>${esc(file.name)}</b> isn't valid JSON.</p>`);
    }
    const { list, error } = collectSets(parsed);
    if (error) return info('Nothing to import', `<p>${esc(error)}</p>`);
    const results = list.map(raw => validateSet(raw, { keepAttempts: true }));
    const bad = results.map((r, i) => ({ r, i })).filter(x => x.r.errors.length);
    if (bad.length) {
      return info('Nothing was imported', `<p>${plural(bad.length, 'set')} in this file ${bad.length === 1 ? 'has' : 'have'} problems:</p><ul>${bad.slice(0, 8).map(({ r, i }) =>
        `<li><b>${esc((list[i] && list[i].id) || `Set ${i + 1}`)}</b>: ${r.errors.slice(0, 4).map(esc).join(' ')}${r.errors.length > 4 ? ' …' : ''}</li>`).join('')}</ul>`);
    }
    const sets = results.map(r => r.set);
    const clashes = sets.filter(s => findSet(s.id));
    let mode = 'keep';
    if (clashes.length) {
      mode = await dialog({
        title: `${plural(clashes.length, 'set')} already in your library`,
        body: `<p>${clashes.slice(0, 20).map(s => `<b>${esc(s.id)}</b>`).join(', ')}${clashes.length > 20 ? ' …' : ''}</p>
          <p><b>Replace</b> swaps in the backup's version, including its attempts. <b>Keep both</b> adds the backup's version under a new ID. <b>Skip</b> leaves yours as they are.</p>`,
        actions: [{ label: 'Cancel', value: null }, { label: 'Skip them', value: 'skip' }, { label: 'Keep both', value: 'keep' }, { label: 'Replace', value: 'replace', cls: 'btn-primary', focus: true }],
      });
      if (!mode) return;
    }
    let added = 0, replaced = 0, copies = 0, skipped = 0;
    for (const s of sets) {
      const existing = findSet(s.id);
      if (!existing) { db.sets.push(s); added++; continue; }
      if (mode === 'replace') { db.sets[db.sets.indexOf(existing)] = s; replaced++; }
      else if (mode === 'skip') skipped++;
      else { s.id = uniqueId(s.id); db.sets.push(s); copies++; }
    }
    if (!save()) return;
    const parts = [`added ${added}`];
    if (replaced) parts.push(`replaced ${replaced}`);
    if (copies) parts.push(`kept ${copies} as ${copies === 1 ? 'a copy' : 'copies'}`);
    if (skipped) parts.push(`skipped ${skipped}`);
    toast(`Backup imported: ${parts.join(', ')}.`);
    render();
  }

  /* ================= router ================= */
  const routes = [
    [/^\/$/, () => viewLibrary()],
    [/^\/set\/([^/]+)$/, id => viewSet(decodeURIComponent(id))],
    [/^\/attempt\/([^/]+)$/, id => viewAttempt(decodeURIComponent(id))],
    [/^\/results\/([^/]+)\/(\d+)$/, (id, i) => viewResults(decodeURIComponent(id), +i)],
    [/^\/add$/, () => viewAdd()],
    [/^\/edit\/([^/]+)$/, id => viewEdit(decodeURIComponent(id))],
    [/^\/settings$/, () => viewSettings()],
  ];

  function render() {
    const path = routePath();
    view.classList.remove('flush');
    view.scrollTop = 0;
    editDirty = false;
    for (const [rx, fn] of routes) {
      const m = rx.exec(path);
      if (m) { fn(...m.slice(1)); refreshChrome(); return; }
    }
    location.replace('#/');
  }

  let currentHash = location.hash;
  let ignoreNextHash = false;
  window.addEventListener('hashchange', async () => {
    if (ignoreNextHash) { ignoreNextHash = false; return; }
    if (editDirty) {
      const target = location.hash;
      ignoreNextHash = true;
      location.hash = currentHash;
      const ok = await dialog({
        title: 'Leave without saving?',
        body: '<p>Your changes to this set haven\'t been saved.</p>',
        actions: [{ label: 'Stay and edit', value: false, focus: true }, { label: 'Discard changes', value: true, cls: 'btn-danger solid' }],
      });
      if (!ok) return;
      editDirty = false;
      location.hash = target;
      return;
    }
    currentHash = location.hash;
    render();
  });

  window.addEventListener('beforeunload', e => {
    if (editDirty) { e.preventDefault(); e.returnValue = ''; }
  });

  // Keep tabs in sync: another tab may add sets, answer, or submit.
  window.addEventListener('storage', e => {
    if (e.key !== STORE_KEY && e.key !== ACTIVE_KEY && e.key !== null) return;
    db = loadDb();
    const path = routePath();
    if (editDirty || path === '/add') { refreshChrome(); return; }
    if (path.startsWith('/attempt/') && e.key === ACTIVE_KEY) {
      const a = getActive();
      const set = findSet(decodeURIComponent(path.split('/')[2]));
      if (a && set && a.setId === set.id && $('#qpane')) { drawQuestion(set); return; }
    }
    render();
  });

  // Keyboard shortcuts on the attempt screen.
  document.addEventListener('keydown', e => {
    if (!routePath().startsWith('/attempt/') || !$('#qpane')) return;
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const a = getActive();
    const set = a && findSet(a.setId);
    if (!set) return;
    const q = set.questions[curIndex(set, a)];
    if (e.key === 'ArrowRight') { e.preventDefault(); goTo(set, curIndex(set, a) + 1); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(set, curIndex(set, a) - 1); return; }
    const byLetter = q.options.find(o => o.key.toLowerCase() === e.key.toLowerCase());
    if (byLetter) { e.preventDefault(); choose(set, byLetter.key); }
  });

  // Recheck the clock straight away when the tab becomes visible again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  setInterval(tick, 250);

  render();
})();
