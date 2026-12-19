(() => {
  'use strict';
  const LEVELS = [4, 8, 12], TOTAL_LETTERS = LEVELS.reduce((sum, count) => sum + count, 0);
  const STAGES = 35, COUNT = 60, ABC = 'abcdefghijklmnopqrstuvwxyz', PRESENCE_MS = 90000;
  const $ = id => document.getElementById(id);
  const board = $('board'), canvas = $('ink'), ctx = canvas.getContext('2d');
  const lobby = $('lobby'), room = $('room'), game = $('game'), waiting = $('waiting');
  const cfg = window.ALPHABET_RUSH_FIREBASE || {};
  let auth, db, uid = '', host = false, guest = false, guestToken = '', guestGeneration = 0, stageId = '', seat = -1;
  let data = null, globalGame = null, startingGlobalGame = false, hostSessionInitialized = false, locks = {}, stageDocs = {}, stageListeners = [], roomListener = null, locksListener = null, lobbyListener = null;
  const startingStages = new Set();
  const seatRecoveryAttempts = new Set();
  let points = [], canDraw = false, renderedRound = 0, guestTimer = 0, guestExpiry = 0, inviteTimer = 0, heartbeatTimer = 0, confettiTimer = 0;
  const key = n => 'stage-' + String(n).padStart(2, '0');
  const title = n => 'Stage ' + String(n).padStart(2, '0');
  function levelProgress(round) {
    let lettersBefore = 0;
    for (let i = 0; i < LEVELS.length; i++) {
      if (round <= lettersBefore + LEVELS[i]) return {level: i + 1, letter: round - lettersBefore, total: LEVELS[i]};
      lettersBefore += LEVELS[i];
    }
    const last = LEVELS.length - 1;
    return {level: LEVELS.length, letter: LEVELS[last], total: LEVELS[last]};
  }
  const presenceFresh = stamp => { const at = stamp?.toMillis?.(); return Number.isFinite(at) && Date.now() - at < PRESENCE_MS; };
  const liveMembers = d => (d?.members || []).filter(member => presenceFresh(d.memberActivity?.[member]));
  // A backgrounded mobile tab can miss heartbeats. Keep its solo seat during play.
  const seatedMembers = d => d?.status === 'playing' && (d.members || []).length === 1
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

  function newRound() {
    const letters = [];
    for (let i = 0; i < COUNT; i++) {
      const col = i % 10, row = Math.floor(i / 10);
      letters.push({char: ABC[Math.floor(Math.random() * 26)], x: (col + .5) * 10 + (Math.random() - .5) * 4,
        y: (row + .5) * 100 / 6 + (Math.random() - .5) * 5, size: [2, 2.9, 4][Math.floor(Math.random() * 3)],
        rot: (Math.floor(Math.random() * 36) - 18) + 'deg'});
    }
    const targetIndex = Math.floor(Math.random() * letters.length), target = letters[targetIndex].char;
    letters[targetIndex].char = target;
    letters.forEach((item, i) => { if (i !== targetIndex && item.char === target) {
      const choices = ABC.replace(target, ''); item.char = choices[Math.floor(Math.random() * choices.length)];
    }});
    return {target, letters};
  }

  function drawLobby() {
    const grid = $('stage-grid'); grid.replaceChildren();
    for (let n = 1; n <= STAGES; n++) {
      const id = key(n), d = stageDocs[id], members = seatedMembers(d), mine = (d?.members || []).includes(uid), locked = locks[id] === true;
      const full = members.length >= 1 && !mine;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'stage-card' + ((locked || full) ? ' stage-full' : '');
      // Teachers can open full stages to monitor the live board without taking a seat.
      b.disabled = !uid || (!host && !guest) || (full && !host) || (locked && !host && !mine);
      const name = document.createElement('strong'); name.textContent = title(n);
      const count = document.createElement('span'); count.textContent = Math.max(members.length, mine ? 1 : 0) + ' / 1 student';
      const state = document.createElement('small');
      state.textContent = full ? 'STAGE TAKEN' : locked && !mine ? 'LOCKED BY TEACHER' : mine ? 'YOUR STAGE · RETURN' : 'OPEN';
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
    if (host) { openStage(id, -1); return; }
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
        const snap = await tx.get(ref), old = snap.exists ? snap.data() : null;
        if (lock.exists && lock.data().locked && !host && !(old?.members || []).includes(uid)) {
          throw new Error('The teacher locked this stage.');
        }
        if (host) {
          if (old && (old.members || []).includes(uid)) {
            const remaining = old.members.filter(member => member !== uid);
            const activity = {...(old.memberActivity || {})}; delete activity[uid];
            tx.update(ref, {members: remaining, memberActivity: activity, round: 0, target: '', letters: [], found: false, foundAt: null, status: 'waiting'});
          }
          return -1;
        }
        if (!old) {
          if (!guest) throw new Error('A valid guest link is required.');
          tx.set(ref, {stage: Number(id.slice(-2)), members: [uid], memberActivity: {[uid]: firebase.firestore.FieldValue.serverTimestamp()}, round: 0, target: '', letters: [], found: false, foundAt: null, status: 'waiting'});
          return 0;
        }
        const members = old.members || [];
        if (members.includes(uid)) {
          tx.update(ref, {['memberActivity.' + uid]: firebase.firestore.FieldValue.serverTimestamp()});
          return 0;
        }
        if (old.status === 'playing' || members.some(member => presenceFresh(old.memberActivity?.[member]))) {
          throw new Error('This stage is taken. Choose an open stage.');
        }
        if (!guest) throw new Error('A valid guest link is required.');
        tx.update(ref, {members: [uid], memberActivity: {[uid]: firebase.firestore.FieldValue.serverTimestamp()}, round: 0, target: '', letters: [], found: false, foundAt: null, status: 'waiting'});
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
    if (roomListener) roomListener(); clearInterval(heartbeatTimer); data = null; renderedRound = 0; stageId = id; seat = playerSeat; presenceError = false;
    heartbeatTimer = setInterval(refreshPlayerPresence, 8000);
    lobby.hidden = true; room.hidden = false; game.hidden = true; waiting.hidden = true;
    $('waiting').querySelector('strong').textContent = 'Waiting for the teacher';
    $('waiting').querySelector('p').textContent = 'The teacher will start the letter hunt.';
    $('room-stage').textContent = title(Number(id.slice(-2))).toUpperCase(); updateHostBar();
    roomListener = db.collection('stages').doc(id).onSnapshot(s => {
      if (!s.exists) {
        if (host) {
          data = null; seat = -1; game.hidden = true; waiting.hidden = false;
          $('room-seats').textContent = '0 / 1 STUDENT';
          $('waiting').querySelector('strong').textContent = 'Waiting for a student';
          $('waiting').querySelector('p').textContent = 'Students can choose this stage from the guest link.';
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
        $('waiting').querySelector('strong').textContent = 'This stage is no longer yours';
        $('waiting').querySelector('p').textContent = 'Go back to stages and join an open stage.';
        say('Player seat ended. Choose an open stage to rejoin.', true); updateHostBar(); return;
      }
      const activeMembers = seatedMembers(data);
      $('room-seats').textContent = activeMembers.length + ' / 1 STUDENT';
      const started = activeMembers.length === 1 && (data.status === 'playing' || data.status === 'finished')
        && globalGame?.gameStatus === 'playing' && data.globalSessionId === globalGame.gameSessionId;
      waiting.hidden = started; game.hidden = !started;
      if (host) {
        waiting.hidden = false; game.hidden = true;
        $('waiting').querySelector('strong').textContent = globalGame?.gameStatus === 'playing'
          ? 'The letter hunt is running for the class.'
          : activeMembers.length === 1 ? 'Student is ready' : 'Waiting for a student';
        $('waiting').querySelector('p').textContent = globalGame?.gameStatus === 'playing'
          ? 'Each stage moves to its next letter when its student finds it.'
          : 'Use Start letter hunt in the teacher controls when you are ready.';
      } else if (!started) {
        $('waiting').querySelector('strong').textContent = 'Waiting for the teacher';
        $('waiting').querySelector('p').textContent = 'The teacher will start the letter hunt.';
      }
      const gameChanged = !previous || previous.round !== data.round || previous.status !== data.status
        || previous.target !== data.target || previous.found !== data.found;
      const completedNow = started && data.status === 'finished' && previous?.status !== 'finished';
      if (started && gameChanged) renderGame();
      if (completedNow && !host) celebrate();
      updateHostBar(); updateHostTargetGrid();
      if (!host && activeMembers.length === 1 && data.status === 'waiting'
        && globalGame?.gameStatus === 'playing' && globalGame.gameSessionId) startStageForSession(id, globalGame.gameSessionId);
      say('Connected · ' + title(Number(id.slice(-2))));
    }, e => say('Room connection error: ' + e.message, true));
  }

  function closeStage() {
    if (roomListener) roomListener(); roomListener = null; clearInterval(heartbeatTimer); heartbeatTimer = 0; data = null; stageId = ''; seat = -1;
    room.hidden = true; lobby.hidden = false; drawLobby(); updateHostBar();
  }

  function backToStages() {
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
    $('start-rush').textContent = startingGlobalGame ? 'Starting letter hunt...' : globalGame?.active !== true ? 'Create guest link first'
      : globalGame?.gameStatus === 'playing' ? 'Letter hunt is live' : 'Start letter hunt';
    $('restart-stages').hidden = !host;
    $('restart-stages').disabled = !host || globalGame?.active !== true || startingGlobalGame;
    $('lock-stage').textContent = stageId && locks[stageId] ? 'Unlock stage' : 'Lock stage';
  }
  function activeStagesForSession() {
    if (globalGame?.gameStatus !== 'playing' || !globalGame.gameSessionId) return [];
    return Object.entries(stageDocs)
      .filter(([, stage]) => stage.globalSessionId === globalGame.gameSessionId
        && (stage.status === 'playing' || stage.status === 'finished') && (stage.members || []).length === 1)
      .sort(([a], [b]) => a.localeCompare(b));
  }
  function updateHostTargetGrid() {
    if (!host) return;
    const grid = $('host-target-grid'); grid.replaceChildren();
    const live = activeStagesForSession();
    const activeCount = live.filter(([, stage]) => stage.status === 'playing').length;
    $('host-game-status').textContent = activeCount ? activeCount + (activeCount === 1 ? ' stage live' : ' stages live')
      : live.length ? 'Class complete' : globalGame?.gameStatus === 'playing' ? 'Waiting for students' : 'Waiting for stages';
    if (!live.length) {
      const note = document.createElement('p');
      note.textContent = globalGame?.gameStatus === 'playing' ? 'Waiting for students to join a stage.' : 'Start the class to see target letters.';
      grid.append(note);
      return;
    }
    for (const [id, stage] of live) {
      const card = document.createElement('article'); card.className = 'host-target-card';
      const name = document.createElement('span'); name.textContent = title(Number(id.slice(-2)));
      const round = document.createElement('small');
      const progress = levelProgress(stage.round || 1);
      round.textContent = stage.status === 'finished' ? 'COMPLETE'
        : 'LEVEL ' + progress.level + ' · LETTER ' + progress.letter + ' / ' + progress.total;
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
          .then(() => say('Class is waiting. Start the letter hunt whenever you are ready.'))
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
    if (Object.values(stageDocs).some(stage => (stage.members || []).length > 1)) {
      say('Old two-student stages still exist. Click Restart all stages before starting solo mode.', true); return;
    }
    startingGlobalGame = true; updateHostBar();
    const ref = db.collection('settings').doc('lobby'), sessionId = makeToken();
    try {
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data().active !== true) throw new Error('Create a guest link before starting the class.');
        tx.update(ref, {gameStatus: 'playing', gameSessionId: sessionId, gameStartedAt: firebase.firestore.FieldValue.serverTimestamp(), gameRound: 1, gameTarget: null});
      });
      globalGame = {...globalGame, active: true, gameStatus: 'playing', gameSessionId: sessionId, gameRound: 1, gameTarget: null};
      updateHostBar(); updateHostTargetGrid(); await startReadyStages(sessionId);
      say('Letter hunt started. Stages begin as students join.');
    } catch (e) {
      const message = e.code === 'permission-denied' || /insufficient permissions/i.test(e.message || '')
        ? 'Teacher access was denied. Sign in with the teacher account authorized in firestore.rules.'
        : e.message;
      say('Could not start the letter hunt: ' + message, true);
    }
    finally { startingGlobalGame = false; updateHostBar(); }
  }

  async function restartAllStages() {
    if (!host || startingGlobalGame || !confirm('Restart all 35 stages? This clears every student seat and letter progress. Students will need to rejoin.')) return;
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
      updateHostTargetGrid(); say('All stages are reset. Students can rejoin, then start the letter hunt.');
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
        if ((stage.status === 'playing' || stage.status === 'finished') && stage.globalSessionId === sessionId) return;
        const originalMembers = stage.members || [];
        const members = originalMembers.filter(member => member !== teacherUid && presenceFresh(stage.memberActivity?.[member]));
        if (host && members.length !== originalMembers.length) {
          const activity = Object.fromEntries(members.map(member => [member, stage.memberActivity?.[member]]));
          tx.update(stageRef, {members, memberActivity: activity, round: 0,
            target: '', letters: [], found: false, foundAt: null, status: 'waiting'});
          return;
        }
        if (members.length !== 1) return;
        const round = newRound();
        tx.update(stageRef, {round: 1, target: round.target, letters: round.letters,
          found: false, foundAt: null, status: 'playing', globalSessionId: sessionId});
      });
    } catch (e) {
      if (host) say('Could not start ' + title(Number(id.slice(-2))) + ': ' + e.message, true);
    } finally { startingStages.delete(busyKey); }
  }

  async function clearStage() {
    if (!host || !stageId || !confirm('Clear this stage and remove its student?')) return;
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
    $('player-game-screen').hidden = host;
    const round = Number(data.round || 1), progress = levelProgress(round), completed = data.status === 'finished';
    $('level-number').textContent = progress.level;
    $('round-number').textContent = progress.letter;
    $('round-total').textContent = progress.total;
    $('target').textContent = data.target || '?';
    $('target-label').hidden = completed;
    $('target').hidden = completed;
    $('completion-message').hidden = !completed;
    $('play-again').hidden = !completed;
    $('message').textContent = completed ? 'You found all 24 letters. Great work!'
      : data.round > renderedRound && renderedRound > 0 ? 'Found it! Here is your next letter.'
      : 'Find and circle the letter shown.';
    board.querySelectorAll('.letter').forEach(el => el.remove());
    (data.letters || []).forEach(item => {
      const el = document.createElement('span'); el.className = 'letter'; el.textContent = item.char;
      el.style.left = item.x + '%'; el.style.top = item.y + '%'; el.style.setProperty('--font-size', item.size + 'cqw'); el.style.setProperty('--rot', item.rot); board.insertBefore(el, canvas);
    });
    resizeCanvas(); canDraw = !host && seat === 0 && data.status === 'playing' && data.found !== true; canvas.classList.toggle('drawing-disabled', !canDraw);
    if (data.found === true) drawFoundRing();
    renderedRound = round;
  }

  function point(e) { const r = canvas.getBoundingClientRect(); return {x: e.clientX - r.left, y: e.clientY - r.top}; }
  function startDraw(e) {
    if (!canDraw || e.button > 0) return; points = [point(e)]; canvas.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
    ctx.strokeStyle = '#c9f36a'; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  }
  function moveDraw(e) { if (!points.length) return; const p = point(e); points.push(p); ctx.lineTo(p.x, p.y); ctx.stroke(); }
  function endDraw() {
    if (!points.length) return; ctx.closePath(); const valid = isTargetCircled(points); points = [];
    if (valid) markFound(); else { $('message').textContent = 'Not quite. Try circling the called letter.'; setTimeout(() => { if (canDraw) ctx.clearRect(0, 0, canvas.width, canvas.height); }, 450); }
  }
  function isTargetCircled(p) {
    if (p.length < 10 || !data?.letters?.length) return false;
    const xs = p.map(v => v.x), ys = p.map(v => v.y), minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const w = maxX - minX, h = maxY - minY, first = p[0], last = p[p.length - 1], close = Math.hypot(last.x - first.x, last.y - first.y), ratio = w / Math.max(h, 1);
    const item = data.letters.find(v => v.char === data.target), r = board.getBoundingClientRect(); if (!item) return false;
    const x = item.x * r.width / 100, y = item.y * r.height / 100;
    return x >= minX && x <= maxX && y >= minY && y <= maxY && w > 24 && h > 24 && ratio > .48 && ratio < 2.1 && close < Math.max(24, Math.max(w, h) * .35);
  }
  async function markFound() {
    const ref = db.collection('stages').doc(stageId), roundNo = data.round;
    try { await db.runTransaction(async tx => {
      const snap = await tx.get(ref); if (!snap.exists) return; const latest = snap.data();
      if (latest.status !== 'playing' || latest.round !== roundNo || latest.found === true) return;
      if (roundNo === TOTAL_LETTERS) {
        tx.update(ref, {found: true, foundAt: firebase.firestore.FieldValue.serverTimestamp(), status: 'finished'});
        return;
      }
      const next = newRound();
      tx.update(ref, {round: roundNo + 1, target: next.target, letters: next.letters,
        found: false, foundAt: null, status: 'playing'});
    }); } catch (e) { say('Could not mark the letter found: ' + e.message, true); }
  }
  async function playAgain() {
    if (!guest || !stageId || data?.status !== 'finished') return;
    const stageRef = db.collection('stages').doc(stageId), lobbyRef = db.collection('settings').doc('lobby');
    try {
      await db.runTransaction(async tx => {
        const [stageSnap, lobbySnap] = await Promise.all([tx.get(stageRef), tx.get(lobbyRef)]);
        if (!stageSnap.exists || !lobbySnap.exists) throw new Error('The stage or class is no longer available.');
        const stage = stageSnap.data(), lobbyData = lobbySnap.data();
        if (lobbyData.active !== true || lobbyData.gameStatus !== 'playing'
          || lobbyData.gameSessionId !== stage.globalSessionId) {
          throw new Error('The teacher has ended the alphabet hunt.');
        }
        if (stage.status !== 'finished' || stage.members?.[0] !== uid) {
          throw new Error('This stage is not ready to replay.');
        }
        const first = newRound();
        tx.update(stageRef, {round: 1, target: first.target, letters: first.letters,
          found: false, foundAt: null, status: 'playing'});
      });
    } catch (e) { say('Could not start another playthrough: ' + e.message, true); }
  }
  function celebrate() {
    const layer = $('confetti'), colors = ['#c9f36a', '#ff5c68', '#58a6ff', '#ffd166', '#f7aef8'];
    layer.replaceChildren();
    for (let i = 0; i < 80; i++) {
      const piece = document.createElement('span'); piece.className = 'confetti-piece';
      piece.style.left = Math.random() * 100 + '%';
      piece.style.backgroundColor = colors[i % colors.length];
      piece.style.setProperty('--fall-duration', (2 + Math.random() * 1.8) + 's');
      piece.style.setProperty('--fall-delay', Math.random() * .35 + 's');
      piece.style.setProperty('--fall-drift', (Math.random() * 220 - 110) + 'px');
      piece.style.setProperty('--spin', Math.random() * 1080 + 'deg');
      layer.append(piece);
    }
    clearTimeout(confettiTimer);
    confettiTimer = setTimeout(() => layer.replaceChildren(), 4500);
  }
  function drawFoundRing() {
    const item = data.letters.find(v => v.char === data.target); if (!item) return; const r = board.getBoundingClientRect();
    ctx.beginPath(); ctx.ellipse(item.x * r.width / 100, item.y * r.height / 100, 29, 25, 0, 0, Math.PI * 2);
    ctx.strokeStyle = '#c9f36a'; ctx.lineWidth = 6; ctx.stroke();
  }
  async function leaveStage() {
    if (!stageId || !uid) return closeStage(); const id = stageId, ref = db.collection('stages').doc(id);
    try { await db.runTransaction(async tx => {
      const s = await tx.get(ref); if (!s.exists) return; const d = s.data(); if (!d.members.includes(uid)) return;
      const remaining = d.members.filter(v => v !== uid), activity = {...(d.memberActivity || {})}; delete activity[uid];
      if (!remaining.length) tx.delete(ref); else tx.update(ref, {members: remaining, memberActivity: activity, round: 0, target: '', letters: [], found: false, foundAt: null, status: 'waiting'});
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
  $('leave').addEventListener('click', leaveStage); $('back').addEventListener('click', backToStages);
  $('create-guest-link').addEventListener('click', createGlobalLink); $('copy-guest-link').addEventListener('click', copyGlobalLink);
  $('teacher-mode').addEventListener('click', toggleTeacher); $('teacher-login').addEventListener('submit', teacherLogin);
  $('lock-stage').addEventListener('click', toggleLock); $('clear-stage').addEventListener('click', clearStage); $('end-class').addEventListener('click', endClass);
  $('start-rush').addEventListener('click', startRush);
  $('restart-stages').addEventListener('click', restartAllStages);
  $('play-again').addEventListener('click', playAgain);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshPlayerPresence();
  });
  window.addEventListener('online', refreshPlayerPresence);
  window.addEventListener('resize', () => { if (data?.letters) renderGame(); }); initialize();
})();
