const $ = (selector) => document.querySelector(selector);
const config = window.ALPHABET_RUSH_FIREBASE || {};
const teacherUid = config.teacherUid || '';
const guestToken = new URLSearchParams(window.location.search).get('guest');
const HOUR_MS = 60 * 60 * 1000;
const MAX_HINTS = 4;
const PIXEL_RESOLUTIONS = [12, 24, 48, 96];
const items = [
  { word: 'Star', image: 'image01.png' },
  { word: 'Snowman', image: 'image02.png' },
  { word: 'Santa Claus', image: 'image03.png' },
  { word: 'Reindeer', image: 'image04.png' },
  { word: 'Present', image: 'image05.png' },
  { word: 'Ornament', image: 'image06.png' },
  { word: 'Elf', image: 'image07.png' },
  { word: 'Cookies', image: 'image08.png' },
  { word: 'Milk', image: 'image09.png' },
  { word: 'Christmas', image: 'image10.png' },
  { word: 'Christmas tree', image: 'image11.png' },
  { word: 'Candy cane', image: 'image12.png' },
  { word: 'Bells', image: 'image13.png' },
  { word: 'Angels', image: 'image14.png' },
  { word: 'Church', image: 'image15.png' }
];
const choices = [...document.querySelectorAll('.choice')];
let auth;
let db;
let linkExpiresAt = 0;
let order = [];
let step = 0;
let answered = false;
let hintCount = 0;
let currentPicture;
let choiceMotion = [];
let animationFrame = 0;
let lastAnimationTime = 0;
let keyboardNavigation = false;
let joining = false;
let anonymousSignInPending = false;
let countdownTimer;

function showOnly(id) {
  ['#teacher-view', '#teacher-login-view', '#guest-view', '#link-message']
    .forEach((selector) => { $(selector).hidden = selector !== id; });
}

function showLinkMessage(title, message) {
  stopChoiceMovement();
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

function renderQuestion() {
  const itemIndex = order[step];
  const item = items[itemIndex];
  const optionWords = shuffled([
    item.word,
    ...shuffled(items.filter((_, index) => index !== itemIndex).map((other) => other.word)).slice(0, 2)
  ]);
  answered = false;
  hintCount = 0;
  currentPicture = new Image();
  currentPicture.onload = drawPixelatedPicture;
  currentPicture.onerror = () => {
    $('#feedback').textContent = 'This picture could not load. Please reload the activity.';
  };
  currentPicture.src = `images/${item.image}`;
  $('#picture-count').textContent = `PICTURE ${step + 1} OF ${items.length}`;
  $('#instruction').textContent = 'Click or tap the matching word on a moving sleigh!';
  $('#instruction').hidden = false;
  $('#answer-reveal').hidden = true;
  $('#answer-reveal').textContent = '';
  $('#game-stage').classList.remove('is-answered');
  $('#feedback').textContent = 'Choose the matching word.';
  $('#feedback').hidden = false;
  $('#next').hidden = false;
  $('#next').disabled = true;
  $('#complete-panel').hidden = true;
  $('#hint-controls').hidden = false;
  $('#choices').hidden = false;
  updateHintStatus();

  choices.forEach((button, index) => {
    button.className = 'choice';
    button.textContent = optionWords[index];
    button.disabled = false;
    button.onclick = () => selectAnswer(button, optionWords[index] === item.word);
  });
  startChoiceMovement();
}

function drawPixelatedPicture() {
  const canvas = $('#picture');
  const context = canvas.getContext('2d');
  const image = currentPicture;
  if (!image || !image.complete || !image.naturalWidth) return;
  const resolution = hintCount >= MAX_HINTS
    ? canvas.width
    : PIXEL_RESOLUTIONS[hintCount];
  const scale = Math.min(1, resolution / Math.max(image.naturalWidth, image.naturalHeight));
  const smallWidth = Math.max(1, Math.round(image.naturalWidth * scale));
  const smallHeight = Math.max(1, Math.round(image.naturalHeight * scale));
  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = smallWidth;
  smallCanvas.height = smallHeight;
  const smallContext = smallCanvas.getContext('2d');
  smallContext.imageSmoothingEnabled = true;
  smallContext.drawImage(image, 0, 0, smallWidth, smallHeight);

  const fit = Math.min(canvas.width / smallWidth, canvas.height / smallHeight);
  const drawWidth = smallWidth * fit;
  const drawHeight = smallHeight * fit;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingEnabled = false;
  context.drawImage(
    smallCanvas,
    (canvas.width - drawWidth) / 2,
    (canvas.height - drawHeight) / 2,
    drawWidth,
    drawHeight
  );
  canvas.setAttribute('aria-label', hintCount >= MAX_HINTS
    ? 'Christmas picture revealed'
    : `Pixelated Christmas mystery picture, ${hintCount} of ${MAX_HINTS} hints used`);
}

function updateHintStatus() {
  const button = $('#reveal-hint');
  const complete = hintCount >= MAX_HINTS;
  button.disabled = complete;
  button.textContent = complete ? 'Picture revealed!' : 'Reveal a hint';
  $('#hint-status').textContent = complete
    ? 'Picture fully revealed'
    : `Picture hidden · ${hintCount} of ${MAX_HINTS} hints used`;
}

function pauseChoiceMovement() {
  if (animationFrame) window.cancelAnimationFrame(animationFrame);
  animationFrame = 0;
  lastAnimationTime = 0;
}

function resumeChoiceMovement() {
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (choiceMotion.length && !animationFrame && !answered && !reducedMotion) {
    animationFrame = window.requestAnimationFrame(moveChoiceCards);
  }
}

function stopChoiceMovement() {
  pauseChoiceMovement();
  choiceMotion = [];
}

function moveChoiceCards(timestamp) {
  if (!choiceMotion.length) return;
  if (!lastAnimationTime) lastAnimationTime = timestamp;
  const delta = Math.min((timestamp - lastAnimationTime) / 1000, 0.05);
  lastAnimationTime = timestamp;

  choiceMotion.forEach((card) => {
    let nextX = card.x + card.vx * delta;
    let nextY = card.y + card.vy * delta;
    if (nextX < 0) {
      nextX = 0;
      card.vx = Math.abs(card.vx);
    } else if (nextX > card.maxX) {
      nextX = card.maxX;
      card.vx = -Math.abs(card.vx);
    }
    if (nextY < 0) {
      nextY = 0;
      card.vy = Math.abs(card.vy);
    } else if (nextY > card.maxY) {
      nextY = card.maxY;
      card.vy = -Math.abs(card.vy);
    }
    const candidate = { ...card, x: nextX, y: nextY };
    const collides = choiceMotion.some((other) => other !== card && cardsOverlap(candidate, other));
    if (collides) {
      card.vx *= -1;
      card.vy *= -1;
    } else {
      card.x = nextX;
      card.y = nextY;
    }
    card.button.style.transform = `translate(${card.x}px, ${card.y}px)`;
  });
  animationFrame = window.requestAnimationFrame(moveChoiceCards);
}

function cardsOverlap(first, second) {
  const gap = 8;
  return first.x < second.x + second.width + gap
    && first.x + first.width + gap > second.x
    && first.y < second.y + second.height + gap
    && first.y + first.height + gap > second.y;
}

function startChoiceMovement() {
  stopChoiceMovement();
  const arena = $('#choices');
  const laneHeight = arena.clientHeight / choices.length;
  choiceMotion = choices.map((button, index) => {
    const width = button.offsetWidth;
    const height = button.offsetHeight;
    const maxX = Math.max(0, arena.clientWidth - width);
    const maxY = Math.max(0, arena.clientHeight - height);
    const x = Math.random() * maxX;
    const y = Math.min(maxY, index * laneHeight + (laneHeight - height) / 2);
    button.style.left = '0px';
    button.style.top = '0px';
    button.style.transform = `translate(${x}px, ${y}px)`;
    return {
      button,
      x,
      y,
      width,
      height,
      maxX,
      maxY,
      vx: (Math.random() < 0.5 ? -1 : 1) * (45 + Math.random() * 45),
      vy: (Math.random() < 0.5 ? -1 : 1) * (35 + Math.random() * 40)
    };
  });
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  animationFrame = window.requestAnimationFrame(moveChoiceCards);
}

window.addEventListener('resize', () => {
  const arena = $('#choices');
  choiceMotion.forEach((card) => {
    card.maxX = Math.max(0, arena.clientWidth - card.button.offsetWidth);
    card.maxY = Math.max(0, arena.clientHeight - card.button.offsetHeight);
    card.x = Math.min(card.x, card.maxX);
    card.y = Math.min(card.y, card.maxY);
    card.button.style.transform = `translate(${card.x}px, ${card.y}px)`;
  });
});

function selectAnswer(button, correct) {
  if (linkExpiresAt && Date.now() >= linkExpiresAt) {
    updateCountdown();
    return;
  }
  if (answered) return;
  if (!correct) {
    button.classList.add('wrong');
    $('#feedback').textContent = 'Not quite—try another word!';
    if (!keyboardNavigation) resumeChoiceMovement();
    return;
  }
  answered = true;
  stopChoiceMovement();
  hintCount = MAX_HINTS;
  drawPixelatedPicture();
  updateHintStatus();
  choices.forEach((choice) => { choice.disabled = true; });
  $('#choices').hidden = true;
  $('#hint-controls').hidden = true;
  $('#instruction').hidden = true;
  $('#answer-reveal').textContent = `Answer: ${button.textContent}`;
  $('#answer-reveal').hidden = false;
  $('#game-stage').classList.add('is-answered');
  $('#feedback').hidden = true;
  $('#next').disabled = false;
}

function celebrate() {
  const container = $('#confetti');
  container.replaceChildren();
  const colors = ['#b51f37', '#176b48', '#efbd55', '#4b8cbd', '#e77b32'];
  for (let index = 0; index < 70; index += 1) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.backgroundColor = colors[index % colors.length];
    piece.style.setProperty('--duration', `${2.5 + Math.random() * 2.5}s`);
    piece.style.setProperty('--delay', `${Math.random() * 0.8}s`);
    piece.style.setProperty('--drift', `${Math.round(Math.random() * 240 - 120)}px`);
    piece.style.setProperty('--spin', `${Math.round(Math.random() * 720)}deg`);
    container.append(piece);
  }
  window.setTimeout(() => container.replaceChildren(), 6000);
}

function finishActivity() {
  stopChoiceMovement();
  $('#picture-count').textContent = 'ALL 15 PICTURES MATCHED!';
  $('#instruction').textContent = 'You did it!';
  const context = $('#picture').getContext('2d');
  context.clearRect(0, 0, $('#picture').width, $('#picture').height);
  currentPicture = null;
  $('#answer-reveal').hidden = true;
  $('#choices').hidden = true;
  $('#hint-controls').hidden = true;
  $('#feedback').textContent = '';
  $('#next').hidden = true;
  $('#complete-panel').hidden = false;
  celebrate();
}

function startActivity() {
  if (linkExpiresAt && !updateCountdown()) return;
  $('#choices').hidden = false;
  order = shuffled(items.map((_, index) => index));
  step = 0;
  renderQuestion();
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
    console.error('Could not create the Christmas matching link.', error);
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
    console.error('Could not verify the Christmas matching link.', error);
    showLinkMessage('Could not open this class link', 'Check your internet connection and ask your teacher to resend the link if the problem continues.');
  } finally {
    joining = false;
  }
}

function showHost() {
  showOnly('#teacher-view');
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
          console.error('Could not sign in to join the Christmas activity.', error);
          showLinkMessage('Could not open this class link', 'Check your internet connection and try the student link again.');
        });
      }
      return;
    }
    await joinStudentLink();
    return;
  }
  if (user && teacherUid && user.uid === teacherUid) {
    showHost();
  } else {
    showOnly('#teacher-login-view');
  }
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
    console.error('Teacher sign-in failed for the Christmas matching activity.', error);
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
$('#reveal-hint').addEventListener('click', () => {
  if (linkExpiresAt && Date.now() >= linkExpiresAt) {
    updateCountdown();
    return;
  }
  if (hintCount >= MAX_HINTS) return;
  hintCount += 1;
  drawPixelatedPicture();
  updateHintStatus();
});
$('#next').addEventListener('click', () => {
  if (linkExpiresAt && Date.now() >= linkExpiresAt) {
    updateCountdown();
    return;
  }
  if (!answered || $('#next').disabled) return;
  if (step === items.length - 1) {
    finishActivity();
    return;
  }
  step += 1;
  renderQuestion();
});
$('#play-again').addEventListener('click', startActivity);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Tab') keyboardNavigation = true;
});
document.addEventListener('pointerdown', () => { keyboardNavigation = false; });
choices.forEach((button) => {
  button.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse' && !answered) pauseChoiceMovement();
  });
  button.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse' && !keyboardNavigation && !answered) resumeChoiceMovement();
  });
  button.addEventListener('pointerdown', () => {
    if (!answered) pauseChoiceMovement();
  });
});
$('#choices').addEventListener('focusin', () => {
  if (keyboardNavigation) pauseChoiceMovement();
});
$('#choices').addEventListener('focusout', (event) => {
  if (keyboardNavigation && !$('#choices').contains(event.relatedTarget) && !answered && !$('#guest-view').hidden) {
    resumeChoiceMovement();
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
    console.error('Could not initialize the Christmas matching activity.', error);
    showLinkMessage('Activity could not connect', 'Refresh the page. If the problem continues, ask the teacher for help.');
  }
}
