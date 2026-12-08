// Firebase (free Spark plan): Firestore is the site's primary database and
// Firebase Auth signs the admin in. These web keys are public by design;
// access is enforced by firestore.rules.
import { initializeApp, getApps } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { getAuth } from "firebase/auth";

export const firebaseConfig = {
  apiKey: "AIzaSyAOGwLyUBoCr0nuZu3_dzCSoWJPltBKQhk",
  authDomain: "iram24.firebaseapp.com",
  projectId: "iram24",
  storageBucket: "iram24.firebasestorage.app",
  messagingSenderId: "1068252011366",
  appId: "1:1068252011366:web:f259cbe0d24d374ac5c6a7",
};

export const firebaseApp = getApps()[0] || initializeApp(firebaseConfig);
export const firestore = getFirestore(firebaseApp);
export const firebaseAuth = getAuth(firebaseApp);
