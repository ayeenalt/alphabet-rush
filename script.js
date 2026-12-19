(() => {
  'use strict';
  const STAGES = 35, ROUNDS = 10, COUNT = 60, ABC = 'abcdefghijklmnopqrstuvwxyz', PRESENCE_MS = 90000;
  const $ = id => document.getElementById(id);
  const board = $('board'), canvas = $('ink'), ctx = canvas.getContext('2d');
  const lobby = $('lobby'), room = $('room'), game = $('game'), waiting = $('waiting');
  const cfg = window.ALPHABET_RUSH_FIREBASE || {};
  let auth, db, uid = '', host = false, guest = false, guestToken = '', guestGeneration = 0, stageId = '', seat = -1;
  let data = null, globalGame = null, startingGlobalGame = false, advancingGlobalRound = false, hostSessionInitialized = false, locks = {}, stageDocs = {}, stageListeners = [], roomListener = null, locksListener = null, lobbyListener = null;
  const startingStages = new Set();
  const seatRecoveryAttempts = new Set();
  let points = [], canDraw = false, guestTimer = 0, guestExpiry = 0, inviteTimer = 0, heartbeatTimer = 0;
  const key = n => 'stage-' + String(n).padStart(2, '0');
  const title = n => 'Stage ' + String(n).padStart(2, '0');
  const presenceFresh = stamp => { const at = stamp?.toMillis?.(); return Number.isFinite(at) && Date.now() - at < PRESENCE_MS; };
  const liveMembers = d => (d?.members || []).filter(member => presenceFresh(d.memberActivity?.[member]));
  // A backgrounded mobile tab can miss heartbeats. Keep both seats occupied
  // while a stage is actively playing so a brief disconnect cannot end a round.
  const seatedMembers = d => d?.status === 'playing' && (d.members || []).length === 2
    ? d.members : liveMembers(d);
  const say = (s, error = false) => { $('connection').textContent = s; $('connection').classList.toggle('error', error); };
  let presenceError = false;

  async function refreshPlayerPresence() {
    if (!db || !stageId || !uid || seat < 0) return;
    const activeStage = stageId;
    try {
      await db.collection('stages').doc(activeStage).update({['memberActivity.' + uid]: firebase.firestore.FieldValue.serverTimestamp()});
      if (stageId !== activeStage) return;
      if (presenceError) say('Connected · ' + title(Number(stageId.slice(-2))));
      presenceError = false;
    } catch (e) {
      if (stageId !== activeStage) return;
      if (!presenceError) say('Player connection issue: ' + e.message, true);
      presenceError = true;
    }
  }

  function newRound(targetOverride = '') {
    const letters = [];
    for (let i = 0; i < COUNT; i++) {
      const col = i % 10, row = Math.floor(i / 10);
      letters.push({char: ABC[Math.floor(Math.random() * 26)], x: (col + .5) * 10 + (Math.random() - .5) * 4,
        y: (row + .5) * 100 / 6 + (Math.random() - .5) * 5, size: [2, 2.9, 4][Math.floor(Math.random() * 3)],
        rot: (Math.floor(Math.random() * 36) - 18) + 'deg'});
    }
    const targetIndex = Math.floor(Math.random() * letters.length), target = targetOverride || letters[targetIndex].char;
    letters[targetIndex].char = target;
    letters.forEach((item, i) => { if (i !== targetIndex && item.char === target) {
      const choices = ABC.replace(target, ''); item.char = choices[Math.floor(Math.random() * choices.length)];
    }});
    return {target, letters};
  }

  function drawLobby() {
    const grid = $('stage-grid'); grid.replaceChildren();
    for (let n = 1; n <= STAGES; n++) {
      const id = key(n), d = stageDocs[id], members = seatedMembers(d), mine = members.includes(uid), locked = locks[id] === true;
      const full = members.length >= 2 && !mine;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'stage-card' + ((locked || full) ? ' stage-full' : '');
      // Teachers can open full stages to monitor the live board without taking a seat.
      b.disabled = !uid || (!host && !guest) || (full && !host) || (locked && !host);
      const name = document.createElement('strong'); name.textContent = title(n);
      const count = document.createElement('span'); count.textContent = Math.min(members.length, 2) + ' / 2 players';
      const state = document.createElement('small');
      state.textContent = full ? 'STAGE FULL' : locked ? 'LOCKED BY TEACHER' : members.length === 1 ? (mine ? 'WAITING FOR PLAYER 2' : 'OPEN · 1 SEAT LEFT') : 'OPEN';
      b.append(name, count, state); b.addEventListener('click', () => enterStage(id)); grid.append(b);
    }
  }

  function watchCollections() {
    stopCollections();
    for (let n = 1; n <= STAGES; n++) {
      const id = key(n);
      stageListeners.push(db.collection('stages').doc(id).onSnapshot(s => {
        if (s.exists) stageDocs[id] = s.data(); else delete stageDocs[id];
        drawLobby(); updateHostBar(); updateHostTargetGrid();
        if (host && globalGame?.gameStatus === 'playing' && globalGame.gameSessionId) startStageForSession(id, globalGame.gameSessionId);
        else if (stageId === id && globalGame?.gameStatus === 'playing' && globalGame.gameSessionId) startStageForSession(id, globalGame.gameSessionId);
      }, e => say('Stage list error: ' + e.message, true)));
    }
    locksListener = db.collection('stageLocks').onSnapshot(s => {
      locks = {}; s.forEach(d => { if (d.data().locked) locks[d.id] = true; }); drawLobby(); updateHostBar();
    }, e => say('Lock list error: ' + e.message, true));
  }

  function stopCollections() {
    stageListeners.forEach(stop => stop()); stageListeners = [];
    if (locksListener) locksListener(); locksListener = null;
  }

  async function enterStage(id, recoveryAttempt = false) {
    if (!host && globalGame?.gameStatus === 'resetting') {
      say('The teacher is restarting all stages. Try joining again in a moment.', true); return;
    }
    if (!recoveryAttempt) {
      for (const attempt of seatRecoveryAttempts) if (attempt.startsWith(id + ':')) seatRecoveryAttempts.delete(attempt);
    }
    if (!host && !guest) return say('Open the teacher’s all-stages guest link to join.', true);
    const ref = db.collection('stages').doc(id);
    try {
      const p = await db.runTransaction(async tx => {
        const lockRef = db.collection('stageLocks').doc(id), lock = await tx.get(lockRef);
        if (lock.exists && lock.data().locked && !host) throw new Error('The teacher locked this stage.');
        const snap = await tx.get(ref), old = snap.exists ? snap.data() : null;
        if (host) {
          if (old && (old.members || []).includes(uid)) {
            const remaining = old.members.filter(member => member !== uid);
            const activity = {...(old.memberActivity || {})}; delete activity[uid];
            tx.update(ref, {members: remaining, memberActivity: activity, scores: [0, 0], round: 0, target: '', letters: [], winner: null, winnerAt: null, status: 'waiting'});
          }
          return -1;
        }
        if (!old) {
          if (!host && !guest) throw new Error('A valid guest link is required.');
          tx.set(ref, {stage: Number(id.slice(-2)), members: [uid], memberActivity: {[uid]: firebase.firestore.FieldValue.serverTimestamp()}, scores: [0, 0], round: 0, target: '', letters: [], winner: null, status: 'waiting'});
          return 0;
        }
        const members = old.members || [], current = members.indexOf(uid);
        const active = members.filter(member => presenceFresh(old.memberActivity?.[member]));
        if (current >= 0) {
          if (old.status === 'playing' && members.length === 2) {
            tx.update(ref, {['memberActivity.' + uid]: firebase.firestore.FieldValue.serverTimestamp()});
            return current;
          }
          const otherActive = active.filter(member => member !== uid);
          if (otherActive.length) {
            const nextMembers = members.filter(member => member === uid || otherActive.includes(member));
            const activity = Object.fromEntries(nextMembers.filter(member => member !== uid).map(member => [member, old.memberActivity[member]]));
            activity[uid] = firebase.firestore.FieldValue.serverTimestamp();
            tx.update(ref, {members: nextMembers, memberActivity: activity});
            return nextMembers.indexOf(uid);
          }
          tx.update(ref, {members: [uid], memberActivity: {[uid]: firebase.firestore.FieldValue.serverTimestamp()}, scores: [0, 0], round: 0, target: '', letters: [], winner: null, winnerAt: null, status: 'waiting'});
          return 0;
        }
        if (old.status === 'playing' && members.length === 2) throw new Error('This stage is in a live game. Choose another open stage.');
        if (active.length >= 2) throw new Error('This stage is full.');
        if (!host && !guest) throw new Error('A valid all-stages guest link is required.');
        if (active.length === 1) {
          const nextMembers = [...active, uid];
          tx.update(ref, {members: nextMembers, memberActivity: {[active[0]]: old.memberActivity[active[0]], [uid]: firebase.firestore.FieldValue.serverTimestamp()}, scores: [0, 0], round: 0, target: '', letters: [], winner: null, winnerAt: null, status: 'waiting'});
          return 1;
        }
        tx.update(ref, {members: [uid], memberActivity: {[uid]: firebase.firestore.FieldValue.serverTimestamp()}, scores: [0, 0], round: 0, target: '', letters: [], winner: null, winnerAt: null, status: 'waiting'});
        return 0;
      });
      openStage(id, p);
    } catch (e) {
      if (recoveryAttempt) {
        $('waiting').querySelector('strong').textContent = 'Player seat could not be restored';
        $('waiting').querySelector('p').textContent = 'Go back to stages and join an open stage.';
      }
      const denied = e.code === 'permission-denied' || /insufficient permissions/i.test(e.message || '');
      say(denied ? 'Guest access was denied for ' + title(Number(id.slice(-2)))
        + '. Ask the teacher to create a fresh guest link and check that this stage is unlocked.' : e.message, true);
      drawLobby();
    }
  }

  function openStage(id, playerSeat) {
    if (roomListener) roomListener(); clearInterval(heartbeatTimer); data = null; stageId = id; seat = playerSeat; presenceError = false;
    heartbeatTimer = setInterval(refreshPlayerPresence, 8000);
    lobby.hidden = true; room.hidden = false; game.hidden = true; waiting.hidden = true;
    $('waiting').querySelector('strong').textContent = 'Waiting for Player 2';
    $('waiting').querySelector('p').textContent = 'Share the all-stages guest link from the teacher controls.';
    $('room-stage').textContent = title(Number(id.slice(-2))).toUpperCase(); updateHostBar();
    roomListener = db.collection('stages').doc(id).onSnapshot(s => {
      if (!s.exists) {
        if (host) {
          data = null; seat = -1; game.hidden = true; waiting.hidden = false;
          $('room-seats').textContent = '0 / 2 PLAYERS';
          $('waiting').querySelector('strong').textContent = 'Waiting for players';
          $('waiting').querySelector('p').textContent = 'Players can choose this stage from their guest link. The start button appears when both seats are filled.';
          $('start-rush').hidden = true; updateHostBar(); return;
        }
        closeStage(); say('This stage was reset by the teacher. Choose a stage to rejoin.'); return;
      }
      const previous = data;
      data = s.data(); seat = data.members.indexOf(uid);
      if (seat < 0 && !host) {
        const recoveryKey = id + ':' + (data.members || []).join(',');
        if (guest && !seatRecoveryAttempts.has(recoveryKey)) {
          seatRecoveryAttempts.add(recoveryKey); game.hidden = true; waiting.hidden = false;
          $('waiting').querySelector('strong').textContent = 'Restoring your stage seat';
          $('waiting').querySelector('p').textContent = 'Trying once to restore your place in this stage.';
          enterStage(id, true); return;
        }
        clearInterval(heartbeatTimer); heartbeatTimer = 0;
        game.hidden = true; waiting.hidden = false; $('start-rush').hidden = true;
        $('waiting').querySelector('strong').textContent = 'Your player seat is no longer active';
        $('waiting').querySelector('p').textContent = 'Go back to stages and join an open stage.';
        say('Player seat ended. Choose an open stage to rejoin.', true); updateHostBar(); return;
      }
      const activeMembers = seatedMembers(data);
      $('room-seats').textContent = activeMembers.length + ' / 2 PLAYERS';
      const started = activeMembers.length === 2 && data.status === 'playing'
        && globalGame?.gameStatus === 'playing' && data.globalSessionId === globalGame.gameSessionId;
      waiting.hidden = started; game.hidden = !started;
      if (host) {
        waiting.hidden = false; game.hidden = true;
        $('waiting').querySelector('strong').textContent = globalGame?.gameStatus === 'playing'
          ? 'Alphabet Rush is running for the class.'
          : activeMembers.length === 2 ? 'Players are ready' : 'Waiting for players';
        $('waiting').querySelector('p').textContent = globalGame?.gameStatus === 'playing'
          ? 'The live target letters for every stage are shown above.'
          : 'Use Start popup letters in the teacher controls when you are ready.';
      } else if (!started) {
        $('waiting').querySelector('strong').textContent = host && activeMembers.length === 2 ? 'Two players are ready' : 'Waiting for Player ' + (activeMembers.length + 1);
        $('waiting').querySelector('p').textContent = host
          ? (activeMembers.length === 2 ? 'Both player seats are filled. Start the round when everyone is ready.' : activeMembers.length === 1 ? 'Waiting for Player 2 to join this stage.' : 'Share the guest link. Players join this stage from their devices.')
          : activeMembers.length === 2 ? 'Both players are here. Waiting for the teacher to start Alphabet Rush.' : 'Waiting for another player to join this stage.';
      }
      const gameChanged = !previous || previous.round !== data.round || previous.status !== data.status
        || previous.target !== data.target || previous.winner !== data.winner
        || (previous.scores || []).join(',') !== (data.scores || []).join(',');
      if (started && gameChanged) renderGame(); updateHostBar(); updateHostTargetGrid();
      if (!host && activeMembers.length === 2 && data.status === 'waiting'
        && globalGame?.gameStatus === 'playing' && globalGame.gameSessionId) startStageForSession(id, globalGame.gameSessionId);
      say('Connected · ' + title(Number(id.slice(-2))));
    }, e => say('Room connection error: ' + e.message, true));
  }

  function closeStage() {
    if (roomListener) roomListener(); roomListener = null; clearInterval(heartbeatTimer); heartbeatTimer = 0; data = null; stageId = ''; seat = -1;
    room.hidden = true; lobby.hidden = false; drawLobby(); updateHostBar();
  }

  function updateHostBar() {
    $('host-target-screen').hidden = !host || globalGame?.active !== true || globalGame?.gameStatus !== 'playing';
    $('player-game-screen').hidden = host;
    $('host-qr-card').hidden = !host;
    $('create-guest-link').hidden = !host;
    $('end-class').hidden = !host;
    $('lock-stage').hidden = !host;
    $('clear-stage').hidden = !host;
    $('teacher-mode').textContent = host ? 'Teacher mode on' : 'Teacher mode';
    $('teacher-mode').setAttribute('aria-pressed', String(host));
    $('lock-stage').disabled = !host || !stageId; $('clear-stage').disabled = !host || !stageId;
    $('start-rush').hidden = !host;
    $('start-rush').disabled = !host || globalGame?.active !== true || globalGame?.gameStatus === 'playing' || startingGlobalGame;
    $('start-rush').textContent = startingGlobalGame ? 'Starting popup letters...' : globalGame?.active !== true ? 'Create guest link first'
      : globalGame?.gameStatus === 'playing' ? 'Popup letters are live' : 'Start popup letters';
    $('next-letter').hidden = !host || globalGame?.gameStatus !== 'playing';
    $('next-letter').disabled = !host || advancingGlobalRound || !canAdvanceGlobalRound();
    $('next-letter').textContent = advancingGlobalRound ? 'Moving to next letter...' : 'Next letter';
    $('restart-stages').hidden = !host;
    $('restart-stages').disabled = !host || globalGame?.active !== true || startingGlobalGame;
    $('lock-stage').textContent = stageId && locks[stageId] ? 'Unlock stage' : 'Lock stage';
  }
  function activeStagesForSession() {
    if (globalGame?.gameStatus !== 'playing' || !globalGame.gameSessionId) return [];
    return Object.entries(stageDocs)
      .filter(([, stage]) => stage.globalSessionId === globalGame.gameSessionId
        && stage.status === 'playing' && (stage.members || []).length === 2)
      .sort(([a], [b]) => a.localeCompare(b));
  }
  function canAdvanceGlobalRound() {
    return Number(globalGame?.gameRound || 1) < ROUNDS
      && activeStagesForSession().some(([, stage]) => stage.winner !== null && stage.winner !== undefined);
  }
  function updateHostTargetGrid() {
    if (!host) return;
    const grid = $('host-target-grid'); grid.replaceChildren();
    const live = activeStagesForSession();
    $('host-game-status').textContent = live.length ? live.length + (live.length === 1 ? ' stage live' : ' stages live') : 'Waiting for players';
    if (!live.length) {
      if (globalGame?.gameStatus === 'playing' && globalGame.gameTarget) {
        const card = document.createElement('article'); card.className = 'host-target-card';
        const name = document.createElement('span'); name.textContent = 'Class prompt';
        const round = document.createElement('small');
        round.textContent = Number(globalGame.gameRound || 1) >= ROUNDS ? 'CLASS COMPLETE' : 'WAITING FOR PLAYERS';
        const letter = document.createElement('strong'); letter.textContent = globalGame.gameTarget;
        card.append(name, round, letter); grid.append(card);
      } else {
        const note = document.createElement('p'); note.textContent = 'Start popup letters when you are ready. Your prompt will appear here.'; grid.append(note);
      }
      return;
    }
    for (const [id, stage] of live) {
      const card = document.createElement('article'); card.className = 'host-target-card';
      const name = document.createElement('span'); name.textContent = title(Number(id.slice(-2)));
      const round = document.createElement('small'); round.textContent = 'ROUND ' + stage.round + ' / ' + ROUNDS;
      const letter = document.createElement('strong'); letter.textContent = stage.target || '?';
      card.append(name, round, letter); grid.append(card);
    }
  }

  function handleGlobalGameSnapshot(s) {
    globalGame = s.exists ? s.data() : null;
    if (host && !hostSessionInitialized) {
      hostSessionInitialized = true;
      if (globalGame?.gameStatus === 'playing') {
        globalGame = {...globalGame, gameStatus: 'waiting', gameSessionId: null, gameRound: 0, gameTarget: null};
        startingGlobalGame = true; updateHostBar(); updateHostTargetGrid();
        db.collection('settings').doc('lobby').update({gameStatus: 'waiting', gameSessionId: null, gameStartedAt: null, gameRound: 0, gameTarget: null})
          .then(() => say('Class is waiting. Start popup letters whenever you are ready.'))
          .catch(e => say('Could not reset the old start state: ' + e.message, true))
          .finally(() => { startingGlobalGame = false; updateHostBar(); });
        return;
      }
    }
    updateHostBar(); updateHostTargetGrid();
    if (globalGame?.gameStatus === 'playing' && globalGame.gameSessionId) {
      if (host) startReadyStages(globalGame.gameSessionId);
      else if (stageId) startStageForSession(stageId, globalGame.gameSessionId);
    }
    if (guest && (!s.exists || s.data().active !== true || s.data().generation !== guestGeneration)) {
      expireGuest('The teacher ended the class.');
    }
  }

  function watchGlobalGame() {
    if (lobbyListener) lobbyListener();
    hostSessionInitialized = false;
    lobbyListener = db.collection('settings').doc('lobby').onSnapshot(handleGlobalGameSnapshot,
      e => say('Class connection error: ' + e.message, true));
  }

  function makeToken() { const a = new Uint8Array(32); crypto.getRandomValues(a); return Array.from(a, n => n.toString(16).padStart(2, '0')).join(''); }

  async function createGlobalLink() {
    if (!host) return;
    try {
      const token = makeToken(), expiry = Date.now() + 60 * 60 * 1000, expiresAt = firebase.firestore.Timestamp.fromMillis(expiry);
      const linkRef = db.collection('guestLinks').doc(token), lobbyRef = db.collection('settings').doc('lobby');
      await db.runTransaction(async tx => {
        const old = await tx.get(lobbyRef), prior = old.exists ? old.data() : {};
        // New invite links share the current class and its 35 stages.
        const nextGeneration = Number(prior.generation || 0) + (prior.active === true ? 0 : 1);
        tx.set(linkRef, {createdBy: uid, generation: nextGeneration, expiresAt, createdAt: firebase.firestore.FieldValue.serverTimestamp()});
        tx.set(lobbyRef, {
          active: true, linkId: token, expiresAt, generation: nextGeneration,
          gameStatus: 'waiting', gameSessionId: null, gameStartedAt: null, gameRound: 0, gameTarget: null
        }, {merge: true});
        return nextGeneration;
      });
      const url = new URL(location.href); url.search = ''; url.searchParams.set('guest', token); url.searchParams.set('expires', String(expiry));
      $('guest-link-url').value = url.toString(); $('guest-link-banner').hidden = false;
      const qr = $('host-qr'); qr.replaceChildren();
      if (window.QRCode) new QRCode(qr, {text: url.toString(), width: 176, height: 176, correctLevel: QRCode.CorrectLevel.M});
      else qr.textContent = 'QR unavailable';
      $('host-qr-label').textContent = 'All stages · 1 hour';
      clearInterval(inviteTimer);
      const tick = () => {
        const left = expiry - Date.now();
        if (left <= 0) {
          $('guest-link-expiry').textContent = 'Expired · create a new link';
          $('host-qr-label').textContent = 'Invite expired';
          clearInterval(inviteTimer);
          return;
        }
        $('guest-link-expiry').textContent = 'Expires in ' + Math.ceil(left / 60000) + ' minutes';
      };
      tick(); inviteTimer = setInterval(tick, 15000);
      try { await navigator.clipboard.writeText(url.toString()); say('All-stages guest link copied; QR is ready.'); }
      catch { say('All-stages guest link and QR are ready.'); }
    } catch (e) { say('Could not create guest link: ' + e.message, true); }
  }

  async function copyGlobalLink() {
    const input = $('guest-link-url'); input.select();
    try { await navigator.clipboard.writeText(input.value); say('Guest link copied.'); }
    catch { document.execCommand('copy'); say('Guest link copied.'); }
  }

  async function startGuestSession(token, urlExpiry) {
    await auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);
    if (auth.currentUser && !auth.currentUser.isAnonymous) await auth.signOut();
    if (!auth.currentUser) await auth.signInAnonymously();
    uid = auth.currentUser.uid;
    const [linkSnap, lobbySnap, priorSession] = await Promise.all([
      db.collection('guestLinks').doc(token).get(),
      db.collection('settings').doc('lobby').get(),
      db.collection('guestSessions').doc(uid).get()
    ]);
    const link = linkSnap.exists ? linkSnap.data() : null, lobbyData = lobbySnap.exists ? lobbySnap.data() : null;
    const existingSession = priorSession.exists && priorSession.data().linkId === token && priorSession.data().generation === link?.generation;
    if (!link || !lobbyData?.active || link.generation !== lobbyData.generation
      || (!existingSession && (link.expiresAt.toMillis() <= Date.now() || Number(urlExpiry) <= Date.now()))) {
      throw new Error('This guest link expired. Ask the teacher for a new one.');
    }
    guestToken = token; guestGeneration = link.generation; guest = true; guestExpiry = link.expiresAt.toMillis();
    if (!existingSession) await db.collection('guestSessions').doc(uid).set({linkId: token, generation: link.generation, expiresAt: link.expiresAt});
    // The invite expires after an hour, but players who joined in time stay in the class.
    lobbyListener = db.collection('settings').doc('lobby').onSnapshot(handleGlobalGameSnapshot,
      e => say('Class connection error: ' + e.message, true));
  }

  function expireGuest(message) {
    if (!guest) return; guest = false; clearTimeout(guestTimer);
    clearInterval(heartbeatTimer); heartbeatTimer = 0;
    if (lobbyListener) lobbyListener(); lobbyListener = null;
    stopCollections(); stageDocs = {}; locks = {};
    if (roomListener) roomListener(); roomListener = null; data = null; stageId = ''; seat = -1; globalGame = null;
    room.hidden = true; lobby.hidden = false; drawLobby(); say(message, true);
  }

  async function teacherLogin(event) {
    event.preventDefault(); $('teacher-error').hidden = true;
    try {
      const result = await auth.signInWithEmailAndPassword($('teacher-email').value.trim(), $('teacher-password').value);
      if (!cfg.teacherUid || cfg.teacherUid === 'SET_TEACHER_AUTH_UID' || result.user.uid !== cfg.teacherUid) {
        await auth.signOut(); throw new Error('Teacher account UID is not set in firebase-config.js.');
      }
      uid = result.user.uid; host = true; guest = false; $('teacher-password').value = ''; $('teacher-login').hidden = true;
      updateHostBar(); watchCollections(); watchGlobalGame(); drawLobby(); say('Teacher mode enabled.');
    } catch (e) { $('teacher-error').textContent = e.message; $('teacher-error').hidden = false; }
  }

  async function toggleTeacher() {
    if (!host) { $('teacher-login').hidden = !$('teacher-login').hidden; return; }
    await auth.signOut(); host = false; uid = ''; stopCollections(); stageDocs = {}; locks = {};
    if (lobbyListener) lobbyListener(); lobbyListener = null; globalGame = null;
    await auth.signInAnonymously(); uid = auth.currentUser.uid;
    $('teacher-login').hidden = true; updateHostBar(); drawLobby(); say('Teacher mode ended.');
  }

  async function toggleLock() {
    if (!host || !stageId) return;
    const locked = locks[stageId] !== true;
    try { await db.collection('stageLocks').doc(stageId).set({locked, updatedBy: uid, updatedAt: firebase.firestore.FieldValue.serverTimestamp()});
      say(title(Number(stageId.slice(-2))) + (locked ? ' locked.' : ' unlocked.'));
    } catch (e) { say('Could not change lock: ' + e.message, true); }
  }

  async function startRush() {
    if (!host || startingGlobalGame || globalGame?.gameStatus === 'playing') return;
    startingGlobalGame = true; updateHostBar();
    const ref = db.collection('settings').doc('lobby'), sessionId = makeToken();
    const gameTarget = ABC[Math.floor(Math.random() * ABC.length)];
    try {
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data().active !== true) throw new Error('Create a guest link before starting the class.');
        tx.update(ref, {gameStatus: 'playing', gameSessionId: sessionId, gameStartedAt: firebase.firestore.FieldValue.serverTimestamp(), gameRound: 1, gameTarget});
      });
      globalGame = {...globalGame, active: true, gameStatus: 'playing', gameSessionId: sessionId, gameRound: 1, gameTarget};
      updateHostBar(); updateHostTargetGrid(); await startReadyStages(sessionId);
      say('Popup letter is live for the class. Stages start as two players join.');
    } catch (e) { say('Could not start target letters: ' + e.message, true); }
    finally { startingGlobalGame = false; updateHostBar(); }
  }

  async function restartAllStages() {
    if (!host || startingGlobalGame || !confirm('Restart all 35 stages? This clears every player seat and score. Players will need to rejoin.')) return;
    startingGlobalGame = true; updateHostBar();
    const ref = db.collection('settings').doc('lobby');
    const priorSessionId = globalGame?.gameSessionId;
    let resetPending = false;
    try {
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data().active !== true) throw new Error('Create a guest link before restarting the stages.');
        tx.update(ref, {gameStatus: 'resetting'});
      });
      resetPending = true;
      const batch = db.batch();
      for (let n = 1; n <= STAGES; n++) batch.delete(db.collection('stages').doc(key(n)));
      batch.update(ref, {gameStatus: 'waiting', gameSessionId: null, gameStartedAt: null, gameRound: 0, gameTarget: null});
      await batch.commit(); resetPending = false;
      globalGame = {...globalGame, gameStatus: 'waiting', gameSessionId: null, gameRound: 0, gameTarget: null};
      updateHostTargetGrid(); say('All stages are reset. Players can rejoin, then start popup letters once.');
    } catch (e) {
      if (resetPending) await ref.update({gameStatus: 'playing', gameSessionId: priorSessionId}).catch(() => {});
      say('Could not restart all stages: ' + e.message, true);
    } finally { startingGlobalGame = false; updateHostBar(); }
  }
  async function startReadyStages(sessionId) {
    const jobs = [];
    for (let n = 1; n <= STAGES; n++) jobs.push(startStageForSession(key(n), sessionId));
    await Promise.all(jobs);
  }

  async function startStageForSession(id, sessionId) {
    const busyKey = id + ':' + sessionId;
    if (startingStages.has(busyKey)) return;
    startingStages.add(busyKey);
    const stageRef = db.collection('stages').doc(id), lobbyRef = db.collection('settings').doc('lobby');
    try {
      await db.runTransaction(async tx => {
        const [stageSnap, lobbySnap] = await Promise.all([tx.get(stageRef), tx.get(lobbyRef)]);
        if (!stageSnap.exists || !lobbySnap.exists) return;
        const lobbyData = lobbySnap.data(), stage = stageSnap.data();
        if (lobbyData.gameStatus !== 'playing' || lobbyData.gameSessionId !== sessionId) return;
        const teacherUid = cfg.teacherUid && cfg.teacherUid !== 'SET_TEACHER_AUTH_UID' ? cfg.teacherUid : '';
        if (stage.status === 'playing' && stage.globalSessionId === sessionId) return;
        const originalMembers = stage.members || [];
        const members = originalMembers.filter(member => member !== teacherUid && presenceFresh(stage.memberActivity?.[member]));
        if (host && members.length !== originalMembers.length) {
          const activity = Object.fromEntries(members.map(member => [member, stage.memberActivity?.[member]]));
          tx.update(stageRef, {members, memberActivity: activity, scores: [0, 0], round: 0,
            target: '', letters: [], winner: null, winnerAt: null, status: 'waiting'});
          return;
        }
        if (members.length !== 2) return;
        const round = newRound(lobbyData.gameTarget || '');
        tx.update(stageRef, {scores: [0, 0], round: Number(lobbyData.gameRound || 1), target: round.target, letters: round.letters,
          winner: null, winnerAt: null, status: 'playing', globalSessionId: sessionId});
      });
    } catch (e) {
      if (host) say('Could not start ' + title(Number(id.slice(-2))) + ': ' + e.message, true);
    } finally { startingStages.delete(busyKey); }
  }

  async function clearStage() {
    if (!host || !stageId || !confirm('Clear this stage and remove both players?')) return;
    try { await db.collection('stages').doc(stageId).delete(); say('Stage cleared.'); }
    catch (e) { say('Could not clear stage: ' + e.message, true); }
  }

  async function endClass() {
    if (!host || !confirm('End class and close all guest access?')) return;
    try {
      const lobbyRef = db.collection('settings').doc('lobby');
      await db.runTransaction(async tx => {
        const s = await tx.get(lobbyRef), old = s.exists ? s.data() : {};
        tx.set(lobbyRef, {active: false, linkId: null, expiresAt: null, gameStatus: 'waiting', gameSessionId: null, gameRound: 0, generation: Number(old.generation || 0) + 1}, {merge: true});
      });
      if (lobbyListener) lobbyListener(); lobbyListener = null; await auth.signOut(); host = false; uid = '';
      stopCollections(); stageDocs = {}; locks = {}; await auth.signInAnonymously(); uid = auth.currentUser.uid; closeStage(); $('guest-link-banner').hidden = true; updateHostBar(); say('Class ended.');
    } catch (e) { say('Could not end class: ' + e.message, true); }
  }

  function resizeCanvas() {
    const r = board.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    canvas.style.width = r.width + 'px'; canvas.style.height = r.height + 'px'; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function renderGame() {
    // Player screens show the shared field; target letters stay on the host dashboard.
    $('player-game-screen').hidden = host;
    $('score1').textContent = data.scores?.[0] || 0; $('score2').textContent = data.scores?.[1] || 0;
    $('message').textContent = data.status === 'finished' ? scoreMessage()
      : data.winner != null ? ('Player ' + (data.winner + 1) + ' circled it first!')
      : 'Circle the target letter called by the teacher.';
    board.querySelectorAll('.letter').forEach(el => el.remove());
    (data.letters || []).forEach(item => {
      const el = document.createElement('span'); el.className = 'letter'; el.textContent = item.char;
      el.style.left = item.x + '%'; el.style.top = item.y + '%'; el.style.setProperty('--font-size', item.size + 'cqw'); el.style.setProperty('--rot', item.rot); board.insertBefore(el, canvas);
    });
    resizeCanvas(); canDraw = !host && seat >= 0 && data.status === 'playing' && data.winner == null; canvas.classList.toggle('drawing-disabled', !canDraw);
    if (data.winner != null) drawWinnerRing(data.winner);
  }

  function point(e) { const r = canvas.getBoundingClientRect(); return {x: e.clientX - r.left, y: e.clientY - r.top}; }
  function startDraw(e) {
    if (!canDraw || e.button > 0) return; points = [point(e)]; canvas.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
    ctx.strokeStyle = seat === 0 ? '#ff5c68' : '#58a6ff'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  }
  function moveDraw(e) { if (!points.length) return; const p = point(e); points.push(p); ctx.lineTo(p.x, p.y); ctx.stroke(); }
  function endDraw() {
    if (!points.length) return; ctx.closePath(); const valid = isTargetCircled(points); points = [];
    if (valid) claimPoint(); else { $('message').textContent = 'Circle the target letter to score!'; setTimeout(() => { if (canDraw) ctx.clearRect(0, 0, canvas.width, canvas.height); }, 450); }
  }
  function isTargetCircled(p) {
    if (p.length < 10 || !data?.letters?.length) return false;
    const xs = p.map(v => v.x), ys = p.map(v => v.y), minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const w = maxX - minX, h = maxY - minY, first = p[0], last = p[p.length - 1], close = Math.hypot(last.x - first.x, last.y - first.y), ratio = w / Math.max(h, 1);
    const item = data.letters.find(v => v.char === data.target), r = board.getBoundingClientRect(); if (!item) return false;
    const x = item.x * r.width / 100, y = item.y * r.height / 100;
    return x >= minX && x <= maxX && y >= minY && y <= maxY && w > 24 && h > 24 && ratio > .48 && ratio < 2.1 && close < Math.max(24, Math.max(w, h) * .35);
  }
  async function claimPoint() {
    const ref = db.collection('stages').doc(stageId), roundNo = data.round;
    try { await db.runTransaction(async tx => {
      const snap = await tx.get(ref); if (!snap.exists) return; const latest = snap.data();
      if (latest.status !== 'playing' || latest.round !== roundNo || latest.winner != null) return;
      const scores = [...latest.scores]; scores[seat]++;
      tx.update(ref, {scores, winner: seat, winnerAt: firebase.firestore.FieldValue.serverTimestamp(), status: roundNo === ROUNDS ? 'finished' : 'playing'});
    }); } catch (e) { say('Could not save point: ' + e.message, true); }
  }
  function scoreMessage() {
    const [a, b] = data.scores || [0, 0]; return a === b ? 'Tie game · ' + a + '–' + b : a > b ? 'Player 1 wins · ' + a + '–' + b : 'Player 2 wins · ' + a + '–' + b;
  }
  function drawWinnerRing(winner) {
    const item = data.letters.find(v => v.char === data.target); if (!item) return; const r = board.getBoundingClientRect();
    ctx.beginPath(); ctx.ellipse(item.x * r.width / 100, item.y * r.height / 100, 29, 25, 0, 0, Math.PI * 2);
    ctx.strokeStyle = winner === 0 ? '#ff5c68' : '#58a6ff'; ctx.lineWidth = 6; ctx.stroke();
  }
  async function advanceGlobalRound() {
    if (!host || advancingGlobalRound || !canAdvanceGlobalRound()) return;
    advancingGlobalRound = true; updateHostBar();
    const lobbyRef = db.collection('settings').doc('lobby');
    const stageRefs = Array.from({length: STAGES}, (_, index) => db.collection('stages').doc(key(index + 1)));
    try {
      await db.runTransaction(async tx => {
        const lobbySnap = await tx.get(lobbyRef);
        if (!lobbySnap.exists) throw new Error('The class is no longer active.');
        const lobbyData = lobbySnap.data(), sessionId = lobbyData.gameSessionId;
        const currentRound = Number(lobbyData.gameRound || 1);
        if (lobbyData.gameStatus !== 'playing' || !sessionId) throw new Error('Popup letters are not running.');
        if (currentRound >= ROUNDS) throw new Error('The class has reached the final round.');

        const stageSnaps = await Promise.all(stageRefs.map(ref => tx.get(ref)));
        const active = stageSnaps.flatMap((snap, index) => {
          if (!snap.exists) return [];
          const stage = snap.data();
          return stage.status === 'playing' && stage.globalSessionId === sessionId && (stage.members || []).length === 2
            ? [{ref: stageRefs[index], stage}] : [];
        });
        if (!active.some(({stage}) => stage.winner !== null && stage.winner !== undefined)) {
          throw new Error('Wait until a player scores before moving to the next letter.');
        }

        const nextTarget = ABC[Math.floor(Math.random() * ABC.length)];
        const nextRound = currentRound + 1;
        tx.update(lobbyRef, {gameRound: nextRound, gameTarget: nextTarget});
        for (const {ref} of active) {
          const round = newRound(nextTarget);
          tx.update(ref, {round: nextRound, target: round.target, letters: round.letters, winner: null, winnerAt: null});
        }
      });
      say('Next letter is live for all active stages.');
    } catch (e) {
      say('Could not move to the next letter: ' + e.message, true);
    } finally {
      advancingGlobalRound = false; updateHostBar();
    }
  }
  async function leaveStage() {
    if (!stageId || !uid) return closeStage(); const id = stageId, ref = db.collection('stages').doc(id);
    try { await db.runTransaction(async tx => {
      const s = await tx.get(ref); if (!s.exists) return; const d = s.data(); if (!d.members.includes(uid)) return;
      const remaining = d.members.filter(v => v !== uid), activity = {...(d.memberActivity || {})}; delete activity[uid];
      if (!remaining.length) tx.delete(ref); else tx.update(ref, {members: remaining, memberActivity: activity, scores: [0, 0], round: 0, target: '', letters: [], winner: null, winnerAt: null, status: 'waiting'});
    }); closeStage(); } catch (e) { say('Could not leave stage: ' + e.message, true); }
  }

  async function initialize() {
    drawLobby();
    if (!cfg.apiKey || !cfg.projectId) return say('Firebase config is missing.', true);
    try {
      const {teacherUid, ...firebaseConfig} = cfg;
      auth = firebase.initializeApp(firebaseConfig).auth(); db = firebase.firestore();
      const current = await new Promise(resolve => {
        const stop = auth.onAuthStateChanged(user => { stop(); resolve(user); });
      });
      const params = new URLSearchParams(location.search), token = params.get('guest');
      if (token) await startGuestSession(token, params.get('expires'));
      else {
        if (!current) await auth.signInAnonymously(); uid = auth.currentUser.uid;
        host = Boolean(cfg.teacherUid && cfg.teacherUid !== 'SET_TEACHER_AUTH_UID' && uid === cfg.teacherUid);
      }
      if (host || guest) watchCollections();
      if (host) watchGlobalGame();
      updateHostBar(); drawLobby(); updateHostTargetGrid();
      say(host ? 'Teacher mode · all stages' : guest ? 'Guest access · all stages' : 'Use the teacher’s guest link to join.');
    } catch (e) { say('Firebase setup: ' + e.message, true); }
  }

  canvas.addEventListener('pointerdown', startDraw); canvas.addEventListener('pointermove', moveDraw); canvas.addEventListener('pointerup', endDraw); canvas.addEventListener('pointercancel', endDraw);
  $('leave').addEventListener('click', leaveStage); $('back').addEventListener('click', leaveStage);
  $('create-guest-link').addEventListener('click', createGlobalLink); $('copy-guest-link').addEventListener('click', copyGlobalLink);
  $('teacher-mode').addEventListener('click', toggleTeacher); $('teacher-login').addEventListener('submit', teacherLogin);
  $('lock-stage').addEventListener('click', toggleLock); $('clear-stage').addEventListener('click', clearStage); $('end-class').addEventListener('click', endClass);
  $('start-rush').addEventListener('click', startRush);
  $('next-letter').addEventListener('click', advanceGlobalRound);
  $('restart-stages').addEventListener('click', restartAllStages);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshPlayerPresence();
  });
  window.addEventListener('online', refreshPlayerPresence);
  window.addEventListener('resize', () => { if (data?.letters) renderGame(); }); initialize();
})();
