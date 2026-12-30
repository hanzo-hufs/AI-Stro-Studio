import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packages = { mobile: 'studio.aistro.mobile', tablet: 'com.aistro.tablet' };
const defaultAppRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseSemVer(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version ?? ''));
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function patchBuildGradle(source, { versionCode, versionName }) {
  source = source.replace(/\bversionCode\s+\d+\b/, `versionCode ${versionCode}`);
  source = source.replace(/\bversionName\s+"[^"]*"/, `versionName "${versionName}"`);
  return source;
}

function vaultSource(packageName) {
  return `package ${packageName};

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "SecureVault")
public class SecureVaultPlugin extends Plugin {
    private static final String STORE = "AndroidKeyStore";
    private static final String ALIAS = "aistro_remote_vault_v1";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    // DEC-610(Q-403): aistro://pair 딥링크 1회성 보관. 메모리에만 두고 JS가 읽는 즉시 지운다(디스크·로그 저장 금지).
    private static final int MAX_PAIR_URL_CHARS = 4096;
    private static String pendingPairUrl = null;

    public static synchronized void capturePairIntent(android.content.Intent intent) {
        if (intent == null || !android.content.Intent.ACTION_VIEW.equals(intent.getAction())) return;
        android.net.Uri data = intent.getData();
        if (data == null || !"aistro".equals(data.getScheme()) || !"pair".equals(data.getHost())) return;
        String url = data.toString();
        if (url.length() > MAX_PAIR_URL_CHARS) return;
        pendingPairUrl = url;
        intent.setData(null);
    }

    private static synchronized String takePendingPairUrl() {
        String url = pendingPairUrl;
        pendingPairUrl = null;
        return url;
    }

    @PluginMethod
    public void consumePendingPairUrl(PluginCall call) {
        String url = takePendingPairUrl();
        JSObject result = new JSObject();
        result.put("url", url == null ? JSONObject.NULL : url);
        call.resolve(result);
    }

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("aistro_secure_vault", Context.MODE_PRIVATE);
    }

    private static synchronized SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(ALIAS, null);
        if (existing != null || !create) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build());
        return generator.generateKey();
    }

    private String entry(PluginCall call) {
        String name = call.getString("key");
        if (name == null || !name.matches("^[A-Za-z0-9_-]{1,64}$")) {
            call.reject("Invalid vault key");
            return null;
        }
        return name;
    }

    @PluginMethod
    public void save(PluginCall call) {
        String name = entry(call);
        if (name == null) return;
        String value = call.getString("value");
        if (value == null) {
            call.reject("Missing vault value");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            byte[] iv = cipher.getIV();
            if (iv.length != IV_BYTES) throw new GeneralSecurityException();
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] packed = ByteBuffer.allocate(iv.length + encrypted.length).put(iv).put(encrypted).array();
            if (!preferences().edit().putString(name, Base64.encodeToString(packed, Base64.NO_WRAP)).commit()) {
                call.reject("Vault write failed");
                return;
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Vault write failed");
        }
    }

    @PluginMethod
    public void load(PluginCall call) {
        String name = entry(call);
        if (name == null) return;
        String value = null;
        try {
            String stored = preferences().getString(name, null);
            SecretKey secret = stored == null ? null : key(false);
            if (secret != null) {
                byte[] packed = Base64.decode(stored, Base64.NO_WRAP);
                if (packed.length >= IV_BYTES + TAG_BITS / 8) {
                    Cipher cipher = Cipher.getInstance(CIPHER);
                    cipher.init(Cipher.DECRYPT_MODE, secret,
                            new GCMParameterSpec(TAG_BITS, Arrays.copyOf(packed, IV_BYTES)));
                    cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
                    value = new String(cipher.doFinal(packed, IV_BYTES, packed.length - IV_BYTES),
                            StandardCharsets.UTF_8);
                }
            }
        } catch (Exception error) {
            value = null;
        }
        JSObject result = new JSObject();
        result.put("value", value == null ? JSONObject.NULL : value);
        call.resolve(result);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        String name = entry(call);
        if (name == null) return;
        if (preferences().edit().remove(name).commit()) {
            call.resolve();
        } else {
            call.reject("Vault clear failed");
        }
    }
}
`;
}

function apkUpdaterSource(packageName) {
  return `package ${packageName};

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 30000;
    private static final int INSTALL_RESULT_TIMEOUT_MS = 15000;
    private static final int USER_CONFIRM_TIMEOUT_MS = 120000;
    private static final int BUFFER_BYTES = 16384;
    private static final long MAX_APK_BYTES = 256L * 1024L * 1024L;
    private static final String SHA256_REGEX = "^[0-9a-fA-F]{64}$";
    private static final String FILENAME_REGEX = "^[A-Za-z0-9._-]{1,120}\\\\.apk$";
    private final AtomicBoolean updateInProgress = new AtomicBoolean();

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String urlString = call.getString("url");
        String expectedSha256 = call.getString("sha256");
        String filename = call.getString("filename");

        if (urlString == null || !(urlString.startsWith("http://") || urlString.startsWith("https://"))) {
            call.reject("유효하지 않은 다운로드 URL입니다.");
            return;
        }
        if (expectedSha256 == null || !expectedSha256.matches(SHA256_REGEX)) {
            call.reject("유효하지 않은 SHA-256 해시입니다.");
            return;
        }
        if (filename == null || !filename.matches(FILENAME_REGEX) || filename.contains("..")) {
            call.reject("유효하지 않은 APK 파일명입니다.");
            return;
        }

        final Context context = getContext();
        if (context == null) {
            call.reject("Android 컨텍스트를 사용할 수 없습니다.");
            return;
        }

        if (!updateInProgress.compareAndSet(false, true)) {
            call.reject("APK 업데이트를 이미 처리하고 있습니다.");
            return;
        }
        new Thread(() -> runDownloadAndInstall(context.getApplicationContext(), call, urlString, expectedSha256, filename),
                "aistro-apk-updater").start();
    }

    private void runDownloadAndInstall(
            Context context,
            PluginCall call,
            String urlString,
            String expectedSha256,
            String filename
    ) {
        HttpURLConnection connection = null;
        File outFile = null;
        boolean handedOff = false;
        try {
            File updatesDir = new File(context.getCacheDir(), "updates");
            if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                call.reject("업데이트 임시 폴더를 생성하지 못했습니다.");
                return;
            }
            File[] oldApks = updatesDir.listFiles(file -> file.isFile()
                    && file.getName().toLowerCase(Locale.ROOT).endsWith(".apk"));
            if (oldApks != null) {
                for (File oldApk : oldApks) {
                    deleteQuietly(oldApk);
                }
            }
            outFile = new File(updatesDir, filename);

            URL url = new URL(urlString);
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);

            int statusCode = connection.getResponseCode();
            if (statusCode != HttpURLConnection.HTTP_OK) {
                call.reject("APK 다운로드에 실패했습니다. (HTTP " + statusCode + ")");
                return;
            }

            long total = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                    ? connection.getContentLengthLong()
                    : connection.getContentLength();
            if (total > MAX_APK_BYTES) {
                call.reject("APK 크기가 256MiB 상한을 초과했습니다.");
                return;
            }

            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long loaded = 0L;
            int lastPercent = 0;
            emitProgress(0, Math.max(0L, total), 0);

            try (InputStream in = new BufferedInputStream(connection.getInputStream());
                 FileOutputStream out = new FileOutputStream(outFile)) {
                byte[] buffer = new byte[BUFFER_BYTES];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    if (loaded + read > MAX_APK_BYTES) {
                        call.reject("APK 크기가 256MiB 상한을 초과했습니다.");
                        return;
                    }
                    out.write(buffer, 0, read);
                    digest.update(buffer, 0, read);
                    loaded += read;
                    if (total > 0) {
                        int percent = (int) Math.min(99L, (loaded * 100L) / total);
                        if (percent - lastPercent >= 5) {
                            lastPercent = percent;
                            emitProgress(loaded, total, percent);
                        }
                    }
                }
                out.flush();
            }

            String actualSha256 = toHex(digest.digest());
            if (!actualSha256.equalsIgnoreCase(expectedSha256)) {
                call.reject("APK 무결성(SHA-256) 검증에 실패했습니다.");
                return;
            }
            emitProgress(loaded, loaded, 100);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    && !context.getPackageManager().canRequestPackageInstalls()) {
                Intent settingsIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + context.getPackageName())
                );
                deleteQuietly(outFile);
                handedOff = true;
                openFromActivity(settingsIntent, "설치 권한 설정 화면", error -> {
                    updateInProgress.set(false);
                    if (error != null) {
                        call.reject(error);
                        return;
                    }
                    JSObject result = new JSObject();
                    result.put("status", "permission-required");
                    result.put("message", "알 수 없는 앱 설치 권한을 허용한 뒤 다시 눌러주세요.");
                    call.resolve(result);
                });
                return;
            }

            prepareInstallSession(context, call, outFile);
            handedOff = true;
        } catch (Exception error) {
            call.reject("APK 다운로드에 실패했습니다.");
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
            if (!handedOff) {
                deleteQuietly(outFile);
                updateInProgress.set(false);
            }
        }
    }

    private interface LaunchResult {
        void complete(String error);
    }

    private void openFromActivity(Intent intent, String destination, LaunchResult result) {
        Activity activity = getActivity();
        if (activity == null) {
            result.complete(destination + "을 열려면 앱을 화면에 띄운 뒤 다시 눌러주세요.");
            return;
        }
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed() || !activity.hasWindowFocus()) {
                result.complete(destination + "을 열려면 앱을 화면에 띄운 뒤 다시 눌러주세요.");
                return;
            }
            try {
                activity.startActivity(intent);
            } catch (RuntimeException error) {
                result.complete(destination + "을 열지 못했습니다: " + error.getLocalizedMessage());
                return;
            }
            result.complete(null);
        });
    }

    private void prepareInstallSession(Context context, PluginCall call, File outFile) {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(context.getPackageName());
        params.setSize(outFile.length());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
        }

        int sessionId = -1;
        try {
            sessionId = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(sessionId);
                 InputStream in = new FileInputStream(outFile);
                 OutputStream out = session.openWrite("base.apk", 0, outFile.length())) {
                byte[] buffer = new byte[BUFFER_BYTES];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                }
                session.fsync(out);
            }
        } catch (Exception error) {
            if (sessionId != -1) {
                abandonSession(installer, sessionId);
            }
            deleteQuietly(outFile);
            updateInProgress.set(false);
            call.reject("APK 설치 준비에 실패했습니다: " + error.getLocalizedMessage());
            return;
        }

        deleteQuietly(outFile);
        int stagedSessionId = sessionId;
        Handler handler = new Handler(Looper.getMainLooper());
        handler.post(() -> commitInstallSession(context, call, installer, stagedSessionId, handler));
    }

    private void commitInstallSession(Context context, PluginCall call, PackageInstaller installer,
            int sessionId, Handler handler) {
        String action = context.getPackageName() + ".ACTION_APK_INSTALL_RESULT." + sessionId;
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags |= PendingIntent.FLAG_MUTABLE;
        }

        // Registration, callback and timeout all run on the main thread.
        class InstallResultReceiver extends BroadcastReceiver {
            private final AtomicBoolean finished = new AtomicBoolean();
            private final Runnable timeout = () -> finish(
                    "설치 확인 응답 시간이 초과되었습니다. 설치가 진행되지 않았다면 다시 시도해 주세요.");
            private PendingIntent sender;
            private boolean registered;
            private boolean confirming;

            @Override
            public void onReceive(Context receiverContext, Intent intent) {
                if (finished.get()) return;
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    if (confirming) return;
                    Intent confirmIntent = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                            ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                            : intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirmIntent == null) {
                        finish("Android 설치 확인 화면 정보를 받지 못했습니다.");
                        return;
                    }
                    openFromActivity(confirmIntent, "Android 설치 확인 창", error -> {
                        if (error != null) {
                            finish(error);
                            return;
                        }
                        confirming = true;
                        handler.removeCallbacks(timeout);
                        handler.postDelayed(timeout, USER_CONFIRM_TIMEOUT_MS);
                        JSObject event = new JSObject();
                        event.put("stage", "confirming");
                        notifyListeners("installStatus", event);
                    });
                    return;
                }
                if (status == PackageInstaller.STATUS_SUCCESS) {
                    finishSuccess("installed", "설치가 완료되었습니다.");
                } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
                    String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                    String details = message == null ? "" : message.toUpperCase(Locale.ROOT);
                    String summary = message == null ? "" : message.trim();
                    if (details.contains("UPDATE_INCOMPATIBLE") || details.contains("SIGNATURE")) {
                        finish("앱 서명이 기존 설치본과 달라 덮어쓸 수 없습니다. " + summary);
                    } else if (details.contains("PERMISSION") || details.contains("USER_RESTRICTED")) {
                        finish("알 수 없는 앱 설치 권한이 거부되었습니다. " + summary);
                    } else if (summary.isEmpty()
                            || details.contains("CANCEL")
                            || details.contains("USER_CANCELED")
                            || details.contains("ABORTED")) {
                        finishSuccess("cancelled", summary.isEmpty()
                                ? "업데이트 설치가 취소되었습니다."
                                : "업데이트 설치가 취소되었습니다. " + summary);
                    } else {
                        finish("설치가 시스템에서 거절되었습니다: " + summary);
                    }
                } else {
                    String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                    String details = message == null ? "" : message.toUpperCase(Locale.ROOT);
                    // UPDATE_INCOMPATIBLE also matches INSTALL_FAILED_UPDATE_INCOMPATIBLE.
                    if (status == PackageInstaller.STATUS_FAILURE_CONFLICT
                            || status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE
                            || details.contains("UPDATE_INCOMPATIBLE")
                            || details.contains("SIGNATURES")) {
                        finish("앱 서명이 기존 설치본과 달라 덮어쓸 수 없습니다(빌드 PC 변경 등). 기존 AI-Stro 앱을 삭제한 뒤 새 버전을 설치해 주세요.");
                    } else if (status == PackageInstaller.STATUS_FAILURE_STORAGE) {
                        finish("기기 저장 공간이 부족해 설치할 수 없습니다. 공간을 확보한 뒤 다시 시도해 주세요.");
                    } else {
                        finish("APK 설치에 실패했습니다: "
                                + (message == null || message.trim().isEmpty() ? "상태 " + status : message));
                    }
                }
            }

            private void finish(String error) {
                if (cleanup(true)) call.reject(error);
            }

            private void finishSuccess(String status, String message) {
                if (!cleanup(false)) return;
                JSObject result = new JSObject();
                result.put("status", status);
                result.put("message", message);
                call.resolve(result);
            }

            private boolean cleanup(boolean abandon) {
                if (!finished.compareAndSet(false, true)) return false;
                handler.removeCallbacks(timeout);
                if (registered) context.unregisterReceiver(this);
                if (sender != null) sender.cancel();
                if (abandon) abandonSession(installer, sessionId);
                updateInProgress.set(false);
                return true;
            }
        }

        InstallResultReceiver receiver = new InstallResultReceiver();
        try (PackageInstaller.Session session = installer.openSession(sessionId)) {
            IntentFilter filter = new IntentFilter(action);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
            }
            receiver.registered = true;
            receiver.sender = PendingIntent.getBroadcast(context, sessionId,
                    new Intent(action).setPackage(context.getPackageName()), flags);
            session.commit(receiver.sender.getIntentSender());
            handler.postDelayed(receiver.timeout, INSTALL_RESULT_TIMEOUT_MS);
        } catch (Exception error) {
            receiver.finish("APK 설치 준비에 실패했습니다: " + error.getLocalizedMessage());
        }
    }

    private static void abandonSession(PackageInstaller installer, int sessionId) {
        try (PackageInstaller.Session session = installer.openSession(sessionId)) {
            session.abandon();
        } catch (Exception ignored) {
            // Android may already have removed the failed or completed session.
        }
    }

    private void emitProgress(long loaded, long total, int percent) {
        JSObject progress = new JSObject();
        progress.put("loaded", loaded);
        progress.put("total", total);
        progress.put("percent", percent);
        notifyListeners("downloadProgress", progress);
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.exists()) {
            file.delete();
        }
    }
}
`;
}

function voiceBrainstormSource(packageName) {
  return `package ${packageName};

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Locale;
import org.json.JSONArray;

@CapacitorPlugin(name = "VoiceBrainstorm", permissions = {
    @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
})
public class VoiceBrainstormPlugin extends Plugin {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private Intent recognitionIntent;
    private boolean continuous;
    private boolean onDevice;
    private boolean destroyed;
    private final Runnable restart = () -> beginRecognition(false);
    private TextToSpeech tts;
    private boolean ttsReady;
    private PluginCall pendingSpeech;
    private String utteranceId;
    private long utteranceSequence;

    @PluginMethod
    public void checkAudioPermission(PluginCall call) {
        PermissionState state = getPermissionState("microphone");
        call.resolve(new JSObject().put("granted", state == PermissionState.GRANTED)
            .put("state", state.toString()));
    }

    @PluginMethod
    public void requestAudioPermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            checkAudioPermission(call);
        } else {
            requestPermissionForAlias("microphone", call, "microphonePermissionResult");
        }
    }

    @PermissionCallback
    private void microphonePermissionResult(PluginCall call) {
        checkAudioPermission(call);
    }

    @PluginMethod
    public void startListening(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (destroyed || getPermissionState("microphone") != PermissionState.GRANTED) {
                call.reject("마이크 권한을 확인해 주세요.");
                return;
            }
            endRecognition();
            continuous = call.getBoolean("continuous", true);
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            String primary = call.getString("primaryLang", "ko-KR");
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, primary);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, "quality");
                if (continuous) {
                    String silence = RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS;
                    intent.putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, silence);
                    intent.putExtra(silence, 1500);
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ArrayList<String> languages = new ArrayList<>();
                languages.add(primary);
                JSONArray secondary = call.getArray("secondaryLangs");
                if (secondary == null) {
                    languages.add("en-US");
                } else {
                    for (int i = 0; i < secondary.length(); i++) {
                        String lang = secondary.optString(i, "");
                        if (!lang.isEmpty() && !languages.contains(lang)) languages.add(lang);
                    }
                }
                intent.putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, "balanced");
                intent.putStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES, languages);
            }
            recognitionIntent = intent;
            onDevice = call.getBoolean("preferOnDevice", true)
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S;
            beginRecognition(true);
            call.resolve();
        });
    }

    private void beginRecognition(boolean announce) {
        if (recognitionIntent == null) return;
        try {
            if (onDevice && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) {
                recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            } else {
                onDevice = false;
                if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
                    recognitionError(SpeechRecognizer.ERROR_CLIENT, "음성 인식 서비스를 사용할 수 없습니다.");
                    return;
                }
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            }
            recognizer.setRecognitionListener(new VoiceListener(recognizer));
            recognizer.startListening(recognitionIntent);
            if (announce) notifyListeners("voiceState", new JSObject().put("state", "listening"));
        } catch (RuntimeException error) {
            if (onDevice) {
                onDevice = false;
                releaseRecognizer();
                beginRecognition(announce);
            } else {
                recognitionError(SpeechRecognizer.ERROR_CLIENT, "음성 인식을 시작할 수 없습니다.");
            }
        }
    }

    private void releaseRecognizer() {
        SpeechRecognizer current = recognizer;
        recognizer = null;
        if (current != null) current.destroy();
    }

    private void endRecognition() {
        recognitionIntent = null;
        ui.removeCallbacks(restart);
        releaseRecognizer();
    }

    private void recognitionError(int code, String message) {
        endRecognition();
        notifyListeners("voiceState", new JSObject().put("state", "error")
            .put("code", code).put("message", message));
    }

    private void finishRecognition() {
        releaseRecognizer();
        if (continuous) {
            ui.postDelayed(restart, 250);
        } else {
            endRecognition();
            notifyListeners("voiceState", new JSObject().put("state", "stopped"));
        }
    }

    private class VoiceListener implements RecognitionListener {
        private final SpeechRecognizer owner;

        VoiceListener(SpeechRecognizer owner) {
            this.owner = owner;
        }

        private void emitText(String event, Bundle results) {
            if (recognizer != owner || results == null) return;
            ArrayList<String> matches = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (matches != null && !matches.isEmpty() && matches.get(0) != null) {
                notifyListeners(event, new JSObject().put("text", matches.get(0)));
            }
        }

        @Override public void onPartialResults(Bundle results) { emitText("voicePartial", results); }
        @Override public void onSegmentResults(Bundle results) { emitText("voiceFinal", results); }
        @Override public void onEndOfSegmentedSession() {
            if (recognizer == owner) finishRecognition();
        }
        @Override public void onResults(Bundle results) {
            if (recognizer != owner) return;
            emitText("voiceFinal", results);
            finishRecognition();
        }
        @Override public void onRmsChanged(float rmsDb) {
            if (recognizer == owner) notifyListeners("voiceRms", new JSObject().put("rmsDb", rmsDb));
        }
        @Override public void onError(int code) {
            if (recognizer != owner) return;
            if (onDevice && (code == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                || code == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE)) {
                onDevice = false;
                releaseRecognizer();
                ui.postDelayed(restart, 250);
            } else if (code == SpeechRecognizer.ERROR_NO_MATCH || code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                finishRecognition();
            } else {
                recognitionError(code, "음성 인식 중 오류가 발생했습니다.");
            }
        }
        @Override public void onReadyForSpeech(Bundle params) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onEvent(int type, Bundle params) {}
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            endRecognition();
            notifyListeners("voiceState", new JSObject().put("state", "stopped"));
            call.resolve();
        });
    }

    @PluginMethod
    public void speak(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String text = call.getString("text", "");
            float rate = call.getFloat("rate", 1.0f);
            if (destroyed || text.trim().isEmpty() || !Float.isFinite(rate) || rate <= 0) {
                call.reject("낭독할 텍스트와 속도를 확인해 주세요.");
                return;
            }
            if (ttsReady) {
                speakNow(call);
                return;
            }
            if (pendingSpeech != null) pendingSpeech.reject("새 낭독 요청으로 취소되었습니다.");
            pendingSpeech = call;
            if (tts == null) {
                tts = new TextToSpeech(getContext(), status -> ui.post(() -> initSpeech(status)));
            }
        });
    }

    private void initSpeech(int status) {
        if (destroyed || tts == null) return;
        PluginCall call = pendingSpeech;
        pendingSpeech = null;
        if (status != TextToSpeech.SUCCESS) {
            tts.shutdown();
            tts = null;
            if (call != null) speechError(call, "음성 합성 서비스를 초기화할 수 없습니다.");
            return;
        }
        ttsReady = true;
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { speechState(id, "speaking"); }
            @Override public void onDone(String id) { speechState(id, "done"); }
            @Override public void onError(String id) { speechState(id, "error"); }
        });
        if (call != null) speakNow(call);
    }

    private void speakNow(PluginCall call) {
        utteranceId = null;
        tts.stop();
        if (tts.setLanguage(Locale.forLanguageTag(call.getString("lang", "ko-KR"))) < 0
            || tts.setSpeechRate(call.getFloat("rate", 1.0f)) != TextToSpeech.SUCCESS) {
            speechError(call, "요청한 언어 또는 낭독 속도를 사용할 수 없습니다.");
            return;
        }
        utteranceId = Long.toString(++utteranceSequence);
        if (tts.speak(call.getString("text"), TextToSpeech.QUEUE_FLUSH, null, utteranceId) == TextToSpeech.SUCCESS) {
            call.resolve();
        } else {
            utteranceId = null;
            speechError(call, "낭독을 시작할 수 없습니다.");
        }
    }

    private void speechError(PluginCall call, String message) {
        notifyListeners("voiceTtsState", new JSObject().put("state", "error"));
        call.reject(message);
    }

    private void speechState(String id, String state) {
        ui.post(() -> {
            if (!id.equals(utteranceId)) return;
            if (!"speaking".equals(state)) utteranceId = null;
            notifyListeners("voiceTtsState", new JSObject().put("state", state));
        });
    }

    private void cancelSpeech() {
        utteranceId = null;
        if (pendingSpeech != null) {
            pendingSpeech.reject("낭독이 취소되었습니다.");
            pendingSpeech = null;
        }
        if (ttsReady) tts.stop();
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            cancelSpeech();
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        getActivity().runOnUiThread(() -> {
            destroyed = true;
            endRecognition();
            cancelSpeech();
            if (tts != null) tts.shutdown();
            tts = null;
            ttsReady = false;
        });
        super.handleOnDestroy();
    }
}
`;
}

function keepAliveServiceSource(packageName) {
  return `package ${packageName};

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

public class BackgroundKeepAliveService extends Service {
    public static final String ACTION_START = "aistro.keepalive.START";
    public static final String ACTION_STOP = "aistro.keepalive.STOP";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_BODY = "body";
    static final String CHANNEL_ID = "aistro_keepalive";
    private static final int NOTIFICATION_ID = 716;
    private static final long WAKE_LOCK_TIMEOUT_MS = 10 * 60 * 1000L;
    private static volatile boolean running = false;
    private PowerManager.WakeLock wakeLock;
    private final Handler wakeHandler = new Handler(Looper.getMainLooper());
    private final Runnable wakeRenew = new Runnable() {
        @Override public void run() {
            if (!running) return;
            acquireWakeLock();
            wakeHandler.postDelayed(this, WAKE_LOCK_TIMEOUT_MS / 2);
        }
    };

    public static boolean isRunning() {
        return running;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            shutdown();
            return START_NOT_STICKY;
        }
        String title = textExtra(intent, EXTRA_TITLE, "AI-Stro 원격 연결 유지 중");
        String body = textExtra(intent, EXTRA_BODY, "화면이 꺼져도 연결을 유지합니다.");
        try {
            ensureChannel();
            Notification notification = buildNotification(title, body);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            startWakeRenewal();
            running = true;
            return START_STICKY;
        } catch (RuntimeException ignored) {
            running = false;
            releaseWakeLock();
            stopSelf();
            return START_NOT_STICKY;
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        releaseWakeLock();
        super.onDestroy();
    }

    private void shutdown() {
        running = false;
        releaseWakeLock();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (RuntimeException ignored) {
            // 포그라운드가 아니면 알림만 제거하고 종료한다.
        }
        stopSelf();
    }

    private static String textExtra(Intent intent, String key, String fallback) {
        if (intent == null) return fallback;
        String value = intent.getStringExtra(key);
        if (value == null || value.trim().isEmpty()) return fallback;
        return value;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "AI-Stro 원격 연결 유지 중", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("AI-Stro 원격 연결 유지 중");
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.createNotificationChannel(channel);
    }

    private Notification buildNotification(String title, String body) {
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return builder
                .setContentTitle(title)
                .setContentText(body)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .build();
    }

    private void startWakeRenewal() {
        acquireWakeLock();
        wakeHandler.removeCallbacks(wakeRenew);
        wakeHandler.postDelayed(wakeRenew, WAKE_LOCK_TIMEOUT_MS / 2);
    }

    private void acquireWakeLock() {
        PowerManager manager = (PowerManager) getSystemService(POWER_SERVICE);
        if (manager == null) return;
        if (wakeLock == null) {
            wakeLock = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aistro:keepalive");
            wakeLock.setReferenceCounted(false);
        }
        if (wakeLock.isHeld()) wakeLock.release();
        wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
    }

    private void releaseWakeLock() {
        wakeHandler.removeCallbacks(wakeRenew);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
    }
}
`;
}

function keepAlivePluginSource(packageName) {
  return `package ${packageName};

import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "BackgroundKeepAlive")
public class BackgroundKeepAlivePlugin extends Plugin {
    @PluginMethod
    public void start(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            call.reject("Background keep-alive is unavailable");
            return;
        }
        Intent intent = new Intent(context, BackgroundKeepAliveService.class);
        intent.setAction(BackgroundKeepAliveService.ACTION_START);
        String title = call.getString("title");
        String body = call.getString("body");
        if (title != null) intent.putExtra(BackgroundKeepAliveService.EXTRA_TITLE, title);
        if (body != null) intent.putExtra(BackgroundKeepAliveService.EXTRA_BODY, body);
        ContextCompat.startForegroundService(context, intent);
        JSObject result = new JSObject();
        result.put("supported", true);
        result.put("running", true);
        call.resolve(result);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context context = getContext();
        if (context != null && BackgroundKeepAliveService.isRunning()) {
            Intent intent = new Intent(context, BackgroundKeepAliveService.class);
            intent.setAction(BackgroundKeepAliveService.ACTION_STOP);
            context.startService(intent);
        }
        JSObject result = new JSObject();
        result.put("running", false);
        call.resolve(result);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject result = new JSObject();
        result.put("supported", true);
        result.put("running", BackgroundKeepAliveService.isRunning());
        call.resolve(result);
    }
}
`;
}

function filePathsSource() {
  return `<?xml version="1.0" encoding="utf-8"?>
<paths>
    <cache-path name="apk_updates" path="updates/" />
</paths>
`;
}

function capacitorFilePathsSource() {
  return `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-files-path name="app_images" path="Pictures" />
    <cache-path name="my_cache_images" path="images" />
</paths>
`;
}

function patchActivity(source, { fullscreen = false } = {}) {
  source = source.replace(/^\uFEFF/, '');
  if (!/^import android\.os\.Bundle;/m.test(source) && !/\bonCreate\s*\(\s*android\.os\.Bundle\b/.test(source)) {
    source = source.replace(/^(package [^;]+;)/m, '$1\n\nimport android.os.Bundle;');
  }
  const keepAliveRegistration = 'registerPlugin(BackgroundKeepAlivePlugin.class);';
  const apkUpdaterRegistration = 'registerPlugin(ApkUpdaterPlugin.class);';
  const voiceRegistration = 'registerPlugin(VoiceBrainstormPlugin.class);';
  const registration = 'registerPlugin(SecureVaultPlugin.class);';
  const capture = 'SecureVaultPlugin.capturePairIntent(getIntent());';
  const backCall = 'installAndroidBackHandler();';
  const fullscreenCall = 'applyImmersiveFullscreen();';
  source = source.replace(/^[ \t]*registerPlugin\(BackgroundKeepAlivePlugin\.class\);[ \t]*\r?\n/gm, '');
  source = source.replace(/^[ \t]*registerPlugin\(ApkUpdaterPlugin\.class\);[ \t]*\r?\n/gm, '');
  source = source.replace(/^[ \t]*registerPlugin\(VoiceBrainstormPlugin\.class\);[ \t]*\r?\n/gm, '');
  source = source.replace(/^[ \t]*registerPlugin\(SecureVaultPlugin\.class\);[ \t]*\r?\n/gm, '');
  source = source.replace(/^[ \t]*SecureVaultPlugin\.capturePairIntent\(getIntent\(\)\);[ \t]*\r?\n/gm, '');
  source = source.replace(/^[ \t]*installAndroidBackHandler\(\);[ \t]*\r?\n/gm, '');
  source = source.replace(/^[ \t]*applyImmersiveFullscreen\(\);[ \t]*\r?\n/gm, '');
  source = source.replace(/[ \t]*\/\/ AISTRO-PAIR-BEGIN[\s\S]*?\/\/ AISTRO-PAIR-END[ \t]*\r?\n?/g, '');
  source = source.replace(/[ \t]*\/\/ AISTRO-BACK-BEGIN[\s\S]*?\/\/ AISTRO-BACK-END[ \t]*\r?\n?/g, '');
  source = source.replace(/[ \t]*\/\/ AISTRO-FULLSCREEN-BEGIN[\s\S]*?\/\/ AISTRO-FULLSCREEN-END[ \t]*\r?\n?/g, '');
  const onCreateTail = (indent) =>
    fullscreen
      ? `${indent}${capture}\n${indent}${backCall}\n${indent}${fullscreenCall}`
      : `${indent}${capture}\n${indent}${backCall}`;
  const lifecycle = /(\bonCreate\s*\(\s*(?:android\.os\.)?Bundle\s+(\w+)\s*\)\s*\{[\s\S]*?)([ \t]*)(super\.onCreate\(\s*\2\s*\);)/;
  if (lifecycle.test(source)) {
    source = source.replace(lifecycle, (_, prefix, _arg, indent, superCall) =>
      `${prefix}${indent}${keepAliveRegistration}\n${indent}${apkUpdaterRegistration}\n${indent}${voiceRegistration}\n${indent}${registration}\n${indent}${superCall}\n${onCreateTail(indent)}`);
  } else {
    if (/\bonCreate\s*\(/.test(source)) throw new Error('Unsupported MainActivity.onCreate');
    const activity = /\bclass MainActivity extends BridgeActivity\s*\{[ \t]*/;
    if (!activity.test(source)) throw new Error('Unsupported MainActivity declaration');
    source = source.replace(activity, (declaration) => `${declaration.trimEnd()}
    @Override
    public void onCreate(Bundle savedInstanceState) {
        ${keepAliveRegistration}
        ${apkUpdaterRegistration}
        ${voiceRegistration}
        ${registration}
        super.onCreate(savedInstanceState);
        ${capture}
        ${backCall}${fullscreen ? `\n        ${fullscreenCall}` : ''}
    }
`);
  }
  // DEC-610: 앱이 이미 떠 있을 때(singleTask) 들어오는 aistro://pair 인텐트도 캡처한다.
  if (/\bonNewIntent\s*\(/.test(source)) throw new Error('Unsupported MainActivity.onNewIntent');
  if (!/\}\s*$/.test(source)) throw new Error('Unsupported MainActivity declaration');
  const fullscreenBlock = fullscreen ? `    // AISTRO-FULLSCREEN-BEGIN
    @Override
    public void onResume() {
        super.onResume();
        applyImmersiveFullscreen();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveFullscreen();
        }
    }

    private void applyImmersiveFullscreen() {
        androidx.core.view.WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
            android.view.WindowManager.LayoutParams params = getWindow().getAttributes();
            params.layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(params);
        }
        androidx.core.view.WindowInsetsControllerCompat controller =
            androidx.core.view.WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setSystemBarsBehavior(
                androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            );
            controller.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars());
        }
    }
    // AISTRO-FULLSCREEN-END

` : '';
  const backBlock = `    // AISTRO-BACK-BEGIN
    private void installAndroidBackHandler() {
        getOnBackPressedDispatcher().addCallback(this, new androidx.activity.OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                android.webkit.WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    finish();
                    return;
                }
                webView.evaluateJavascript(
                    "(function(){try{return window.__aistroHandleAndroidBack ? Boolean(window.__aistroHandleAndroidBack()) : false;}catch(e){return false;}})()",
                    value -> {
                        if (!"true".equals(value)) {
                            finish();
                        }
                    }
                );
            }
        });
    }
    // AISTRO-BACK-END

`;
  const onNewIntent = `    // AISTRO-PAIR-BEGIN
    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        SecureVaultPlugin.capturePairIntent(intent);
    }
    // AISTRO-PAIR-END
`;
  return source.replace(/\s*\}\s*$/, () => `\n\n${backBlock}${fullscreenBlock}${onNewIntent}}\n`);
}

function patchManifest(source) {
  const application = /<application\b[^>]*>/;
  if (!application.test(source) || !source.includes('</manifest>')) throw new Error('Unsupported AndroidManifest.xml');
  source = source.replace(application, (tag) => {
    for (const [name, value] of [['usesCleartextTraffic', 'true'], ['allowBackup', 'false']]) {
      const attr = new RegExp(`android:${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
      const setting = `android:${name}="${value}"`;
      tag = attr.test(tag) ? tag.replace(attr, setting) : tag.replace('<application', `<application ${setting}`);
    }
    return tag;
  });
  // DEC-610: `aistro://pair` 딥링크 intent-filter를 MainActivity에 멱등 추가한다.
  const mainActivity = /(<activity\b[^>]*\bandroid:name\s*=\s*["'](?:\.|[\w.]*\.)MainActivity["'][^>]*[^/]>)([\s\S]*?)(<\/activity>)/;
  if (!mainActivity.test(source)) throw new Error('Unsupported AndroidManifest.xml MainActivity');
  source = source.replace(mainActivity, (whole, open, body, close) => {
    if (/android:scheme\s*=\s*["']aistro["']/.test(body)) return whole;
    const filter = `        <intent-filter>
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.DEFAULT" />
            <category android:name="android.intent.category.BROWSABLE" />
            <data android:scheme="aistro" android:host="pair" />
        </intent-filter>
    `;
    return `${open}${body.replace(/[ \t]*$/, '')}${filter}${close}`;
  });
  let hasApkProvider = false;
  source = source.replace(/<provider\b[^>]*?(?:\/\s*>|>[\s\S]*?<\/provider>)/g, (provider) => {
    const openTag = provider.slice(0, provider.indexOf('>') + 1);
    const authority = /\bandroid:authorities\s*=\s*(["'])([^"']+)\1/.exec(openTag)?.[2];
    const name = /\bandroid:name\s*=\s*(["'])([^"']+)\1/;
    if (authority === '${applicationId}.aistro.fileprovider') {
      hasApkProvider = true;
      return openTag.replace(name, 'android:name=".AistroApkFileProvider"') + provider.slice(openTag.length);
    }
    if (authority === '${applicationId}.fileprovider' && name.exec(openTag)?.[2] === '.AistroApkFileProvider') {
      return openTag.replace(name, 'android:name="androidx.core.content.FileProvider"') + provider.slice(openTag.length);
    }
    return provider;
  });
  if (!hasApkProvider) {
    if (!source.includes('</application>')) throw new Error('Unsupported AndroidManifest.xml');
    const provider = `        <provider
            android:name=".AistroApkFileProvider"
            android:authorities="\${applicationId}.aistro.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/aistro_file_paths" />
        </provider>
    `;
    source = source.replace('</application>', `${provider}</application>`);
  }
  const camera = /<uses-permission\b[^>]*\bandroid:name\s*=\s*["']android\.permission\.CAMERA["'][^>]*\/\s*>/;
  if (!camera.test(source)) {
    source = source.replace('</manifest>',
      '    <uses-permission android:name="android.permission.CAMERA" />\n</manifest>');
  }
  const installPackages = /<uses-permission\b[^>]*\bandroid:name\s*=\s*["']android\.permission\.REQUEST_INSTALL_PACKAGES["'][^>]*\/\s*>/;
  if (!installPackages.test(source)) {
    source = source.replace('</manifest>',
      '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n</manifest>');
  }
  const microphone = /<uses-permission\b[^>]*\bandroid:name\s*=\s*["']android\.permission\.RECORD_AUDIO["']/;
  if (!microphone.test(source)) {
    source = source.replace('</manifest>',
      '    <uses-permission android:name="android.permission.RECORD_AUDIO" />\n</manifest>');
  }
  const queries = /<queries\s*>([\s\S]*?)<\/queries>/;
  const visibility = queries.exec(source)?.[1] ?? '';
  const serviceIntents = ['android.speech.RecognitionService', 'android.intent.action.TTS_SERVICE']
    .filter((action) => !visibility.includes(`"${action}"`) && !visibility.includes(`'${action}'`))
    .map((action) => `        <intent><action android:name="${action}" /></intent>\n`).join('');
  if (serviceIntents) {
    source = queries.test(source)
      ? source.replace(/[ \t]*<\/queries>/, `${serviceIntents}    </queries>`)
      : source.replace('</manifest>', `    <queries>\n${serviceIntents}    </queries>\n</manifest>`);
  }
  if (!source.includes('BackgroundKeepAliveService')) {
    const service = `        <service android:name=".BackgroundKeepAliveService" android:foregroundServiceType="dataSync" android:exported="false" />
    `;
    if (!source.includes('</application>')) throw new Error('Unsupported AndroidManifest.xml');
    source = source.replace('</application>', `${service}</application>`);
  }
  for (const permission of [
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.WAKE_LOCK',
  ]) {
    const present = new RegExp(`<uses-permission\\b[^>]*android:name\\s*=\\s*["']${permission.replaceAll('.', '\\.')}["']`);
    if (!present.test(source)) {
      source = source.replace('</manifest>', `    <uses-permission android:name="${permission}" />\n</manifest>`);
    }
  }
  return source;
}

function collectAndroidNativePatches(appRoot, target) {
  if (!Object.hasOwn(packages, target)) throw new Error(`Unknown Android target: ${target}`);
  const androidRoot = join(appRoot, target, 'android');
  if (!existsSync(androidRoot)) return { target, skipped: true, files: [], gradle: null };

  const main = join(androidRoot, 'app', 'src', 'main');
  const packageName = packages[target];
  const java = join(main, 'java', ...packageName.split('.'));
  const activity = join(java, 'MainActivity.java');
  const manifest = join(main, 'AndroidManifest.xml');
  const filePaths = join(main, 'res', 'xml', 'aistro_file_paths.xml');
  const patches = [
    [activity, patchActivity(readFileSync(activity, 'utf8'), { fullscreen: target === 'tablet' })],
    [manifest, patchManifest(readFileSync(manifest, 'utf8'))],
    [join(java, 'SecureVaultPlugin.java'), vaultSource(packageName)],
    [join(java, 'VoiceBrainstormPlugin.java'), voiceBrainstormSource(packageName)],
    [join(java, 'ApkUpdaterPlugin.java'), apkUpdaterSource(packageName)],
    [join(java, 'BackgroundKeepAliveService.java'), keepAliveServiceSource(packageName)],
    [join(java, 'BackgroundKeepAlivePlugin.java'), keepAlivePluginSource(packageName)],
    [join(java, 'AistroApkFileProvider.java'), `package ${packageName};\n\nimport androidx.core.content.FileProvider;\n\npublic class AistroApkFileProvider extends FileProvider {}\n`],
    [filePaths, filePathsSource()],
    [join(main, 'res', 'xml', 'file_paths.xml'), capacitorFilePathsSource()],
  ];
  const files = patches.map(([filePath, content]) => ({
    path: filePath,
    content,
    changed: !existsSync(filePath) || readFileSync(filePath, 'utf8') !== content,
  }));
  const pkgPath = join(appRoot, target, 'package.json');
  const gradlePath = join(androidRoot, 'app', 'build.gradle');
  let gradle = null;
  if (existsSync(pkgPath) && existsSync(gradlePath)) {
    const pkgVersion = JSON.parse(readFileSync(pkgPath, 'utf8')).version;
    const semver = parseSemVer(pkgVersion);
    if (semver) {
      const versionCode = semver.major * 10000 + semver.minor * 100 + semver.patch;
      const versionName = pkgVersion;
      const gradleContent = readFileSync(gradlePath, 'utf8');
      const patched = patchBuildGradle(gradleContent, { versionCode, versionName });
      gradle = { path: gradlePath, content: patched, changed: gradleContent !== patched };
    }
  }
  return { target, skipped: false, files, gradle };
}

export function planAndroidNativePatches({ appRoot = defaultAppRoot, targets = Object.keys(packages) } = {}) {
  return targets.map((target) => collectAndroidNativePatches(appRoot, target));
}

export function applyAndroidNativePatches(options = {}) {
  return planAndroidNativePatches(options).map((result) => {
    if (result.skipped) return { target: result.target, skipped: true };
    for (const file of result.files) {
      if (!file.changed) continue;
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content);
    }
    if (result.gradle?.changed) writeFileSync(result.gradle.path, result.gradle.content);
    return { target: result.target, skipped: false };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  for (const { target, skipped } of applyAndroidNativePatches()) {
    console.log(`${target}: ${skipped ? 'Android 프로젝트 없음' : '네이티브 패치 적용 완료'}`);
  }
}
