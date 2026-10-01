import { initializeApp } from "firebase/app";
import {
    initializeFirestore,
    memoryLocalCache,
    persistentLocalCache,
    persistentMultipleTabManager,
} from "firebase/firestore";
import { getAuth } from "firebase/auth";           // ສຳລັບລະບົບ Login ພະນັກງານ
import { getStorage } from "firebase/storage";
import { getFunctions } from "firebase/functions";

// ⚠️ ເອົາໂຄ້ດ firebaseConfig ທີ່ເຈົ້າກັອບປີ້ມາຈາກເວັບ Firebase ມາວາງປ່ຽນແທນກ້ອນນີ້ທັງໝົດເລີຍເດີ້
const firebaseConfig = {
    apiKey: "AIzaSyB8JI0cDIYI1UG1YvNe8EqtzT-uR7vwcSA",
    authDomain: "crm.keotasystem.com",
    projectId: "crm-web-app-97b91",
    storageBucket: "crm-web-app-97b91.firebasestorage.app",
    messagingSenderId: "601560289578",
    appId: "1:601560289578:web:bdfc32d0c59cc9b3300e53"
};


// ເປີດໃຊ້ງານ Firebase
const app = initializeApp(firebaseConfig);

export function initializeCrmFirestore(appInstance, sdk = {
    initializeFirestore,
    memoryLocalCache,
    persistentLocalCache,
    persistentMultipleTabManager,
}) {
    try {
        return sdk.initializeFirestore(appInstance, {
            localCache: sdk.persistentLocalCache({
                tabManager: sdk.persistentMultipleTabManager(),
            }),
        });
    } catch (error) {
        const code = typeof error?.code === 'string'
            ? error.code.replace(/^firestore\//u, '')
            : '';
        if (!['failed-precondition', 'unimplemented'].includes(code)) throw error;
        return sdk.initializeFirestore(appInstance, {
            localCache: sdk.memoryLocalCache(),
        });
    }
}

export const db = initializeCrmFirestore(app);
export const auth = getAuth(app);
export const storage = getStorage(app);
export const functions = getFunctions(app, 'asia-southeast1');
