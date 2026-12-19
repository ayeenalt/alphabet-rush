# Alphabet Hunt

Alphabet Hunt has 35 stages, with one student per stage. The teacher signs in to manage the class, lock or clear a selected stage, end class, and create one guest link/QR for the whole stage lobby. Guest links expire after one hour. Guests open the shared link and choose an open stage.

Students search their own stage's board for the lowercase letter shown in the popup and circle it. Each stage progresses independently through three levels: 4 letters, 8 letters, then 12 letters. Finding a letter automatically advances that stage. After all 24 letters, the student sees a celebration and can play again without teacher approval, until the teacher ends the class. There are no opponents, races, or scores. Going back to the stage list keeps a student's seat reserved; choosing Leave stage releases it for another student.
Player seats are kept through brief disconnects during an active match, and presence refreshes immediately when a player returns to the tab or network.
Guests can leave a stage without teacher permission; a guest may delete a stage only when they are its sole player.

## Firebase setup

This folder is connected to project `alphabet-rush-868a5`. Enable Anonymous and Email/Password sign-in, create a Firestore database, and configure a teacher account. Set that account's UID in `firebase-config.js` and replace `SET_TEACHER_AUTH_UID` in `firestore.rules` with the same UID. Then deploy with:

```powershell
firebase.cmd deploy --only hosting,firestore:rules
```

Do not put the teacher password in this folder. Only the teacher UID belongs in the client config and rules. Firestore rules enforce host-only controls, active expiring guest links, and the one-student-per-stage limit.
