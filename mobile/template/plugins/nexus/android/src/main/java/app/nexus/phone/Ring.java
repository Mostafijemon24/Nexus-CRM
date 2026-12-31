package app.nexus.phone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.twilio.voice.Call;
import com.twilio.voice.CallException;
import com.twilio.voice.CallInvite;
import java.util.Map;

/** The one call that rings or runs on this phone. Everything here runs on the main thread. */
final class Ring {

    static final String CHANNEL = "ring", TALK = "talk";
    static final int NOTE = 4711;

    interface Watcher {
        void changed();
    }

    static final Handler MAIN = new Handler(Looper.getMainLooper());
    static Watcher screen, page;
    /** idle, incoming, starting, live */
    static String state = "idle", name = "", number = "", message = "", contact = "", to = "", go = "", key = "", error = "";
    static long since;
    static boolean muted, loud;
    /** The page inside the app is on a call of its own. */
    static boolean pageBusy;
    private static CallInvite invite;
    private static Call call;
    private static AudioFocusRequest focus;
    private static final Runnable LATE = () -> stop(null);
    private static Context app;

    private Ring() {}

    static void use(Context c) {
        if (app == null) app = c.getApplicationContext();
    }

    static SharedPreferences store(Context c) {
        return c.getSharedPreferences("nexus-phone", Context.MODE_PRIVATE);
    }

    static String word(String key, String or) {
        return store(app).getString("word." + key, or);
    }

    static boolean busy() {
        return !state.equals("idle");
    }

    private static void told() {
        if (screen != null) screen.changed();
        if (page != null) page.changed();
    }

    /** A call from Twilio, which this phone can take by itself. */
    static void twilio(Context c, CallInvite i) {
        use(c);
        // A phone that was logged out does not ring any more, even when the news of that has not arrived everywhere.
        if (busy() || pageBusy || !store(app).contains("ring." + i.getTo().replaceFirst("^client:", ""))) {
            i.reject(app);
            return;
        }
        Map<String, String> p = i.getCustomParameters();
        invite = i;
        String from = i.getFrom() == null ? "" : i.getFrom().replaceFirst("^client:", "");
        begin(or(p.get("name"), from), from, or(p.get("m"), ""), or(p.get("contact"), ""), i.getTo(), "", i.getCallSid(), 60_000);
    }

    /** Any other call: the phone rings, and the app takes the call after it was opened. */
    static void other(Context c, Map<String, String> d) {
        use(c);
        long sent = 0;
        try {
            sent = Long.parseLong(or(d.get("at"), "0"));
        } catch (NumberFormatException ignored) {}
        if (busy() || pageBusy || (sent > 0 && System.currentTimeMillis() - sent > 45_000)) return;
        invite = null;
        begin(or(d.get("name"), ""), or(d.get("number"), ""), "", "", "", or(d.get("go"), ""), or(d.get("tag"), "x"), 40_000);
    }

    private static String or(String v, String other) {
        return v == null || v.isEmpty() ? other : v;
    }

    private static void begin(String who, String num, String m, String person, String line, String page, String id, long time) {
        state = "incoming";
        name = who;
        number = num;
        message = m;
        contact = person;
        to = line;
        go = page;
        key = id;
        error = "";
        muted = loud = false;
        channels();
        manager().notify(NOTE, note(true));
        MAIN.removeCallbacks(LATE);
        MAIN.postDelayed(LATE, time);
        told();
    }

    static void cancelled(String sid) {
        if (state.equals("incoming") && invite != null && sid.equals(invite.getCallSid())) stop(null);
    }

    static void answer() {
        if (!state.equals("incoming")) return;
        MAIN.removeCallbacks(LATE);
        manager().cancel(NOTE);
        if (invite == null) {
            String page = go;
            stop(null);
            open(app, page);
            return;
        }
        state = "starting";
        app.startForegroundService(new Intent(app, RingService.class));
        audio(true);
        call = invite.accept(app, LISTEN);
        invite = null;
        told();
    }

    static void decline() {
        if (!state.equals("incoming")) return;
        if (invite != null) invite.reject(app);
        stop(null);
    }

    static void hang() {
        if (state.equals("incoming")) decline();
        else if (call != null) call.disconnect();
    }

    static void mute(boolean on) {
        muted = on;
        if (call != null) call.mute(on);
        told();
    }

    static void digits(String d) {
        if (call != null && d.matches("[0-9*#w]{1,40}")) call.sendDigits(d);
    }

    static void speaker(boolean on) {
        AudioManager a = app.getSystemService(AudioManager.class);
        if (Build.VERSION.SDK_INT >= 31) {
            if (!on) a.clearCommunicationDevice();
            else for (AudioDeviceInfo d : a.getAvailableCommunicationDevices()) if (d.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                a.setCommunicationDevice(d);
                break;
            }
        } else a.setSpeakerphoneOn(on);
        loud = on;
        told();
    }

    private static void audio(boolean on) {
        AudioManager a = app.getSystemService(AudioManager.class);
        if (on) {
            focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .build();
            a.requestAudioFocus(focus);
            a.setMode(AudioManager.MODE_IN_COMMUNICATION);
        } else if (focus != null) {
            if (loud) speaker(false);
            a.setMode(AudioManager.MODE_NORMAL);
            a.abandonAudioFocusRequest(focus);
            focus = null;
        }
    }

    private static void stop(String why) {
        MAIN.removeCallbacks(LATE);
        manager().cancel(NOTE);
        audio(false);
        app.stopService(new Intent(app, RingService.class));
        invite = null;
        call = null;
        error = why == null ? "" : why;
        state = "idle";
        told();
    }

    private static final Call.Listener LISTEN = new Call.Listener() {
        @Override
        public void onConnectFailure(Call c, CallException e) {
            if (c == call) stop(e.getMessage());
        }

        @Override
        public void onRinging(Call c) {}

        @Override
        public void onConnected(Call c) {
            if (c != call) return;
            state = "live";
            since = System.currentTimeMillis();
            told();
        }

        @Override
        public void onReconnecting(Call c, CallException e) {}

        @Override
        public void onReconnected(Call c) {}

        @Override
        public void onDisconnected(Call c, CallException e) {
            if (c == call) stop(e == null ? null : e.getMessage());
        }
    };

    /* What Android shows */
    private static NotificationManager manager() {
        return app.getSystemService(NotificationManager.class);
    }

    private static void channels() {
        NotificationChannel ring = new NotificationChannel(CHANNEL, word("incoming", "Incoming call"), NotificationManager.IMPORTANCE_HIGH);
        ring.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        ring.enableVibration(true);
        ring.setVibrationPattern(new long[] { 0, 800, 800, 800 });
        ring.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager().createNotificationChannel(ring);
        manager().createNotificationChannel(new NotificationChannel(TALK, word("live", "On a call"), NotificationManager.IMPORTANCE_LOW));
    }

    private static PendingIntent screen(String action, int code) {
        return PendingIntent.getActivity(app, code, new Intent(app, RingActivity.class).setAction(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static Notification note(boolean ringing) {
        channels();
        int icon = app.getResources().getIdentifier("app_note", "drawable", app.getPackageName());
        String who = name.isEmpty() ? number : name;
        PendingIntent end = PendingIntent.getService(app, 3, new Intent(app, RingService.class).setAction("end"), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(app, ringing ? CHANNEL : TALK)
            .setSmallIcon(icon == 0 ? android.R.drawable.sym_call_incoming : icon)
            .setContentTitle(who)
            .setContentText(ringing ? word("incoming", "Incoming call") : word("live", "On a call"))
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setContentIntent(screen("show", 1));
        if (ringing) b.setFullScreenIntent(screen("show", 1), true);
        if (Build.VERSION.SDK_INT >= 31) {
            Person p = new Person.Builder().setName(who.isEmpty() ? "?" : who).setImportant(true).build();
            b.setStyle(ringing ? Notification.CallStyle.forIncomingCall(p, end, screen("answer", 2)) : Notification.CallStyle.forOngoingCall(p, end));
        } else {
            b.addAction(new Notification.Action.Builder(null, ringing ? word("decline", "Decline") : word("end", "End call"), end).build());
            if (ringing) b.addAction(new Notification.Action.Builder(null, word("answer", "Answer"), screen("answer", 2)).build());
        }
        Notification n = b.build();
        // Rings again and again until somebody does something.
        if (ringing) n.flags |= Notification.FLAG_INSISTENT;
        return n;
    }

    /** Opens the app itself, at one of its own screens. */
    static void open(Context c, String page) {
        Intent i = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (i == null) return;
        if (!page.isEmpty()) i.setData(Uri.parse("nexus-ring:" + Uri.encode(page)));
        c.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
    }
}
