// Firebase Web SDK Integration for MyMonitorXX
// Using modular CDN scripts compatible with pure static browser and PWA
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { 
  getAuth, 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signOut, 
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  onSnapshot,
  arrayUnion,
  arrayRemove
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

// User's Firebase web app configuration
const firebaseConfig = {
  apiKey: "AIzaSyAbbNzhS4bTNf8QvfjtjOfCO5q2jdvhYbM",
  authDomain: "moniterxx.firebaseapp.com",
  projectId: "moniterxx",
  storageBucket: "moniterxx.firebasestorage.app",
  messagingSenderId: "439926466954",
  appId: "1:439926466954:web:3ae1e67b38d929b8abc073",
  measurementId: "G-7G26TRLH5X"
};

// Initialize Firebase App, Auth & Firestore
const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);
const googleProvider = new GoogleAuthProvider();

// Expose Firebase Authentication Helper on window
window.FirebaseAuth = {
  auth,
  
  // Sign in with Email and Password
  async loginWithEmail(email, password) {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const token = await cred.user.getIdToken();
    return { user: cred.user, token };
  },

  // Register user in Firebase Auth via a secondary app so current Admin/HOD stays signed in
  async registerWithEmail(email, password) {
    const provisionerApp = getApps().find(a => a.name === "Provisioner") || initializeApp(firebaseConfig, "Provisioner");
    const provisionerAuth = getAuth(provisionerApp);
    const cred = await createUserWithEmailAndPassword(provisionerAuth, email, password);
    const uid = cred.user.uid;
    const userEmail = cred.user.email;
    const token = await cred.user.getIdToken();
    await signOut(provisionerAuth);
    return { user: { uid, email: userEmail }, uid, token };
  },

  // Sign in with Google Popup
  async loginWithGoogle() {
    const result = await signInWithPopup(auth, googleProvider);
    const token = await result.user.getIdToken();
    return { user: result.user, token };
  },

  // Sign out
  async logout() {
    await signOut(auth);
  },

  // Get current user ID token
  async getIdToken() {
    if (auth.currentUser) {
      return await auth.currentUser.getIdToken(true);
    }
    return null;
  },

  // Listen to auth state
  onAuthStateChanged(callback) {
    return onAuthStateChanged(auth, callback);
  }
};

// Expose Cloud Firestore Database Helper on window for Real-time Cloud Sync across all devices
window.FirebaseDb = {
  db,

  // Save complete state to Firebase Firestore Cloud
  async saveAppState(state) {
    try {
      if (!db) return false;
      // Deep clone to clean any prototype / non-JSON items
      const cleanState = JSON.parse(JSON.stringify(state));
      // Never store local UI activeTab or activeRole in global cloud state
      delete cleanState.currentUser;
      delete cleanState.currentRole;
      delete cleanState.activeRole;
      delete cleanState.activeTab;

      // CRITICAL SECURITY HARDENING: Strip plaintext passwords before sending to Firestore
      if (Array.isArray(cleanState.users)) {
        cleanState.users = cleanState.users.map(u => {
          const sanitized = { ...u };
          delete sanitized.password;
          return sanitized;
        });
      }
      if (Array.isArray(cleanState.hodsList)) {
        cleanState.hodsList = cleanState.hodsList.map(h => {
          const sanitized = { ...h };
          delete sanitized.password;
          return sanitized;
        });
      }
      if (Array.isArray(cleanState.teachersList)) {
        cleanState.teachersList = cleanState.teachersList.map(t => {
          const sanitized = { ...t };
          delete sanitized.password;
          return sanitized;
        });
      }

      // If user is logged in, ensure token is active for Firestore write
      if (auth.currentUser && typeof auth.currentUser.getIdToken === 'function') {
        try {
          await auth.currentUser.getIdToken(false);
        } catch (tokErr) {
          console.warn("Firebase token check notice:", tokErr.message);
        }
      }

      await setDoc(doc(db, "campus_system", "state"), cleanState);
      console.log("☁️ State synced to Firebase Cloud Firestore securely (all passwords stripped)!");
      return true;
    } catch (err) {
      console.warn("⚠️ Firestore cloud sync notice:", err.message);
      return false;
    }
  },

  // Load state from Firestore Cloud (with inbound password purge)
  async loadAppState() {
    try {
      if (!db) return null;
      const snap = await getDoc(doc(db, "campus_system", "state"));
      if (snap.exists()) {
        const data = snap.data();
        ['users', 'hodsList', 'teachersList'].forEach(coll => {
          if (Array.isArray(data[coll])) {
            data[coll].forEach(item => {
              if (item && item.password) delete item.password;
            });
          }
        });
        console.log("☁️ Loaded latest state from Firebase Cloud Firestore (passwords purged)!");
        return data;
      }
      return null;
    } catch (err) {
      console.warn("⚠️ Firestore cloud load notice:", err.message);
      return null;
    }
  },

  // One-time Cloud Database Purge: Cleanses any legacy plaintext passwords stored in Firestore document
  async scrubCloudPasswords() {
    try {
      if (!db) return false;
      const snap = await getDoc(doc(db, "campus_system", "state"));
      if (!snap.exists()) return false;
      const data = snap.data();
      let hasLeakedPasswords = false;

      ['users', 'hodsList', 'teachersList'].forEach(coll => {
        if (Array.isArray(data[coll])) {
          data[coll].forEach(item => {
            if (item && item.password) {
              delete item.password;
              hasLeakedPasswords = true;
            }
          });
        }
      });

      if (hasLeakedPasswords) {
        await setDoc(doc(db, "campus_system", "state"), data, { merge: true });
        console.log("🛡️ Cloud Security Migration: Legacy plaintext passwords permanently purged from Firebase Firestore!");
      }
      return true;
    } catch (err) {
      console.warn("Firestore password scrub notice:", err.message);
      return false;
    }
  },

  // Subscribe to real-time updates from Firebase Cloud Firestore
  subscribeToAppState(callback) {
    try {
      if (!db) return () => {};
      return onSnapshot(doc(db, "campus_system", "state"), (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          ['users', 'hodsList', 'teachersList'].forEach(coll => {
            if (Array.isArray(data[coll])) {
              data[coll].forEach(item => {
                if (item && item.password) delete item.password;
              });
            }
          });
          console.log("⚡ Real-time cloud update received from Firebase!");
          callback(data);
        }
      }, (err) => {
        console.warn("⚠️ Firestore listener notice:", err.message);
      });
    } catch (err) {
      console.warn("⚠️ Firestore subscription notice:", err.message);
      return () => {};
    }
  },

  // Create/update /users/{uid} document in Firestore for role-based security rules
  async saveUserDoc(uid, userData) {
    try {
      if (!db || !uid) return false;
      await setDoc(doc(db, "users", String(uid)), userData, { merge: true });
      return true;
    } catch (err) {
      console.warn("⚠️ Firestore /users write notice:", err.message);
      return false;
    }
  },

  // ── Admin Registry ──────────────────────────────────────────────────────────
  // Maintains campus_system/admins document: { emails: ["admin@college.edu", ...] }
  // The Firestore security rule reads this document to decide who can write tombstones.

  // Call when a new admin account is created
  async registerAdminEmail(email) {
    try {
      if (!db || !email) return false;
      const clean = email.toLowerCase().trim();
      await setDoc(doc(db, "campus_system", "admins"), { emails: arrayUnion(clean) }, { merge: true });
      console.log("🛡️ Admin email registered in Firestore admin registry:", clean);
      return true;
    } catch (err) {
      console.warn("⚠️ Admin registry register notice:", err.message);
      return false;
    }
  },

  // Call when an admin account is deleted / revoked
  async revokeAdminEmail(email) {
    try {
      if (!db || !email) return false;
      const clean = email.toLowerCase().trim();
      await setDoc(doc(db, "campus_system", "admins"), { emails: arrayRemove(clean) }, { merge: true });
      console.log("🛡️ Admin email removed from Firestore admin registry:", clean);
      return true;
    } catch (err) {
      console.warn("⚠️ Admin registry revoke notice:", err.message);
      return false;
    }
  }
};

// Automatically run cloud database sanitization on app startup
if (window.FirebaseDb && typeof window.FirebaseDb.scrubCloudPasswords === "function") {
  window.FirebaseDb.scrubCloudPasswords();
}

console.log("🔥 Firebase Auth & Firestore initialized successfully for project: moniterxx");

