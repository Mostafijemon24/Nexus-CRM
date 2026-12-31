package app.nexus.phone;

import android.Manifest;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.tech.Ndef;
import android.os.Build;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.messaging.FirebaseMessaging;
import com.twilio.voice.RegistrationException;
import com.twilio.voice.RegistrationListener;
import com.twilio.voice.UnregistrationListener;
import com.twilio.voice.Voice;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "NexusPhone", permissions = @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO }))
public class NexusPhonePlugin extends Plugin {

    private static final int MOST = 10_000_000;
    private JSObject shared;

    @Override
    public void load() {
        Ring.use(getContext());
        Ring.pageBusy = false;
        Ring.page = () -> notifyListeners("call", now());
        look(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent i) {
        super.handleOnNewIntent(i);
        look(i);
    }

    @Override
    protected void handleOnDestroy() {
        Ring.page = null;
        Ring.pageBusy = false;
        super.handleOnDestroy();
    }

    /* ---- Ringing ---- */
    private JSObject now() {
        JSObject o = new JSObject();
        o.put("state", Ring.state);
        o.put("name", Ring.name);
        o.put("number", Ring.number);
        o.put("m", Ring.message);
        o.put("contact", Ring.contact);
        o.put("to", Ring.to);
        o.put("since", Ring.since);
        o.put("muted", Ring.muted);
        o.put("loud", Ring.loud);
        o.put("error", Ring.error);
        return o;
    }

    @PluginMethod
    public void state(PluginCall call) {
        JSObject o = now();
        boolean full = Build.VERSION.SDK_INT < 34 || getContext().getSystemService(NotificationManager.class).canUseFullScreenIntent();
        o.put("full", full);
        o.put("mic", getPermissionState("mic") == PermissionState.GRANTED);
        o.put("nfc", NfcAdapter.getDefaultAdapter(getContext()) != null);
        o.put("kind", "fcm");
        call.resolve(o);
    }

    /** Android 14 and newer ask the person before an app may fill the screen. */
    @PluginMethod
    public void askFull(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 34) getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + getContext().getPackageName())));
        call.resolve();
    }

    @PluginMethod
    public void askMic(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) micDone(call);
        else requestPermissionForAlias("mic", call, "micDone");
    }

    @PermissionCallback
    private void micDone(PluginCall call) {
        JSObject o = new JSObject();
        o.put("mic", getPermissionState("mic") == PermissionState.GRANTED);
        call.resolve(o);
    }

    @PluginMethod
    public void words(PluginCall call) {
        SharedPreferences.Editor e = Ring.store(getContext()).edit();
        JSObject w = call.getObject("words", new JSObject());
        for (java.util.Iterator<String> i = w.keys(); i.hasNext();) {
            String k = i.next();
            e.putString("word." + k, w.optString(k));
        }
        e.apply();
        call.resolve();
    }

    /** Tells Twilio that this phone rings for one identity. token is a pass from the CRM. */
    @PluginMethod
    public void ringOn(PluginCall call) {
        String token = call.getString("token"), who = call.getString("identity");
        if (token == null || who == null) {
            call.reject("token and identity are missing");
            return;
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(t -> {
            if (!t.isSuccessful()) {
                call.reject("Firebase did not answer", "fcm");
                return;
            }
            Voice.register(token, Voice.RegistrationChannel.FCM, t.getResult(), new RegistrationListener() {
                @Override
                public void onRegistered(String a, String b) {
                    Ring.store(getContext()).edit().putString("ring." + who, token).apply();
                    call.resolve();
                }

                @Override
                public void onError(RegistrationException e, String a, String b) {
                    call.reject(e.getMessage(), String.valueOf(e.getErrorCode()));
                }
            });
        });
    }

    /** Stops the ringing at once on this phone, and then at Twilio. */
    @PluginMethod
    public void ringOff(PluginCall call) {
        String who = call.getString("identity"), pass = call.getString("token");
        SharedPreferences s = Ring.store(getContext());
        for (String k : new ArrayList<>(s.getAll().keySet())) {
            if (!k.startsWith("ring.") || (who != null && !k.equals("ring." + who))) continue;
            String token = pass != null ? pass : s.getString(k, "");
            s.edit().remove(k).apply();
            FirebaseMessaging.getInstance().getToken().addOnSuccessListener(t -> Voice.unregister(token, Voice.RegistrationChannel.FCM, t, new UnregistrationListener() {
                @Override
                public void onUnregistered(String a, String b) {}

                @Override
                public void onError(RegistrationException e, String a, String b) {}
            }));
        }
        call.resolve();
    }

    private void main(PluginCall call, Runnable r) {
        Ring.MAIN.post(() -> {
            r.run();
            call.resolve(now());
        });
    }

    @PluginMethod
    public void busy(PluginCall call) {
        main(call, () -> Ring.pageBusy = Boolean.TRUE.equals(call.getBoolean("on", false)));
    }

    @PluginMethod
    public void hang(PluginCall call) {
        main(call, Ring::hang);
    }

    @PluginMethod
    public void mute(PluginCall call) {
        main(call, () -> Ring.mute(Boolean.TRUE.equals(call.getBoolean("on", false))));
    }

    @PluginMethod
    public void speaker(PluginCall call) {
        main(call, () -> Ring.speaker(Boolean.TRUE.equals(call.getBoolean("on", false))));
    }

    @PluginMethod
    public void digits(PluginCall call) {
        main(call, () -> Ring.digits(call.getString("digits", "")));
    }

    /* ---- Shared from another app ---- */
    private void look(Intent i) {
        if (i == null || i.getAction() == null) return;
        Uri u = i.getData();
        if (u != null && "nexus-ring".equals(u.getScheme())) {
            JSObject o = new JSObject();
            o.put("go", u.getSchemeSpecificPart());
            i.setData(null);
            notifyListeners("open", o, true);
            return;
        }
        if ((i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        boolean many = Intent.ACTION_SEND_MULTIPLE.equals(i.getAction());
        if (!many && !Intent.ACTION_SEND.equals(i.getAction())) return;
        List<Uri> l = new ArrayList<>();
        if (many) {
            List<Uri> x = Build.VERSION.SDK_INT >= 33 ? i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class) : i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (x != null) l.addAll(x);
        } else {
            Uri x = Build.VERSION.SDK_INT >= 33 ? i.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : i.getParcelableExtra(Intent.EXTRA_STREAM);
            if (x != null) l.add(x);
        }
        CharSequence text = i.getCharSequenceExtra(Intent.EXTRA_TEXT);
        i.setAction(Intent.ACTION_MAIN);
        execute(() -> {
            JSObject o = new JSObject();
            JSArray files = new JSArray();
            int left = MOST;
            for (Uri x : l) {
                if (files.length() >= 5) break;
                // Only what another app hands over. An address of a file could point into this app itself.
                if (!ContentResolver.SCHEME_CONTENT.equals(x.getScheme()) || (x.getAuthority() != null && x.getAuthority().startsWith(getContext().getPackageName()))) continue;
                byte[] d = bytes(x, left);
                if (d == null) {
                    o.put("lost", true);
                    continue;
                }
                left -= d.length;
                JSObject f = new JSObject();
                f.put("name", called(x));
                f.put("type", getContext().getContentResolver().getType(x));
                f.put("data", Base64.encodeToString(d, Base64.NO_WRAP));
                files.put(f);
            }
            o.put("text", text == null ? "" : text.toString());
            o.put("files", files);
            synchronized (this) {
                shared = o;
            }
            notifyListeners("shared", new JSObject(), true);
        });
    }

    private byte[] bytes(Uri u, int most) {
        try (InputStream in = getContext().getContentResolver().openInputStream(u)) {
            if (in == null) return null;
            ByteArrayOutputStream o = new ByteArrayOutputStream();
            byte[] b = new byte[65536];
            for (int n; (n = in.read(b)) > 0;) {
                o.write(b, 0, n);
                if (o.size() > most) return null;
            }
            return o.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    private String called(Uri u) {
        try (Cursor c = getContext().getContentResolver().query(u, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (Exception ignored) {}
        return "file";
    }

    @PluginMethod
    public void takeShared(PluginCall call) {
        JSObject o;
        synchronized (this) {
            o = shared;
            shared = null;
        }
        call.resolve(o == null ? new JSObject() : o);
    }

    /* ---- Cards with a chip ---- */
    @PluginMethod
    public void nfcRead(PluginCall call) {
        NfcAdapter a = NfcAdapter.getDefaultAdapter(getContext());
        if (a == null) {
            call.reject("This phone cannot read chips", "none");
            return;
        }
        if (!a.isEnabled()) {
            call.reject("NFC is turned off", "off");
            return;
        }
        a.enableReaderMode(getActivity(), tag -> {
            JSObject o = new JSObject();
            JSArray l = new JSArray();
            Ndef n = Ndef.get(tag);
            try {
                NdefMessage m = null;
                if (n != null) {
                    m = n.getCachedNdefMessage();
                    if (m == null) {
                        n.connect();
                        m = n.getNdefMessage();
                        n.close();
                    }
                }
                if (m != null) for (NdefRecord r : m.getRecords()) l.put(read(r));
            } catch (Exception e) {
                o.put("error", "read");
            }
            o.put("records", l);
            notifyListeners("nfc", o);
        }, NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V, null);
        call.resolve();
    }

    /** One record as the page wants it: an address, a text, or a file with its type. */
    private JSObject read(NdefRecord r) {
        JSObject o = new JSObject();
        Uri u = r.toUri();
        String type = r.toMimeType();
        byte[] p = r.getPayload();
        if (u != null) o.put("url", u.toString());
        else if (r.getTnf() == NdefRecord.TNF_WELL_KNOWN && java.util.Arrays.equals(r.getType(), NdefRecord.RTD_TEXT) && p.length > 0) {
            int skip = 1 + (p[0] & 0x3f);
            if (skip <= p.length) o.put("text", new String(p, skip, p.length - skip, (p[0] & 0x80) == 0 ? StandardCharsets.UTF_8 : StandardCharsets.UTF_16));
        } else if (type != null) {
            o.put("type", type);
            o.put("text", new String(p, StandardCharsets.UTF_8));
        }
        return o;
    }

    @PluginMethod
    public void nfcStop(PluginCall call) {
        NfcAdapter a = NfcAdapter.getDefaultAdapter(getContext());
        if (a != null) a.disableReaderMode(getActivity());
        call.resolve();
    }
}
