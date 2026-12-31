package app.nexus.phone;

import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** Keeps the microphone open while a call runs and the app is not on the screen. */
public class RingService extends Service {

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        Ring.use(this);
        if (i != null && "end".equals(i.getAction())) {
            Ring.hang();
            if (!Ring.busy()) stopSelf();
            return START_NOT_STICKY;
        }
        if (Build.VERSION.SDK_INT >= 30) startForeground(Ring.NOTE + 1, Ring.note(false), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        else startForeground(Ring.NOTE + 1, Ring.note(false));
        if (!Ring.busy()) stopSelf();
        return START_NOT_STICKY;
    }
}
