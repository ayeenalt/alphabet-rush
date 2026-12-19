const config = window.ALPHABET_RUSH_FIREBASE || {};
const teacherUid = config.teacherUid || '';
const guestToken = new URLSearchParams(window.location.search).get('guest');
const HOUR_MS = 60 * 60 * 1000;
const MAX_MISTAKES = 6;
const alphabet = 'abcdefghijklmnopqrstuvwxyz';
const items = [
  { word: 'star', image: 'image01.png' },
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
let auth;
let db;
let linkExpiresAt = 0;
let order = [];
let roundIndex = 0;
let guessed = new Set();
let mistakes = 0;
let ended = false;
let gameActive = false;
let joining = false;
let anonymousSignInPending = false;
let countdownTimer;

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

function shuffled(values) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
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

function paintRound() {
  const item = items[order[roundIndex]];
  const word = item.word;
  const wordContainer = $('#word');
  wordContainer.replaceChildren();
  for (const character of word) {
    const slot = document.createElement('span');
    slot.className = character === ' ' ? 'space' : 'slot';
    slot.textContent = character === ' ' ? '\u00a0' : guessed.has(character) ? character : '';
    wordContainer.append(slot);
  }

  const trackWidth = $('.track').getBoundingClientRect().width;
  const travel = Math.max(0, trackWidth - 40);
  $('#penguin').style.transform = `translateX(${travel * mistakes / MAX_MISTAKES}px)`;
  $('#track-progress').style.width = `${mistakes / MAX_MISTAKES * 100}%`;
  $('#tries').textContent = `${MAX_MISTAKES - mistakes} wrong guesses left`;
  $('#round').textContent = `PICTURE ${roundIndex + 1} OF ${items.length}`;
  $('#round-footer').textContent = `Picture ${roundIndex + 1} of ${items.length}`;
  $('#next').textContent = roundIndex === items.length - 1 ? 'Finish activity' : 'Next picture';

  for (const button of keyboard.children) {
    const letter = button.textContent;
    const isGuessed = guessed.has(letter);
    button.disabled = ended || isGuessed;
    button.className = `key${isGuessed ? word.includes(letter) ? ' right' : ' wrong' : ''}`;
  }
}

function showRound() {
  ended = false;
  mistakes = 0;
  guessed = new Set();
  const item = items[order[roundIndex]];
  $('#picture').src = `images/${item.image}`;
  $('#picture').alt = 'Christmas picture clue';
  $('#feedback').textContent = 'Choose a letter!';
  $('#next').disabled = true;
  paintRound();
}

function startActivity() {
  if (linkExpiresAt && !updateCountdown()) return;
  gameActive = true;
  order = shuffled(items.map((_, index) => index));
  roundIndex = 0;
  showOnly('#guest-view');
  showRound();
}

function guess(letter) {
  if (!gameActive || ended || guessed.has(letter) || !alphabet.includes(letter)) return;
  if (linkExpiresAt && Date.now() >= linkExpiresAt) {
    updateCountdown();
    return;
  }

  guessed.add(letter);
  const word = items[order[roundIndex]].word;
  if (!word.includes(letter)) mistakes += 1;
  const solved = [...word].every((character) => character === ' ' || guessed.has(character));
  if (solved) {
    ended = true;
    $('#feedback').textContent = '🌟 Wonderful! You found the word and saved the fish!';
    $('#next').disabled = false;
  } else if (mistakes >= MAX_MISTAKES) {
    ended = true;
    for (const character of word) {
      if (alphabet.includes(character)) guessed.add(character);
    }
    $('#feedback').textContent = `🐧 The penguin caught the fish! The word was ${word}.`;
    $('#next').disabled = false;
  } else {
    $('#feedback').textContent = word.includes(letter)
      ? '✅ Nice! That letter is in the word.'
      : 'Keep trying! The penguin moved closer.';
  }
  paintRound();
}

function nextRound() {
  if (!gameActive || !ended || $('#next').disabled) return;
  if (linkExpiresAt && Date.now() >= linkExpiresAt) {
    updateCountdown();
    return;
  }
  if (roundIndex === items.length - 1) {
    $('#feedback').textContent = '🎉 You completed all 15 Christmas clues!';
    $('#next').disabled = true;
    return;
  }
  roundIndex += 1;
  showRound();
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
    console.error('Could not create the Penguin and Fish Word Chase link.', error);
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
    console.error('Could not verify the Penguin and Fish Word Chase link.', error);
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
          console.error('Could not sign in to join the Penguin and Fish Word Chase.', error);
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

for (const letter of alphabet) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'key';
  button.textContent = letter;
  button.addEventListener('click', () => guess(letter));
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
    console.error('Teacher sign-in failed for Penguin and Fish Word Chase.', error);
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
$('#restart').addEventListener('click', startActivity);
$('#next').addEventListener('click', nextRound);
window.addEventListener('resize', () => {
  if (gameActive && order.length) paintRound();
});
document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
  if (event.target instanceof HTMLElement && event.target.isContentEditable) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const letter = event.key.toLowerCase();
  if (!alphabet.includes(letter)) return;
  event.preventDefault();
  guess(letter);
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
    console.error('Could not initialize Penguin and Fish Word Chase.', error);
    showLinkMessage('Activity could not connect', 'Refresh the page. If the problem continues, ask the teacher for help.');
  }
}
