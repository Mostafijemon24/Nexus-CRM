package app.nexus.phone;

import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import com.twilio.voice.CallException;
import com.twilio.voice.CallInvite;
import com.twilio.voice.CancelledCallInvite;
import com.twilio.voice.MessageListener;
import com.twilio.voice.Voice;
import java.util.Map;

/** Everything that arrives through Firebase: calls from Twilio, other calls, and all other news. */
public class Messages extends MessagingService {

    @Override
    public void onMessageReceived(RemoteMessage m) {
        Map<String, String> d = m.getData();
        if ("ring".equals(d.get("nexus"))) {
            Ring.MAIN.post(() -> Ring.other(this, d));
            return;
        }
        boolean call = d.containsKey("twi_message_type") && Voice.handleMessage(this, d, new MessageListener() {
            @Override
            public void onCallInvite(CallInvite i) {
                Ring.MAIN.post(() -> Ring.twilio(Messages.this, i));
            }

            @Override
            public void onCancelledCallInvite(CancelledCallInvite i, CallException e) {
                Ring.MAIN.post(() -> Ring.cancelled(i.getCallSid()));
            }
        });
        if (!call) super.onMessageReceived(m);
    }
}
