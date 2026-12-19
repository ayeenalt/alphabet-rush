const config = window.ALPHABET_RUSH_FIREBASE || {};
const teacherUid = config.teacherUid || '';
const guestToken = new URLSearchParams(window.location.search).get('guest');
const HOUR_MS = 60 * 60 * 1000;
const MAX_MISSING = 5;
const letters = 'abcdefghijklmnopqrstuvwxyz';
const celebrationColors = ['#e94f64', '#ffb938', '#3da982', '#4b9bd2', '#a474cf'];
const items = [
  { word: 'Star', image: 'image01.png' },
  { word: 'snowman', image: 'image02.png' },
  { word: 'santa claus', image: 'image03.png' },
  { word: 'reindeer', image: 'image04.png' },
  { word: 'present', image: 'image05.png' },
  { word: 'ornament', image: 'image06.png' },
  { word: 'elf', image: 'image07.png' },
  { word: 'cookies', image: 'image08.png' },
  { word: 'milk', image: 'image09.png' },
  { word: 'christmas', image: 'image10.png' },
  { word: 'christmas tree', image: 'image11.png' },
  { word: 'candy cane', image: 'image12.png' },
  { word: 'bells', image: 'image13.png' },
  { word: 'angels', image: 'image14.png' },
  { word: 'church', image: 'image15.png' }
];
const $ = (selector) => document.querySelector(selector);
const keyboard = $('#keyboard');
const celebration = $('#celebration');
let auth;
let db;
let linkExpiresAt = 0;
let order = [];
let stage = 0;
let blanks = [];
let entries = {};
let selected = -1;
let complete = false;
let gameActive = false;
let joining = false;
let anonymousSignInPending = false;
let countdownTimer;
let celebrationTimer;

function showOnly(selector) {
  ['#teacher-view', '#teacher-login-view', '#guest-view', '#link-message']
    .forEach((view) => { $(view).hidden = view !== selector; });
}

function showLinkMessage(title, message) {
  gameActive = false;
  window.clearInterval(countdownTimer);
  $('#link-message-title').textContent = title;
  $('#link-message-copy').textContent = message;
  showOnly('#link-message');
}

function celebrateCompletion() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  celebration.replaceChildren();
  celebration.classList.toggle('reduced-motion', reducedMotion);

  for (let index = 0; index < 48; index += 1) {
    const isSnowflake = index % 3 === 0;
    const piece = document.createElement('span');
    piece.className = isSnowflake ? 'celebration-snowflake' : 'celebration-confetti';
    if (isSnowflake) piece.textContent = index % 2 === 0 ? '\u2744' : '\u2745';
    piece.style.setProperty('--left', `${Math.random() * 100}%`);
    piece.style.setProperty('--delay', `${Math.random() * 1.2}s`);
    piece.style.setProperty('--duration', `${3 + Math.random() * 2.2}s`);
    piece.style.setProperty('--drift', `${Math.round((Math.random() - 0.5) * 140)}px`);
    piece.style.setProperty('--spin', `${360 + Math.random() * 720}deg`);
    piece.style.setProperty('--size', `${14 + Math.random() * 16}px`);
    piece.style.setProperty('--reduced-top', `${5 + Math.random() * 85}vh`);
    piece.style.setProperty('--confetti-color', celebrationColors[index % celebrationColors.length]);
    celebration.append(piece);
  }

  window.clearTimeout(celebrationTimer);
  celebrationTimer = window.setTimeout(() => {
    celebration.replaceChildren();
    celebration.classList.remove('reduced-motion');
  }, reducedMotion ? 4500 : 6500);
}

function shuffled(values) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

function currentWord() {
  return items[order[stage]].word.toLowerCase();
}

function chooseMissing(word) {
  const indices = [...word]
    .map((character, index) => letters.includes(character) ? index : null)
    .filter((index) => index !== null);
  const count = Math.min(MAX_MISSING, Math.max(2, Math.round(indices.length * 0.38)));
  return shuffled(indices).slice(0, count).sort((a, b) => a - b);
}

function drawSlots() {
  const word = currentWord();
  const answer = $('#answer');
  answer.replaceChildren();
  for (let index = 0; index < word.length; index += 1) {
    const character = word[index];
    if (character === ' ') {
      const gap = document.createElement('span');
      gap.className = 'answer-gap';
      gap.setAttribute('aria-hidden', 'true');
      answer.append(gap);
      continue;
    }

    const slot = document.createElement('button');
    slot.type = 'button';
    slot.className = 'letter-slot';
    if (blanks.includes(index)) {
      const entry = entries[index] || '';
      slot.classList.add('missing');
      slot.textContent = entry || '\u00a0';
      slot.setAttribute('aria-label', `Missing letter ${index + 1}, ${entry || 'empty'}`);
      slot.setAttribute('aria-pressed', String(selected === index && !complete));
      if (selected === index && !complete) slot.classList.add('selected');
      if (complete) slot.classList.add('ok');
      slot.disabled = complete;
      slot.addEventListener('click', () => {
        if (gameActive && !complete) {
          selected = index;
          drawSlots();
        }
      });
    } else {
      slot.textContent = character;
      slot.disabled = true;
      slot.setAttribute('aria-label', `Given letter ${character}`);
    }
    answer.append(slot);
  }
}

function paintRound() {
  drawSlots();
  $('#progress').textContent = `${stage + 1} / ${items.length}`;
  const remaining = blanks.length - Object.keys(entries).length;
  $('#blanks-left').textContent = complete
    ? 'Word complete!'
    : `${remaining} blank${remaining === 1 ? '' : 's'} left`;
  $('#next').textContent = stage === items.length - 1 ? 'Finish activity' : 'Next picture';
  $('#check').disabled = complete;
  $('#clear').disabled = complete || Object.keys(entries).length === 0;
  $('#erase').disabled = complete || Object.keys(entries).length === 0;
  keyboard.querySelectorAll('.key').forEach((button) => {
    button.disabled = complete;
  });
  $('#progress').setAttribute('aria-label', `Picture ${stage + 1} of ${items.length}`);
}

function showRound() {
  complete = false;
  entries = {};
  const item = items[order[stage]];
  blanks = chooseMissing(item.word.toLowerCase());
  selected = blanks[0] ?? -1;
  $('#picture').src = `images/${item.image}`;
  $('#picture').alt = 'Christmas picture clue';
  $('#feedback').textContent = 'Select a blank, then choose a letter.';
  $('#feedback').className = 'feedback';
  $('#next').disabled = true;
  paintRound();
}

function startActivity() {
  if (linkExpiresAt && !updateCountdown()) return;
  window.clearTimeout(celebrationTimer);
  celebration.replaceChildren();
  celebration.classList.remove('reduced-motion');
  gameActive = true;
  order = shuffled(items.map((_, index) => index));
  stage = 0;
  showOnly('#guest-view');
  showRound();
}

function enterLetter(letter) {
  if (!gameActive || complete || selected < 0 || !letters.includes(letter)) return;
  if (linkExpiresAt && Date.now() >= linkExpiresAt) {
    updateCountdown();
    return;
  }
  entries[selected] = letter;
  const nextBlank = blanks.find((index) => index > selected && !(index in entries))
    ?? blanks.find((index) => !(index in entries));
  selected = nextBlank ?? selected;
  $('#feedback').textContent = 'Keep going, then check your answer.';
  $('#feedback').className = 'feedback';
  paintRound();
}

function erase() {
  if (!gameActive || complete) return;
  if (selected in entries) {
    delete entries[selected];
  } else {
    const filled = blanks.filter((index) => index in entries);
    if (filled.length) {
      selected = filled[filled.length - 1];
      delete entries[selected];
    }
  }
  paintRound();
}

function clearEntries() {
  if (!gameActive || complete) return;
  entries = {};
  selected = blanks[0] ?? -1;
  $('#feedback').textContent = 'Select a blank, then choose a letter.';
  $('#feedback').className = 'feedback';
  paintRound();
}

function checkAnswer() {
  if (!gameActive || complete) return;
  if (linkExpiresAt && Date.now() >= linkExpiresAt) {
    updateCountdown();
    return;
  }
  if (blanks.some((index) => !(index in entries))) {
    $('#feedback').textContent = 'Fill in all the blanks first.';
    $('#feedback').className = 'feedback bad';
    return;
  }
  const word = currentWord();
  const wrong = blanks.filter((index) => entries[index] !== word[index]);
  if (wrong.length) {
    $('#feedback').textContent = 'Not quite. Try those letters again!';
    $('#feedback').className = 'feedback bad';
    selected = wrong[0];
    drawSlots();
    return;
  }
  complete = true;
  selected = -1;
  $('#feedback').textContent = '🌟 Wonderful! You spelled it correctly!';
  $('#feedback').className = 'feedback good';
  $('#next').disabled = false;
  paintRound();
}

function nextRound() {
  if (!gameActive || !complete || $('#next').disabled) return;
  if (linkExpiresAt && Date.now() >= linkExpiresAt) {
    updateCountdown();
    return;
  }
  if (stage === items.length - 1) {
    $('#feedback').textContent = '🎉 All 15 pictures complete! Well done!';
    $('#next').disabled = true;
    celebrateCompletion();
    return;
  }
  stage += 1;
  showRound();
}

function updateCountdown() {
  const minutesLeft = Math.ceil((linkExpiresAt - Date.now()) / 60000);
  if (minutesLeft <= 0) {
    window.clearInterval(countdownTimer);
    if (guestToken) {
      showLinkMessage('This class link has expired', 'Ask your teacher to create and share a new student link.');
    } else {
      $('#host-expiry').textContent = 'Expired — create a new link';
      $('#teacher-message').textContent = 'This student link has expired. Create a new one for the class.';
    }
    return false;
  }
  const text = `Link expires in ${minutesLeft} minute${minutesLeft === 1 ? '' : 's'}.`;
  $('#link-countdown').textContent = text;
  $('#host-expiry').textContent = text;
  return true;
}

async function createStudentLink() {
  const button = $('#create-link');
  button.disabled = true;
  $('#teacher-message').textContent = 'Creating your class link…';
  try {
    const linkRef = db.collection('christmasMatchingLinks').doc();
    linkExpiresAt = Date.now() + HOUR_MS;
    await linkRef.set({
      createdBy: auth.currentUser.uid,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      expiresAt: firebase.firestore.Timestamp.fromMillis(linkExpiresAt)
    });
    const url = new URL('./', window.location.href);
    url.searchParams.set('guest', linkRef.id);
    $('#student-link').value = url.toString();
    $('#share-panel').hidden = false;
    $('#teacher-message').textContent = 'Share this one link with the class. Every student plays independently.';
    $('#qr-code').replaceChildren();
    if (window.QRCode) {
      new window.QRCode($('#qr-code'), {
        text: url.toString(),
        width: 168,
        height: 168,
        correctLevel: window.QRCode.CorrectLevel.M
      });
    } else {
      $('#qr-code').textContent = 'QR code unavailable. Copy and share the link above.';
    }
    updateCountdown();
    window.clearInterval(countdownTimer);
    countdownTimer = window.setInterval(updateCountdown, 30000);
  } catch (error) {
    $('#teacher-message').textContent = `Could not create the class link: ${error.message}`;
    console.error('Could not create the Christmas Missing Letters link.', error);
  } finally {
    button.disabled = false;
  }
}

async function joinStudentLink() {
  if (joining) return;
  joining = true;
  try {
    if (!/^[A-Za-z0-9]{20}$/.test(guestToken || '')) {
      showLinkMessage('This student link is not valid', 'Ask your teacher to create and share a new student link.');
      return;
    }
    const snapshot = await db.collection('christmasMatchingLinks').doc(guestToken).get();
    if (!snapshot.exists) {
      showLinkMessage('This class link is unavailable', 'Ask your teacher to create and share a new student link.');
      return;
    }
    const expiresAt = snapshot.data().expiresAt;
    if (!expiresAt || typeof expiresAt.toMillis !== 'function' || expiresAt.toMillis() <= Date.now()) {
      showLinkMessage('This class link has expired', 'Ask your teacher to create and share a new student link.');
      return;
    }
    linkExpiresAt = expiresAt.toMillis();
    showOnly('#guest-view');
    updateCountdown();
    window.clearInterval(countdownTimer);
    countdownTimer = window.setInterval(updateCountdown, 30000);
    startActivity();
  } catch (error) {
    console.error('Could not verify the Christmas Missing Letters link.', error);
    showLinkMessage('Could not open this class link', 'Check your internet connection and ask your teacher to resend the link.');
  } finally {
    joining = false;
  }
}

async function handleAuthState(user) {
  if (guestToken) {
    if (!user) {
      if (!anonymousSignInPending) {
        anonymousSignInPending = true;
        auth.signInAnonymously().then(() => {
          anonymousSignInPending = false;
        }).catch((error) => {
          anonymousSignInPending = false;
          console.error('Could not sign in to join Christmas Missing Letters.', error);
          showLinkMessage('Could not open this class link', 'Check your internet connection and try the student link again.');
        });
      }
      return;
    }
    await joinStudentLink();
    return;
  }
  if (user && teacherUid && user.uid === teacherUid) {
    showOnly('#teacher-view');
  } else {
    showOnly('#teacher-login-view');
  }
}

for (const letter of letters) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'key';
  button.textContent = letter;
  button.addEventListener('click', () => enterLetter(letter));
  keyboard.append(button);
}

$('#teacher-login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorBox = $('#login-error');
  errorBox.hidden = true;
  try {
    if (!teacherUid) throw new Error('The teacher account is not configured for this activity.');
    if (auth.currentUser) await auth.signOut();
    const result = await auth.signInWithEmailAndPassword(
      $('#teacher-email').value.trim(),
      $('#teacher-password').value
    );
    if (result.user.uid !== teacherUid) {
      await auth.signOut();
      throw new Error('This account is not the teacher account for this activity.');
    }
  } catch (error) {
    errorBox.textContent = error.message || 'Teacher sign-in failed.';
    errorBox.hidden = false;
    console.error('Teacher sign-in failed for Christmas Missing Letters.', error);
  }
});

$('#create-link').addEventListener('click', createStudentLink);
$('#teacher-sign-out').addEventListener('click', () => auth.signOut().catch((error) => {
  $('#teacher-message').textContent = `Could not sign out: ${error.message}`;
}));
$('#copy-link').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#student-link').value);
    $('#teacher-message').textContent = 'Student link copied. Share the same link with all 35 students.';
  } catch (error) {
    $('#student-link').select();
    $('#teacher-message').textContent = 'Copy the selected link and share it with the class.';
  }
});
$('#erase').addEventListener('click', erase);
$('#clear').addEventListener('click', clearEntries);
$('#check').addEventListener('click', checkAnswer);
$('#next').addEventListener('click', nextRound);
$('#restart').addEventListener('click', startActivity);
window.addEventListener('resize', () => {
  if (gameActive && order.length) paintRound();
});
document.addEventListener('keydown', (event) => {
  if (!gameActive || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  if (event.key.length === 1 && letters.includes(event.key.toLowerCase())) {
    event.preventDefault();
    enterLetter(event.key.toLowerCase());
  } else if (event.key === 'Backspace') {
    event.preventDefault();
    erase();
  } else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault();
    checkAnswer();
  }
});

if (!window.firebase || !firebase.apps || !window.ALPHABET_RUSH_FIREBASE) {
  showLinkMessage('Activity could not connect', 'Refresh the page. If the problem continues, ask the teacher for help.');
  console.error('Firebase SDK or app configuration is unavailable.');
} else {
  try {
    const { teacherUid: ignoredTeacherUid, ...firebaseConfig } = config;
    const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(firebaseConfig);
    auth = app.auth();
    db = app.firestore();
    auth.onAuthStateChanged(handleAuthState, (error) => {
      console.error('Authentication state could not be read.', error);
      showLinkMessage('Activity could not connect', 'Refresh the page and try again.');
    });
  } catch (error) {
    console.error('Could not initialize Christmas Missing Letters.', error);
    showLinkMessage('Activity could not connect', 'Refresh the page. If the problem continues, ask the teacher for help.');
  }
}
