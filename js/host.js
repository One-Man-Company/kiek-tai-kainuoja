(function () {
  // Hardcoded organizer password — as requested.
  const HOST_PASSWORD = 'secret123';
  const AUTH_KEY = 'gp_host_auth';
  const $ = (id) => document.getElementById(id);
  const esc = GP.escapeHTML;

  const els = {
    loginView: $('loginView'), hostApp: $('hostApp'), loginForm: $('loginForm'), pwInput: $('pwInput'),
    pwToggle: $('pwToggle'), pwError: $('pwError'), loginBtn: $('loginBtn'),
    roomCode: $('roomCode'), copyPlayerBtn: $('copyPlayerBtn'), openQrBtn: $('openQrBtn'),
    screenFrame: $('screenFrame'), openScreenLink: $('openScreenLink'), screenLinkSmall: $('screenLinkSmall'),
    logoutBtn: $('logoutBtn'), hostLive: $('hostLive'),
    ctrlPhase: $('ctrlPhase'), ctrlQnum: $('ctrlQnum'), ctrlQuestionBlock: $('ctrlQuestionBlock'),
    ctrlTimerBox: $('ctrlTimerBox'), ctrlTimer: $('ctrlTimer'), ctrlPlayers: $('ctrlPlayers'), ctrlAnswered: $('ctrlAnswered'),
    ctrlMiniBoard: $('ctrlMiniBoard'), ctrlActions: $('ctrlActions'), ctrlHint: $('ctrlHint'),
    qrModal: $('qrModal'), qrModalImage: $('qrModalImage'), qrModalCode: $('qrModalCode'), qrModalClose: $('qrModalClose')
  };

  const DURATION_MS = 20000;
  const TOTAL = 100, PER_STAGE = 20, STAGES = 5;

  let meta = null;
  let questions = null; // array
  let dataLoaded = false;
  let entered = false;

  let room = '';
  let T = null;
  let client = null;
  let hostConnected = false;
  let hostReady = false;
  let h = null;
  let answers = {};
  let rrIndex = -1;
  let tickStarted = false;
  let lastBroadcast = 0;

  // ---------- persistence helpers ----------
  function sessionGet(key) { try { return sessionStorage.getItem(key); } catch (e) { return null; } }
  function sessionSet(key, val) { try { sessionStorage.setItem(key, val); } catch (e) {} }
  function sessionRemove(key) { try { sessionStorage.removeItem(key); } catch (e) {} }

  function savedKey(r) { return 'gp_host_' + r; }
  function saveHost() {
    if (!room || !h) return;
    try { GP.localSet(savedKey(room), JSON.stringify({ v: 1, host: h, answers })); } catch (e) {}
  }
  function loadSaved(r) {
    const raw = GP.localGet(savedKey(r), '');
    if (!raw) return null;
    try {
      const obj = JSON.parse(raw);
      if (!obj || !obj.host || obj.host.room !== r) return null;
      return obj;
    } catch (e) { return null; }
  }

  function blankHost() {
    return {
      hostId: GP.uuid(), room, rev: 0, phase: 'lobby', stage: 0, qIndex: 0,
      question: null, startedAt: null, endsAt: null, serverNow: 0,
      paused: false, remainingMs: null, players: [], answeredIds: [],
      reveal: null, break: null, final: null, leaderboard: [], lastPoints: {}
    };
  }
  function publicQ(q) {
    return {
      id: q.id, n: q.n, stage: q.stage, inStage: q.inStage, name: q.name,
      manufacturer: q.manufacturer, seller: q.seller, images: (q.images || []).slice(0, 2)
    };
  }
  function normalizeRestored(host, r) {
    const base = blankHost();
    base.hostId = host.hostId || base.hostId;
    base.room = r;
    const merged = Object.assign(base, host, { room: r });
    merged.players = Array.isArray(merged.players) ? merged.players : [];
    merged.answeredIds = Array.isArray(merged.answeredIds) ? merged.answeredIds : [];
    merged.lastPoints = merged.lastPoints && typeof merged.lastPoints === 'object' ? merged.lastPoints : {};
    merged.leaderboard = Array.isArray(merged.leaderboard) ? merged.leaderboard : [];
    if (merged.phase === 'question') {
      const q = questions && questions[merged.qIndex];
      if (!q) { merged.phase = 'lobby'; merged.question = null; }
      else if (!merged.question || merged.question.id !== q.id) merged.question = publicQ(q);
    }
    if (merged.phase === 'reveal' && !merged.reveal) merged.phase = 'lobby';
    if (merged.phase === 'break' && !merged.break) merged.phase = 'lobby';
    if (merged.phase === 'final' && !merged.final) merged.phase = 'lobby';
    return merged;
  }

  function bump() { h.rev = (h.rev || 0) + 1; }
  function publishState() {
    if (!h || !T) return;
    h.serverNow = Date.now();
    try {
      const payload = JSON.parse(JSON.stringify(h));
      if (client) GP.publishJSON(client, T.state, payload, { qos: 0, retain: true });
    } catch (e) {}
    saveHost();
  }
  function publishHeartbeat() {
    if (!client || !hostConnected || !hostReady || !T || !h) return;
    GP.publishJSON(client, T.hb, { hostId: h.hostId, room, ts: Date.now() });
  }
  function sendNotice(to, type) {
    if (!client || !T) return;
    GP.publishJSON(client, T.notice, { to, type });
  }

  // ---------- derived ----------
  function makeLeaderboard() {
    const lp = h.lastPoints || {};
    return h.players.map(p => ({
      playerId: p.id, name: p.name, score: Number(p.score) || 0, lastPoints: Number(lp[p.id]) || 0
    })).sort((a, b) => (b.score - a.score) || (b.lastPoints - a.lastPoints) || a.name.localeCompare(b.name, 'lt'));
  }
  function currentBoardForHost() {
    if (!h) return [];
    if (h.phase === 'reveal' && h.reveal) return h.reveal.results || [];
    if (h.phase === 'break' || h.phase === 'final') return h.leaderboard || [];
    return [];
  }

  // ---------- game state transitions ----------
  function beginQuestion(index) {
    if (!questions || index < 0 || index >= questions.length) return;
    const q = questions[index];
    h.phase = 'question';
    h.stage = Math.floor(index / PER_STAGE);
    h.qIndex = index;
    h.question = publicQ(q);
    h.startedAt = Date.now();
    h.endsAt = h.startedAt + (meta && meta.durationMs ? meta.durationMs : DURATION_MS);
    h.paused = false;
    h.remainingMs = null;
    h.answeredIds = [];
    if (!answers[q.id]) answers[q.id] = {};
    h.reveal = null;
    h.break = null;
    h.final = null;
    // Show current cumulative standings to the host in the mini board
    h.leaderboard = makeLeaderboard();
    bump();
    publishState();
    renderHost();
  }

  function revealQuestion(reason) {
    if (!h || h.phase !== 'question') return;
    const q = questions[h.qIndex];
    if (!q) return;
    const ans = answers[q.id] || {};
    const entries = h.players.map(p => {
      const a = ans[p.id];
      return {
        playerId: p.id, name: p.name,
        guessCents: a ? a.guessCents : null,
        ts: a ? a.ts : null,
        diffCents: a ? Math.abs(a.guessCents - q.priceCents) : null
      };
    });
    const participants = entries.filter(e => e.guessCents !== null)
      .sort((a, b) => (a.diffCents - b.diffCents) || (a.ts - b.ts) || a.name.localeCompare(b.name, 'lt'));

    // Competition ranking: equal distance shares the higher rank (1, 1, 3 ...)
    let prevDiff = null, prevRank = 0;
    participants.forEach((e, i) => {
      if (prevDiff !== null && e.diffCents === prevDiff) e.rank = prevRank;
      else { e.rank = i + 1; prevRank = e.rank; prevDiff = e.diffCents; }
      e.points = e.rank <= 3 ? (4 - e.rank) : 0;
    });
    const byId = new Map(participants.map(e => [e.playerId, e]));

    h.players.forEach(p => {
      const e = byId.get(p.id);
      p.score = (Number(p.score) || 0) + (e ? e.points : 0);
    });

    const results = h.players.map(p => {
      const e = byId.get(p.id);
      return {
        playerId: p.id, name: p.name, score: Number(p.score) || 0,
        lastPoints: e ? e.points : 0,
        guessCents: e ? e.guessCents : null,
        diffCents: e ? e.diffCents : null,
        rank: e ? e.rank : null,
        answered: !!e
      };
    }).sort((a, b) => (b.score - a.score) || (b.lastPoints - a.lastPoints) || ((a.rank || 99) - (b.rank || 99)) || a.name.localeCompare(b.name, 'lt'));

    h.lastPoints = {};
    results.forEach(r => { h.lastPoints[r.playerId] = r.lastPoints; });
    h.reveal = {
      qIndex: h.qIndex, questionId: q.id, priceCents: q.priceCents, proof: q.proof,
      sourceUrl: q.sourceUrl, sourceName: q.sourceName, sourceTitle: q.sourceTitle,
      name: q.name, reason: reason || 'time', results,
      answeredCount: participants.length, totalPlayers: h.players.length
    };
    h.leaderboard = results;
    h.phase = 'reveal';
    h.paused = false;
    h.remainingMs = null;
    h.endsAt = null;
    h.startedAt = null;
    h.answeredIds = Object.keys(ans);
    bump();
    publishState();
    renderHost();
  }

  function togglePause() {
    if (!h) return;
    if (h.phase === 'question') {
      if (h.paused) {
        h.paused = false;
        h.endsAt = Date.now() + Math.max(0, Number(h.remainingMs) || 0);
        h.remainingMs = null;
        bump(); publishState(); renderHost();
      } else {
        const rem = Math.max(0, h.endsAt - Date.now());
        if (rem <= 0) { revealQuestion('time'); return; }
        h.paused = true;
        h.remainingMs = rem;
        bump(); publishState(); renderHost();
      }
    } else if (h.phase === 'break') {
      h.paused = !h.paused;
      bump(); publishState(); renderHost();
    }
  }

  function finishGame() {
    const lb = makeLeaderboard();
    h.phase = 'final';
    h.final = { leaderboard: lb };
    h.leaderboard = lb;
    h.reveal = null;
    h.break = null;
    h.question = null;
    h.paused = false;
    h.endsAt = null;
    h.startedAt = null;
    h.remainingMs = null;
    bump(); publishState(); renderHost();
  }

  function hostNext() {
    if (!h) return;
    if (h.phase === 'lobby') {
      if (!h.players.length && !window.confirm('Nėra prisijungusių žaidėjų. Pradėti žaidimą vis tiek?')) return;
      beginQuestion(0);
      return;
    }
    if (h.phase === 'reveal') {
      const nextIndex = Number(h.qIndex) + 1;
      if (nextIndex >= TOTAL) { finishGame(); return; }
      if (nextIndex % PER_STAGE === 0) {
        const completed = nextIndex / PER_STAGE;
        const lb = makeLeaderboard();
        h.phase = 'break';
        h.stage = completed - 1;
        h.break = { stageCompleted: completed, nextStage: completed + 1, nextQIndex: nextIndex, leaderboard: lb };
        h.leaderboard = lb;
        h.reveal = null;
        h.question = null;
        h.paused = false;
        h.endsAt = null;
        h.startedAt = null;
        h.remainingMs = null;
        bump(); publishState(); renderHost();
        return;
      }
      beginQuestion(nextIndex);
      return;
    }
    if (h.phase === 'break') {
      const n = h.break && Number(h.break.nextQIndex);
      if (Number.isInteger(n) && n < TOTAL) beginQuestion(n);
      return;
    }
  }

  function startNewGame() {
    if (!h) return;
    if (['question', 'reveal', 'break'].includes(h.phase)) {
      if (!window.confirm('Pradėti naują žaidimą? Dabartiniai rezultatai liks sename kambaryje.')) return;
    }
    let nr;
    do { nr = GP.makeRoom(); } while (nr === room);
    if (client) {
      try { client.unsubscribe([T.join, T.answer]); } catch (e) {}
    }
    room = nr;
    T = GP.topics(room);
    h = blankHost();
    answers = {};
    hostReady = true;
    setupRoomUI();
    try { history.replaceState(null, '', '?room=' + room); } catch (e) {}
    if (client) {
      try { client.subscribe([T.join, T.answer], { qos: 0 }); } catch (e) {}
    }
    bump(); publishState(); publishHeartbeat(); renderHost();
    GP.toast('Sukurtas naujas kambarys ' + room, 'ok');
  }

  // ---------- MQTT ----------
  function ensureClient() {
    if (client) return;
    client = GP.connectMQTT('gp-host-' + GP.uuid().slice(0, 14), {
      onConnect() {
        hostConnected = true;
        updateHostLive();
        if (hostReady && T) {
          try { client.subscribe([T.join, T.answer], { qos: 0 }); } catch (e) {}
          publishState();
          publishHeartbeat();
        }
      },
      onReconnect() { hostConnected = false; updateHostLive(); },
      onOffline() { hostConnected = false; updateHostLive(); },
      onClose() { hostConnected = false; updateHostLive(); },
      onError(err) { hostConnected = false; updateHostLive(); console.warn('MQTT', err && err.message); }
    });
    client.on('message', (topic, payload) => {
      if (!hostReady || !h || !T) return;
      if (topic !== T.join && topic !== T.answer) return;
      let data = null;
      try { data = JSON.parse(payload.toString()); } catch (e) { return; }
      if (!data) return;
      if (data.room && GP.cleanRoom(data.room) !== room) return;
      if (topic === T.join) handleJoin(data);
      else if (topic === T.answer) handleAnswer(data);
    });
  }
  function updateHostLive() {
    if (!els.hostLive) return;
    els.hostLive.classList.toggle('offline', !hostConnected);
    els.hostLive.textContent = hostConnected ? 'LIVE' : 'BE RYŠIO';
  }

  function handleJoin(d) {
    const name = GP.cleanName(d.name);
    const pid = String(d.playerId || '');
    if (!name || !pid || pid.length > 90) return;
    const existing = h.players.find(p => p.id === pid);
    if (existing) {
      // same device reconnecting — acknowledge with fresh state
      if (GP.normName(existing.name) !== GP.normName(name)) {
        if (h.players.some(p => p.id !== pid && GP.normName(p.name) === GP.normName(name))) {
          sendNotice(pid, 'name_taken'); return;
        }
        existing.name = name;
        if (h.reveal && Array.isArray(h.reveal.results)) {
          const r = h.reveal.results.find(x => x.playerId === pid); if (r) r.name = name;
        }
        if (h.leaderboard) { const r = h.leaderboard.find(x => x.playerId === pid); if (r) r.name = name; }
      }
      bump(); publishState(); renderHost();
      return;
    }
    if (h.phase === 'final') { sendNotice(pid, 'finished'); return; }
    if (h.players.some(p => GP.normName(p.name) === GP.normName(name))) {
      sendNotice(pid, 'name_taken'); return;
    }
    h.players.push({ id: pid, name, score: 0, joinedAt: Date.now() });
    h.players.sort((a, b) => a.joinedAt - b.joinedAt);
    if (h.phase === 'break') {
      h.leaderboard = makeLeaderboard();
      if (h.break) h.break.leaderboard = h.leaderboard;
    }
    bump(); publishState(); renderHost();
  }

  function handleAnswer(d) {
    if (h.phase !== 'question' || h.paused || !h.question) return;
    const q = questions[h.qIndex];
    if (!q || d.qid !== q.id) return;
    if (Date.now() > h.endsAt + 250) return;
    const pid = String(d.playerId || '');
    if (!h.players.some(p => p.id === pid)) return;
    const cents = Number(d.guessCents);
    if (!Number.isInteger(cents) || cents < 1 || cents > 9999999) return;
    if (!answers[q.id]) answers[q.id] = {};
    if (answers[q.id][pid]) return;
    answers[q.id][pid] = { guessCents: cents, ts: Date.now() };
    if (!h.answeredIds.includes(pid)) h.answeredIds.push(pid);
    const all = h.players.length > 0 && h.players.every(p => answers[q.id][p.id]);
    if (all) { revealQuestion('all'); return; }
    bump(); publishState(); renderHost();
  }

  // ---------- host UI ----------
  function updateTimerUI() {
    if (!h) return;
    const box = els.ctrlTimerBox, el = els.ctrlTimer;
    if (!box || !el) return;
    if (h.phase === 'question') {
      const rem = h.paused ? Math.max(0, Number(h.remainingMs) || 0) : Math.max(0, h.endsAt - Date.now());
      const sec = rem <= 0 ? 0 : Math.ceil(rem / 1000);
      el.textContent = String(Math.min(20, sec));
      box.classList.toggle('danger', !h.paused && sec <= 5);
      box.classList.toggle('paused', !!h.paused);
    } else {
      el.textContent = '—';
      box.classList.remove('danger', 'paused');
    }
  }

  function hostTick() {
    if (!hostReady || !h) return;
    if (h.phase === 'question' && !h.paused && h.endsAt && Date.now() >= h.endsAt) {
      revealQuestion('time');
      return;
    }
    updateTimerUI();
    // Public EMQX brokers do not persist retained messages, so re-broadcast the current
    // authoritative state periodically with the same rev. Clients skip DOM rebuilds
    // when the revision is unchanged; this makes late joins / refreshes instant.
    if (h && Date.now() - lastBroadcast > 1200) {
      lastBroadcast = Date.now();
      publishState();
    }
  }

  function renderHost() {
    if (!h) return;
    updateTimerUI();
    const players = h.players || [];
    const phase = h.phase;
    const q = h.question;
    let phaseLabel = 'LOBY', qnum = '', questionHTML = '', hint = '', actions = '';
    let metricsAnswered = '—';

    if (phase === 'lobby') {
      phaseLabel = 'LOBY · LAUKIAMA STARTO';
      qnum = players.length + (players.length === 1 ? ' žaidėjas' : ' žaidėjų');
      questionHTML = `<div class="ctrl-empty">${players.length
        ? 'Parodyk QR ekrane — žaidėjai jungiasi vardais. Paspausk „Pradėti žaidimą“, kai būsite pasiruošę.'
        : 'Dar niekas neprisijungė. Parodyk QR kodą ekrane arba telefone ir pakviesk žaidėjus.'}</div>`;
      actions = `<button class="btn btn-primary btn-lg" data-action="start">▶ Pradėti žaidimą</button>`;
      hint = `<b>Pirmas klausimas prasidės iškart paspaudus.</b> 100 daiktų · 5 etapai po 20 · 20 sek. klausimui. Žaidėjai gali jungtis ir vėliau — nors geriausia prieš startą.`;
      metricsAnswered = '—';
    } else if (phase === 'question') {
      phaseLabel = h.paused ? 'PAUZĖ' : 'KLAUSIMAS';
      qnum = `${q.n} / ${TOTAL}`;
      const first = q.images && q.images[0];
      questionHTML = `<img class="ctrl-thumb" src="${esc(first || '')}" alt=""><div class="ctrl-qtext"><p class="ctrl-qname">${esc(q.name)}</p><p class="ctrl-qmeta">Gamintojas: ${esc(q.manufacturer)}<br>Pardavėjas: ${esc(q.seller)}</p></div>`;
      metricsAnswered = `${(h.answeredIds || []).length}/${players.length}`;
      if (h.paused) {
        const sec = Math.ceil((Number(h.remainingMs) || 0) / 1000);
        actions = `<button class="btn btn-primary btn-lg" data-action="pause">▶ Tęsti laiką</button>`;
        hint = `<b>Pauzė.</b> Laikas sustabdytas ties ${sec} s. Žaidėjai negali siųsti atsakymų, ekranas rodo „Pauzė“. Paspausk „Tęsti laiką“, kai būsite pasiruošę.`;
      } else {
        actions = `<button class="btn btn-coral btn-lg" data-action="revealNow">Parodyti atsakymus dabar</button><button class="btn btn-ghost" data-action="pause">⏸ Pauzė</button>`;
        hint = `<b>Kai atsakys visi žaidėjai arba baigsis 20 s, atsakymai parodomi automatiškai.</b> Norėdamas sustabdyti laiką diskusijai, spausk „Pauzė“.`;
      }
    } else if (phase === 'reveal') {
      const rev = h.reveal || {};
      phaseLabel = 'ATSAKYMAI · LENTELĖ';
      qnum = `${Number(h.qIndex) + 1} / ${TOTAL}`;
      if (q) {
        questionHTML = `<img class="ctrl-thumb" src="${esc((q.images || [])[0] || '')}" alt=""><div class="ctrl-qtext"><p class="ctrl-qname">${esc(q.name)}</p><p class="ctrl-qmeta">Tikroji kaina: <b style="color:var(--gold)">${GP.formatEUR(rev.priceCents)}</b> · ${esc(rev.sourceName || 'pigu.lt')}</p></div>`;
      }
      metricsAnswered = `${rev.answeredCount || 0}/${players.length}`;
      actions = `<button class="btn btn-primary btn-lg" data-action="next">Kitas klausimas →</button>`;
      hint = `Kitas klausimas: <b>${Number(h.qIndex) + 1 + 1} / ${TOTAL}</b>. Paspausk, kai žaidėjai pamatys kainą ir lentelę.`;
    } else if (phase === 'break') {
      const br = h.break || {};
      phaseLabel = 'PERTRAUKA';
      qnum = `po ${br.stageCompleted || 1} etapo`;
      questionHTML = `<div class="ctrl-empty">☕ <b>${br.stageCompleted || 1} etapas baigtas.</b> Diskusijų pertrauka prieš ${br.nextStage || 2} etapą (klausimai ${Number(br.nextQIndex) + 1}–${Math.min(TOTAL, Number(br.nextQIndex) + PER_STAGE)}).</div>`;
      actions = `<button class="btn btn-primary btn-lg" data-action="next">▶ Tęsti — ${br.nextStage || 2} etapas</button><button class="btn btn-ghost" data-action="pause">${h.paused ? '▶ Nuimti pauzę' : '⏸ Pauzė'}</button>`;
      hint = `<b>Pertrauka skirta pailsėti ir pasikalbėti.</b> Ekrane rodoma tarpinė lentelė. Kai būsite pasiruošę, spausk „Tęsti“. Pauzė dar labiau sustabdys ekraną.`;
    } else if (phase === 'final') {
      const fin = h.final || {};
      const lb = fin.leaderboard || h.leaderboard || [];
      phaseLabel = 'PABAIGA';
      qnum = '100 / 100';
      questionHTML = `<div class="ctrl-empty">🏆 <b>Žaidimas baigtas.</b> ${lb[0] ? `Laimėtojas — ${esc(lb[0].name)} (${lb[0].score} tšk.)` : 'Rezultatų nėra.'} Ekrane rodoma galutinė lentelė.</div>`;
      actions = `<button class="btn btn-primary btn-lg" data-action="newGame">Naujas žaidimas</button>`;
      hint = `<b>Norite žaisti dar kartą?</b> Naujas žaidimas sukurs naują kambarį ir naują QR kodą. Senojo kambario rezultatai liks jo nuorodoje.`;
    }

    if (phase === 'reveal') {
      const nextIndex = Number(h.qIndex) + 1;
      const nextBtn = els.ctrlActions.querySelector('[data-action="next"]');
      // Label depends on what comes after this reveal
      if (nextBtn) {
        if (nextIndex >= TOTAL) nextBtn.textContent = '🏆 Rodyti galutinius rezultatus';
        else if (nextIndex % PER_STAGE === 0) nextBtn.textContent = `☕ Baigti ${nextIndex / PER_STAGE} etapą → pertrauka`;
        else nextBtn.textContent = 'Kitas klausimas →';
      }
      if (nextIndex >= TOTAL) hint = `<b>Paskutinis klausimas atsakytas.</b> Paspausk ir parodyk galutinę lentelę.`;
      else if (nextIndex % PER_STAGE === 0) hint = `<b>Po šio klausimo — pertrauka diskusijoms.</b> Paspausk, kad ekrane pasirodytų pertrauka ir tarpinė lentelė.`;
    }

    els.ctrlPhase.textContent = phaseLabel;
    els.ctrlQnum.textContent = qnum;
    els.ctrlQuestionBlock.innerHTML = questionHTML;
    els.ctrlPlayers.textContent = String(players.length);
    els.ctrlAnswered.textContent = metricsAnswered;
    els.ctrlActions.innerHTML = actions;
    els.ctrlHint.innerHTML = hint;

    // mini leaderboard
    const board = currentBoardForHost();
    if (board.length && (phase === 'reveal' || phase === 'break' || phase === 'final')) {
      els.ctrlMiniBoard.innerHTML = board.slice(0, 4).map((r, i) => `
        <div class="ctrl-mini-row"><span class="pos">${i + 1}</span><span class="nm">${esc(r.name)}</span><span class="sc">${Number(r.score) || 0} tšk.</span></div>`).join('')
        + (board.length > 4 ? `<div class="ctrl-empty" style="font-size:10px;padding:2px 0">…ir dar ${board.length - 4}</div>` : '');
    } else {
      els.ctrlMiniBoard.innerHTML = '';
    }

    // label on reveal button when generated
    if (phase === 'reveal') {
      const nextIndex = Number(h.qIndex) + 1;
      const btn = els.ctrlActions.querySelector('[data-action="next"]');
      if (btn) {
        if (nextIndex >= TOTAL) btn.textContent = '🏆 Rodyti galutinius rezultatus';
        else if (nextIndex % PER_STAGE === 0) btn.textContent = `☕ Baigti ${nextIndex / PER_STAGE} etapą → pertrauka`;
        else btn.textContent = 'Kitas klausimas →';
      }
    }
  }

  // ---------- setup / room UI ----------
  function setupRoomUI() {
    els.roomCode.textContent = room;
    els.qrModalCode.textContent = room;
    els.qrModalImage.innerHTML = '';
    const purl = GP.playerUrl(room);
    const surl = GP.screenUrl(room);
    els.openScreenLink.href = surl;
    els.screenLinkSmall.href = surl;
    els.screenFrame.src = surl + '&embed=1';
    els.qrModal.classList.remove('show');
  }

  function enterApp() {
    els.loginView.style.display = 'none';
    els.hostApp.style.display = 'block';
    const qs = new URLSearchParams(location.search);
    const wanted = GP.cleanRoom(qs.get('room') || '');
    let restored = null;
    if (wanted.length === 4) restored = loadSaved(wanted);
    if (restored) {
      room = wanted;
      T = GP.topics(room);
      h = normalizeRestored(restored.host, room);
      answers = restored.answers && typeof restored.answers === 'object' ? restored.answers : {};
      hostReady = true;
      setupRoomUI();
      ensureClient();
      if (client) {
        try { client.subscribe([T.join, T.answer], { qos: 0 }); } catch (e) {}
      }
      bump(); publishState(); renderHost();
      try { history.replaceState(null, '', '?room=' + room); } catch (e) {}
    } else {
      room = GP.makeRoom();
      T = GP.topics(room);
      h = blankHost();
      answers = {};
      hostReady = true;
      setupRoomUI();
      ensureClient();
      if (client) {
        try { client.subscribe([T.join, T.answer], { qos: 0 }); } catch (e) {}
      }
      bump(); publishState(); renderHost();
      try { history.replaceState(null, '', '?room=' + room); } catch (e) {}
    }
    if (!tickStarted) {
      tickStarted = true;
      setInterval(hostTick, 100);
      setInterval(publishHeartbeat, 3000);
    }
    publishHeartbeat();
  }

  // ---------- auth ----------
  function tryLogin() {
    if (!dataLoaded) { els.pwError.textContent = 'Kraunami klausimai… bandyk dar kartą po sekundės.'; return; }
    const pw = els.pwInput.value;
    if (pw !== HOST_PASSWORD) {
      els.pwError.textContent = 'Neteisingas slaptažodis. Bandyk dar kartą.';
      els.pwInput.select();
      return;
    }
    els.pwError.textContent = '';
    sessionSet(AUTH_KEY, '1');
    if (!entered) { entered = true; enterApp(); }
  }
  els.loginForm.addEventListener('submit', (e) => { e.preventDefault(); tryLogin(); });
  els.pwInput.addEventListener('input', () => { els.pwError.textContent = ''; });
  els.pwToggle.addEventListener('click', () => {
    const show = els.pwInput.type === 'password';
    els.pwInput.type = show ? 'text' : 'password';
    els.pwToggle.setAttribute('aria-label', show ? 'Slėpti slaptažodį' : 'Rodyti slaptažodį');
    els.pwToggle.textContent = show ? '🙈' : '👁';
  });
  els.logoutBtn.addEventListener('click', () => {
    sessionRemove(AUTH_KEY);
    if (client) { try { client.end(true); } catch (e) {} }
    location.href = 'index.html';
  });

  // ---------- UI actions ----------
  els.ctrlActions.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.action;
    if (act === 'start' || act === 'next') hostNext();
    else if (act === 'revealNow') { if (h && h.phase === 'question' && !h.paused) revealQuestion('manual'); }
    else if (act === 'pause' || act === 'resume') togglePause();
    else if (act === 'newGame') startNewGame();
  });

  function copyText(text, okMsg) {
    const finish = (ok) => GP.toast(ok ? (okMsg || 'Nukopijuota') : 'Nepavyko kopijuoti', ok ? 'ok' : 'error');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => finish(true)).catch(() => finish(false));
    } else {
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta); finish(ok);
      } catch (e) { finish(false); }
    }
  }
  els.copyPlayerBtn.addEventListener('click', () => copyText(GP.playerUrl(room), 'Žaidėjo nuoroda nukopijuota'));
  els.openQrBtn.addEventListener('click', () => {
    if (!room) return;
    els.qrModalCode.textContent = room;
    els.qrModalImage.innerHTML = GP.makeQR(GP.playerUrl(room)) || '<div style="padding:30px;color:#333">QR kodas neįkeltas</div>';
    els.qrModal.classList.add('show');
  });
  els.qrModalClose.addEventListener('click', () => els.qrModal.classList.remove('show'));
  els.qrModal.addEventListener('click', (e) => { if (e.target === els.qrModal) els.qrModal.classList.remove('show'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') els.qrModal.classList.remove('show'); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && hostReady && h) hostTick(); });

  // ---------- load data ----------
  fetch('data/questions.json', { cache: 'no-store' })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(data => {
      meta = data.meta || null;
      questions = data.questions || [];
      dataLoaded = questions.length === 100 && !!(meta && meta.durationMs);
      if (!dataLoaded) {
        dataLoaded = questions.length > 0;
        if (!meta) meta = { durationMs: DURATION_MS };
      }
      if (sessionGet(AUTH_KEY) === '1' && !entered) { entered = true; enterApp(); }
    })
    .catch(err => {
      els.pwError.textContent = 'Nepavyko įkelti klausimų duomenų. Patikrink internetą ir perkrauk puslapį.';
      console.error(err);
    });

  // preload fonts not necessary
  els.pwInput.focus();
})();
