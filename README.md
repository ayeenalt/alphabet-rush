# Alphabet Rush

Alphabet Rush has 35 stages, with a two-player cap per stage. The teacher signs in to manage the session, lock or clear a selected stage, end class, and create one guest link/QR for the whole stage lobby. Guest links expire after one hour. Guests open the shared link, choose a stage, and compete on its live board.

Each match has 10 rounds of widely spaced lowercase letters. Player 1 draws in red and Player 2 in blue. The first closed circle around the target wins the point. The teacher advances all active stages together with Next letter after a player scores.
Player seats are kept through brief disconnects during an active match, and presence refreshes immediately when a player returns to the tab or network.
Guests can leave a stage without teacher permission; a guest may delete a stage only when they are its sole player.

## Firebase setup

This folder is connected to project `alphabet-rush-868a5`. Enable Anonymous and Email/Password sign-in, create a Firestore database, and configure a teacher account. Set that account's UID in `firebase-config.js` and replace `SET_TEACHER_AUTH_UID` in `firestore.rules` with the same UID. Then deploy with:

```powershell
firebase.cmd deploy --only hosting,firestore:rules
```

Do not put the teacher password in this folder. Only the teacher UID belongs in the client config and rules. Firestore rules enforce host-only controls, active expiring guest links, and the two-player stage limit.
