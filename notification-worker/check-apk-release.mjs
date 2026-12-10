import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";

const PROJECT_ID = "palapa-toserba";
const MANIFEST_URL = "https://palapa-toserba.web.app/updates/latest.json";
const ALLOWED_APK_PREFIX =
  "https://github.com/firnandabagus01-hub/AsetTrack-Android-Release/releases/download/";

function loadServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) {
    throw new Error("GitHub Actions Secret FIREBASE_SERVICE_ACCOUNT belum dibuat.");
  }
  const account = JSON.parse(raw);
  if (account.project_id !== PROJECT_ID) {
    throw new Error(`Service account harus milik project ${PROJECT_ID}, bukan ${account.project_id || "tanpa project_id"}.`);
  }
  return account;
}

const app = initializeApp({
  credential: cert(loadServiceAccount()),
  projectId: PROJECT_ID
});
const db = getFirestore(app);
const messaging = getMessaging(app);

async function main() {
  const response = await fetch(MANIFEST_URL, {
    cache: "no-store",
    headers: { "Cache-Control": "no-cache" }
  });
  if (!response.ok) throw new Error(`Manifest gagal dimuat: HTTP ${response.status}`);

  const release = await response.json();
  const versionCode = Number(release.versionCode);
  const versionName = String(release.versionName || "").trim();
  const apkUrl = String(release.apkUrl || "");
  const sha256 = String(release.sha256 || "").toUpperCase();
  const appId = String(release.appId || (apkUrl.includes("PALAPA_ASETTRACK_GROUP_") ? "group" : "production")).toLowerCase();

  if (!["group", "production"].includes(appId) ||
      !Number.isInteger(versionCode) || versionCode < 1 ||
      !versionName || !apkUrl.startsWith(ALLOWED_APK_PREFIX) ||
      !/^[A-F0-9]{64}$/.test(sha256)) {
    throw new Error("Manifest APK tidak valid atau identitas aplikasi tidak dikenal. Notifikasi dibatalkan.");
  }

  const packageName = appId === "group" ? "com.palapa.toserba.group" : "com.palapa.toserba";
  const stateRef = db.collection("system_state").doc(`apk_release_notifier_${appId}`);
  const notificationRef = db.collection("notifications").doc(`apk_update_${appId}_${versionCode}`);

  const decision = await db.runTransaction(async (tx) => {
    const stateSnap = await tx.get(stateRef);
    const notificationSnap = await tx.get(notificationRef);

    // Riwayat versi aplikasi dipisahkan. Group v1.3 adalah versionCode 4.
    // Untuk Production, versi aktif pertama menjadi baseline agar tidak mengirim notifikasi lama.
    const baselineCode = appId === "group" ? 4 : versionCode;
    const lastVersionCode = stateSnap.exists
      ? Number(stateSnap.data().lastVersionCode || 0)
      : baselineCode;

    if (versionCode > lastVersionCode) {
      if (!notificationSnap.exists && appId === "group") {
        tx.create(notificationRef, {
          type: "APK_UPDATE",
          appId,
          packageName,
          title: "Pembaruan AsetTrack tersedia",
          body: `Versi ${versionName} sudah tersedia. Silakan perbarui aplikasi.`,
          versionName,
          versionCode,
          apkUrl,
          sha256,
          branchCloudId: null,
          createdAt: FieldValue.serverTimestamp(),
          pushSent: false
        });
      }
      tx.set(stateRef, {
        appId,
        packageName,
        lastVersionCode: versionCode,
        lastVersionName: versionName,
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      return {
        sendPush: appId === "group" && !notificationSnap.exists,
        reason: appId !== "group"
          ? "production_push_suppressed_shared_topic"
          : notificationSnap.exists ? "notification_already_exists" : "new_release"
      };
    }

    if (!stateSnap.exists) {
      tx.set(stateRef, {
        appId,
        packageName,
        lastVersionCode: baselineCode,
        lastVersionName: versionName,
        initializedAt: FieldValue.serverTimestamp()
      });
    }

    if (appId === "group" && notificationSnap.exists && notificationSnap.data().pushSent !== true) {
      return { sendPush: true, reason: "retry_unsent_push" };
    }
    return { sendPush: false, reason: stateSnap.exists ? "no_new_release" : "baseline_initialized" };
  });

  console.log(`APK release check: app=${appId}, package=${packageName}, current=${versionCode} (${versionName}), result=${decision.reason}`);

  if (decision.sendPush) {
    await messaging.send({
      topic: "asettrack_updates",
      // Data-only + HIGH memastikan FirebaseMessagingService menangani pesan
      // dan membuat notifikasi dengan PendingIntent open_update_dialog.
      android: { priority: "HIGH" },
      data: {
        type: "APK_UPDATE",
        appId,
        packageName,
        title: "Pembaruan AsetTrack tersedia",
        body: `Versi ${versionName} sudah tersedia. Silakan perbarui aplikasi.`,
        open_update_dialog: "true",
        versionName,
        versionCode: String(versionCode),
        apkUrl,
        sha256
      }
    });
    await notificationRef.update({
      pushSent: true,
      pushSentAt: FieldValue.serverTimestamp()
    });
    console.log(`FCM topic asettrack_updates sent for ${appId} v${versionName}.`);
  }


  // Activity notifications are sent immediately by the Cloudflare Admin Worker
  // at POST /notifications/publish. This scheduled job is intentionally limited
  // to APK release checks; it must not poll or send activity notifications.
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
