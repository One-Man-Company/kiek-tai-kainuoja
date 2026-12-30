(function () {
  const params = new URLSearchParams(location.search);
  const room = GP.cleanRoom(params.get('room') || '');
  const $ = (id) => document.getElementById(id);
  const esc = GP.escapeHTML;

  const els = {
    live: $('screenLive'), room: $('screenRoom'), stageChip: $('screenStageChip'),
    timer: $('screenTimer'), timerNum: $('screenTimerNum'),
    views: { lobby: $('viewLobby'), question: $('viewQuestion'), reveal: $('viewReveal'), break: $('viewBreak'), final: $('viewFinal') },
    wait: $('screenWait'), waitBig: $('waitBig'), waitSub: $('waitSub'), waitForm: $('screenRoomForm'), waitInput: $('screenRoomInput'),
    pause: $('screenPause')
  };

  if (room.length !== 4) {
    els.room.innerHTML = 'Kambarys <b>—</b>';
    els.waitBig.textContent = 'ĮVESK KAMBARIO KODĄ';
    els.waitSub.textContent = 'Arba atidaryk šį ekraną iš organizatoriaus valdymo.';
    els.waitForm.classList.remove('hidden');
    els.waitForm.style.display = 'flex';
    els.waitInput.addEventListener('input', () => { els.waitInput.value = GP.cleanRoom(els.waitInput.value); });
    els.waitForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const r = GP.cleanRoom(els.waitInput.value);
      if (r.length === 4) location.href = 'screen.html?room=' + encodeURIComponent(r);
      else els.waitInput.focus();
    });
    els.live.style.display = 'none';
    return;
  }

  const T = GP.topics(room);
  els.room.innerHTML = 'Kambarys <b>' + esc(room) + '</b>';
  let state = null;
  let lastHostSeen = 0;
  let lastPhase = null;
  let renderedQid = null;
  let waitForHostShown = true;
  let lobbyShellRoom = null;
  let qrCache = '';
  let sparseWait = false; // missing initial state vs. lost host
  let client;

  // For the waiting overlay, show "laukiama" until the first state, then hide.
  function showWait(big, sub) {
    els.waitBig.textContent = big;
    els.waitSub.textContent = sub;
    els.wait.classList.add('show');
    waitForHostShown = true;
  }
  function hideWait() {
    els.wait.classList.remove('show');
    waitForHostShown = false;
  }

  function setView(phase) {
    for (const k in els.views) els.views[k].classList.toggle('active', k === phase);
  }

  function boardRows(list, opts) {
    opts = opts || {};
    const start = opts.start || 0;
    return (list || []).map((r, idx) => {
      const rank = start + idx + 1;
      const lp = Number(r.lastPoints) || 0;
      const gainText = lp > 0 ? '+' + lp : '0';
      const gainCls = lp === 3 ? ' g3' : lp === 2 ? ' g2' : lp === 1 ? ' g1' : '';
      const hide = opts.hideGain ? ' hide-gain' : '';
      const topCls = rank <= 3 ? ' r' + rank : '';
      const sub = [];
      if (r.answered && r.guessCents) sub.push('spėjimas ' + GP.formatEUR(r.guessCents));
      else if (r.answered === false) sub.push('neatsakė');
      if (opts.showDiff && r.diffCents !== undefined && r.diffCents !== null) sub.push('skirtis ' + GP.formatEUR(r.diffCents));
      return `<div class="lb-row${topCls}${hide}">
        <span class="lb-rank">${rank}</span>
        <span class="lb-info"><span class="lb-name">${esc(r.name)}</span>${sub.length ? `<span class="lb-sub">${esc(sub.join(' · '))}</span>` : ''}</span>
        <span class="lb-gain${gainCls}">${gainText}</span>
        <span class="lb-total">${Number(r.score) || 0}<small> tšk.</small></span>
      </div>`;
    }).join('');
  }
  function listCols(n) {
    if (n > 24) return ' cols-2 dense';
    if (n > 10) return ' cols-2';
    return '';
  }

  // ---------- LOBBY ----------
  function renderLobby() {
    const players = state.players || [];
    if (lobbyShellRoom !== room) {
      lobbyShellRoom = room;
      const url = GP.playerUrl(room);
      qrCache = GP.makeQR(url);
      els.views.lobby.innerHTML = `
        <div class="lobby-copy">
          <span class="kicker">Prisijunk dabar · tereikia tik vardo</span>
          <h1>KIEK TAI <span class="gold">KAINUOJA</span>?!</h1>
          <p class="lobby-lead">100 neįtikėtinų daiktų iš Lietuvos parduotuvių. Pamatysi daiktą, jo gamintoją ir pardavėją — per 20 sekundžių spėk, kiek jis kainuoja.</p>
          <div class="lobby-rules">
            <div class="rule-card"><b>20 s</b><span>vienam daiktui</span></div>
            <div class="rule-card"><b>3 · 2 · 1</b><span>arčiausias · antras · trečias</span></div>
            <div class="rule-card"><b>5 × 20</b><span>etapai ir pertraukos</span></div>
          </div>
          <div class="lobby-players-head"><b>Žaidėjai</b><span id="lobbyCount"></span></div>
          <div class="lobby-players" id="lobbyPlayers"></div>
          <div class="lobby-joinline">Kambario kodas <b>${esc(room)}</b> · Prisijungti: nuskenuok QR arba eik į <b>play.html</b></div>
        </div>
        <div class="qr-panel">
          <div class="qr-card">
            <div class="qr-caption">Nuskenuok ir prisijunk</div>
            <div class="qr-image">${qrCache || '<div style="padding:30px;color:#333">QR kodas kraunasi…</div>'}</div>
            <div class="qr-code">${esc(room)}</div>
          </div>
          <div class="qr-hint">Telefonu nuskenuok QR kodą ir įvesk <b>tik savo vardą</b>.<br>Organizatorius paleis žaidimą, kai susirinksite.</div>
        </div>`;
    }
    const countEl = $('lobbyCount');
    const listEl = $('lobbyPlayers');
    if (countEl) countEl.textContent = players.length + (players.length === 1 ? ' prisijungęs' : ' prisijungę');
    if (listEl) {
      listEl.innerHTML = players.length
        ? players.map(p => `<span class="player-pill"><span class="dot" style="background:${GP.avatarColor(p.name)}">${esc(GP.initials(p.name))}</span>${esc(p.name)}</span>`).join('')
        : '<span class="lobby-empty">Dar niekas neprisijungė — parodyk QR kodą žaidėjams.</span>';
    }
  }

  // ---------- QUESTION ----------
  function buildQuestionView() {
    const q = state.question;
    const imgs = (q.images || []).slice(0, 2);
    const dots = Array.from({ length: 20 }, (_, i) => {
      const inS = Number(q.inStage) || 1;
      const cls = i + 1 < inS ? 'done' : i + 1 === inS ? 'now' : '';
      return `<span class="${cls}"></span>`;
    }).join('');
    els.views.question.innerHTML = `
      <div class="screen-media">
        <div class="media-board ${imgs.length > 1 ? 'two' : 'one'}">
          ${imgs.map(src => `<img src="${esc(src)}" alt="${esc(q.name)}" draggable="false">`).join('')}
        </div>
      </div>
      <div class="screen-question-info">
        <div class="q-kicker-row">
          <span class="chip chip-gold">Klausimas ${q.n} / 100</span>
          <span class="chip">${Number(state.stage) + 1} etapas</span>
          <span class="chip chip-blue">20 sekundžių</span>
        </div>
        <h1 class="q-title">${esc(q.name)}</h1>
        <div class="q-facts">
          <div class="q-fact maker"><span class="lbl">Gamintojas</span><span class="val">${esc(q.manufacturer)}</span></div>
          <div class="q-fact"><span class="lbl">Pardavėjas</span><span class="val">${esc(q.seller)}</span></div>
        </div>
        <div class="q-prompt"><span class="prompt-icon">€</span><span>Kiek tai kainuoja? Spėkite telefonu — kuo arčiau, tuo daugiau taškų!</span></div>
        <div class="q-progress-row">
          <div class="answered-counter" id="screenAnswered"></div>
          <div class="q-dots" aria-hidden="true">${dots}</div>
        </div>
      </div>`;
  }

  function updateQuestionDynamics() {
    if (!state || state.phase !== 'question') return;
    const ans = $('screenAnswered');
    if (!ans) return;
    const answered = (state.answeredIds || []).length;
    const total = (state.players || []).length;
    if (!total) ans.innerHTML = 'Dar nėra prisijungusių žaidėjų';
    else ans.innerHTML = `Atsakė <b>${answered}</b> / ${total}`;
  }

  function renderQuestion() {
    const q = state.question;
    if (q.id !== renderedQid) {
      renderedQid = q.id;
      buildQuestionView();
    }
    updateQuestionDynamics();
  }

  // ---------- REVEAL ----------
  function renderReveal() {
    const rev = state.reveal || {};
    const q = state.question || {};
    const results = rev.results || [];
    const cols = listCols(results.length);
    const rows = boardRows(results, { showDiff: false });
    els.views.reveal.innerHTML = `
      <div class="screen-board">
        <div class="board-head">
          <h2>REZULTATAI</h2>
          <span class="chip chip-gold">${Number(state.qIndex) + 1} / 100</span>
        </div>
        <div class="board-legend">
          <span class="legend-dot"><i>+3</i> arčiausias</span>
          <span class="legend-dot"><i>+2</i> antras</span>
          <span class="legend-dot"><i>+1</i> trečias</span>
          <span class="legend-dot"><i>Σ</i> viso taškų</span>
        </div>
        <div class="board-list${cols}${results.length > 10 ? ' show-sub' : ''}">${rows || '<div class="ctrl-empty">Nėra rezultatų.</div>'}</div>
      </div>
      <div class="reveal-panel">
        <div class="price-banner">
          <div class="pb-left">
            <span class="pb-label">Tikroji kaina</span>
            <span class="pb-prod">${esc(rev.name || q.name || '')}</span>
          </div>
          <div class="pb-price">${GP.formatEUR(rev.priceCents)}</div>
        </div>
        <div class="reveal-proof-wrap">
          <div class="proof-frame">
            <img src="${esc(rev.proof || '')}" alt="Pigu.lt kainos ekrano nuotrauka: ${esc(rev.name || q.name || '')}" loading="eager">
          </div>
          <div class="proof-strip">
            <div class="ps-left">
              <span class="ps-title">${esc(rev.sourceTitle || rev.name || q.name || '')}</span>
              <span class="ps-sub">Gamintojas: ${esc(q.manufacturer || '—')} · Pardavėjas: ${esc(q.seller || '—')} · Kaina patikrinta 2026-12-30</span>
            </div>
            <a href="${esc(rev.sourceUrl || '#')}" target="_blank" rel="noopener">Pirkti / šaltinis ↗</a>
          </div>
        </div>
      </div>`;
  }

  // ---------- BREAK ----------
  function renderBreak() {
    const br = state.break || {};
    const completed = Number(br.stageCompleted) || Number(state.stage) + 1 || 1;
    const nextStage = Number(br.nextStage) || Math.min(5, completed + 1);
    const list = state.leaderboard || br.leaderboard || [];
    const cols = listCols(list.length);
    const track = Array.from({ length: 5 }, (_, i) => {
      const st = i + 1;
      const cls = st <= completed ? 'done' : st === nextStage ? 'now' : '';
      return `<span class="stage-dot ${cls}"></span>`;
    }).join('');
    els.views.break.innerHTML = `
      <div class="break-copy">
        <span class="kicker">${completed} etapas baigtas</span>
        <h1>PERTRAUKA</h1>
        <p>Laikas atsikvėpti ir pasikalbėti. Organizatorius netrukus paleis <b>${nextStage} etapą</b> — dar ${5 - completed} priešakyje.</p>
        <div class="break-next">Kitas: <b>${nextStage} etapas</b> · klausimai ${Number(br.nextQIndex) + 1}–${Math.min(100, Number(br.nextQIndex) + 20)}</div>
        <div class="stage-track" aria-label="Etapų eiga">${track}</div>
      </div>
      <div class="screen-board break-board">
        <div class="board-head">
          <h2>TARPINĖ LENTELĖ</h2>
          <span class="chip">${(state.players || []).length} žaidėjų</span>
        </div>
        <div class="board-legend">
          <span class="legend-dot"><i>+3</i> praėjusio klausimo taškai</span>
          <span class="legend-dot"><i>Σ</i> viso taškų</span>
        </div>
        <div class="board-list${cols}">${boardRows(list) || '<div class="ctrl-empty">Dar niekas neturi taškų.</div>'}</div>
      </div>`;
  }

  // ---------- FINAL ----------
  function renderFinal() {
    const fin = state.final || {};
    const list = fin.leaderboard || state.leaderboard || [];
    const top3 = list.slice(0, 3);
    const rest = list.slice(3);
    const order = top3.length >= 3 ? [1, 0, 2] : top3.length === 2 ? [1, 0] : [0];
    const podium = order.map(i => {
      const r = top3[i];
      const place = i + 1;
      return `<div class="podium-card p${place}">
        <div class="podium-place">${place === 1 ? '🥇 1' : place === 2 ? '🥈 2' : '🥉 3'}</div>
        <div class="podium-name">${esc(r.name)}</div>
        <div class="podium-score">${Number(r.score) || 0} <span>taškų</span></div>
      </div>`;
    }).join('');
    const cols = listCols(rest.length);
    els.views.final.innerHTML = `
      <div class="final-head">
        <span class="kicker">Ačiū už žaidimą · 100 daiktų įveikti</span>
        <h1>GALUTINIAI REZULTATAI</h1>
      </div>
      <div class="podium" style="${top3.length < 3 ? 'grid-template-columns:repeat(' + Math.max(1, top3.length) + ',minmax(0,1fr));width:min(760px,90%)' : ''}">${podium}</div>
      ${rest.length ? `<div class="final-rest">
        <div class="board-head" style="margin-bottom:6px"><h2 style="font-size:clamp(16px,1.3vw,24px)">Kiti žaidėjai</h2><span class="chip">${list.length} iš viso</span></div>
        <div class="board-list${cols}">${boardRows(rest, { start: 3 })}</div>
      </div>` : ''}`;
  }

  function headerForPhase() {
    if (!state) return;
    if (state.phase === 'question') {
      const q = state.question;
      els.stageChip.textContent = `${Number(state.stage) + 1} etapas · klausimas ${q.inStage}/20`;
    } else if (state.phase === 'reveal') {
      els.stageChip.textContent = `${Number(state.stage) + 1} etapas · rezultatai`;
    } else if (state.phase === 'break') {
      els.stageChip.textContent = `${Number((state.break || {}).stageCompleted) || Number(state.stage) + 1} etapas baigtas`;
    } else if (state.phase === 'final') {
      els.stageChip.textContent = 'Galutiniai rezultatai';
    } else {
      els.stageChip.textContent = '5 etapai · 100 daiktų';
    }
  }

  function renderState() {
    if (!state) return;
    const phase = state.phase;
    setView(phase);
    headerForPhase();
    switch (phase) {
      case 'lobby': renderedQid = null; renderLobby(); break;
      case 'question': renderQuestion(); break;
      case 'reveal': renderedQid = null; renderReveal(); break;
      case 'break': renderedQid = null; renderBreak(); break;
      case 'final': renderedQid = null; renderFinal(); break;
      default: break;
    }
    lastPhase = phase;
    updateFrame();
  }

  function updateFrame() {
    if (!state) return;
    const now = Date.now();
    const offline = lastHostSeen ? (now - lastHostSeen > 9000) : false;
    els.live.classList.toggle('offline', offline);
    els.live.textContent = offline ? 'BE RYŠIO' : 'LIVE';

    if (state.phase === 'question') {
      els.timer.classList.add('on');
      const rem = GP.remainingMs(state);
      const sec = rem <= 0 ? 0 : Math.ceil(rem / 1000);
      els.timerNum.textContent = String(Math.min(20, sec));
      els.timer.classList.toggle('danger', !state.paused && sec <= 5);
      els.timer.classList.toggle('paused', !!state.paused);
    } else {
      els.timer.classList.remove('on', 'danger', 'paused');
    }
    const pausedNow = !!state.paused && (state.phase === 'question' || state.phase === 'break');
    els.pause.classList.toggle('show', pausedNow);

    const lost = hasStateOnce && lastHostSeen && (now - lastHostSeen > 18000);
    if (lost) {
      if (!waitForHostShown) showWait('LAUKIAMA ORGANIZATORIAUS', 'Ryšys atsinaujins automatiškai…');
    } else if (hasStateOnce) {
      if (waitForHostShown) hideWait();
    }
  }

  let hasStateOnce = false;

  client = GP.connectMQTT('gp-screen-' + room + '-' + Math.random().toString(36).slice(2, 6), {
    onConnect() {
      client.subscribe([T.state, T.hb], { qos: 0 });
      if (!hasStateOnce) {
        showWait('LAUKIAMA ORGANIZATORIAUS', 'Atidarykite organizatoriaus valdymą ir paleiskite žaidimą…');
      }
    },
    onReconnect() {},
    onOffline() {},
    onError() {}
  });

  client.on('message', (topic, payload) => {
    let data = null;
    try { data = JSON.parse(payload.toString()); } catch (e) { return; }
    if (!data) return;
    lastHostSeen = Date.now();
    if (topic === T.state) {
      if (hasStateOnce && state && data.rev === state.rev && data.phase === state.phase) {
        // Same revision = periodic authoritative resend; keep the DOM stable.
        if (!waitForHostShown) updateFrame(); else updateFrame();
        return;
      }
      state = GP.applyStateClock(data);
      hasStateOnce = true;
      hideWait();
      renderState();
      updateFrame();
    }
    if (topic === T.hb) updateFrame();
  });

  setInterval(updateFrame, 100);

  if (!hasStateOnce) {
    showWait('LAUKIAMA ORGANIZATORIAUS', 'Atidarykite organizatoriaus valdymą ir paleiskite žaidimą…');
  }
})();
