import AVFoundation
import Capacitor
import CoreNFC
import TwilioVoice
import UIKit

@objc(NexusPhonePlugin)
public class NexusPhonePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NexusPhonePlugin"
    public let jsName = "NexusPhone"
    public let pluginMethods: [CAPPluginMethod] = [
        "state", "askFull", "askMic", "words", "ringOn", "ringOff", "busy", "hang", "mute", "speaker", "digits", "takeShared", "nfcRead", "nfcStop"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private var chip: NFCNDEFReaderSession?

    override public func load() {
        Ring.shared.pageBusy = false
        Ring.shared.changed = { [weak self] in
            guard let self else { return }
            self.notifyListeners("call", data: self.now())
        }
        NotificationCenter.default.addObserver(self, selector: #selector(look), name: UIApplication.didBecomeActiveNotification, object: nil)
        look()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    private func now() -> [String: Any] {
        let r = Ring.shared
        return ["state": r.state, "name": r.name, "number": r.number, "m": r.message, "contact": r.contact, "to": r.line, "since": r.since, "muted": r.muted, "loud": r.loud, "error": r.problem]
    }

    @objc func state(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var o = self.now()
            o["full"] = true
            o["mic"] = AVAudioSession.sharedInstance().recordPermission == .granted
            o["nfc"] = NFCNDEFReaderSession.readingAvailable
            o["kind"] = "apns"
            call.resolve(o)
        }
    }

    @objc func askFull(_ call: CAPPluginCall) {
        call.resolve()
    }

    @objc func words(_ call: CAPPluginCall) {
        call.resolve()
    }

    @objc func askMic(_ call: CAPPluginCall) {
        AVAudioSession.sharedInstance().requestRecordPermission { ok in
            call.resolve(["mic": ok])
        }
    }

    /// Tells Twilio that this iPhone rings for one identity. token is a pass from the CRM.
    @objc func ringOn(_ call: CAPPluginCall) {
        guard let token = call.getString("token"), let who = call.getString("identity") else { return call.reject("token and identity are missing") }
        DispatchQueue.main.async {
            let r = Ring.shared
            let go = {
                guard let d = r.device else { return }
                r.gotDevice = nil
                TwilioVoiceSDK.register(accessToken: token, deviceToken: d) { e in
                    if let e = e { return call.reject(e.localizedDescription, String((e as NSError).code)) }
                    r.lines[who] = token
                    call.resolve()
                }
            }
            if r.device != nil { return go() }
            // Apple gives the number of this device some moments after the start.
            r.gotDevice = go
            DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
                if r.gotDevice != nil, r.device == nil {
                    r.gotDevice = nil
                    call.reject("Apple did not answer", "apns")
                }
            }
        }
    }

    /// Stops the ringing at once on this iPhone, and then at Twilio.
    @objc func ringOff(_ call: CAPPluginCall) {
        let who = call.getString("identity"), pass = call.getString("token")
        DispatchQueue.main.async {
            let r = Ring.shared
            for (k, token) in r.lines where who == nil || who == k {
                r.lines[k] = nil
                if let d = r.device { TwilioVoiceSDK.unregister(accessToken: pass ?? token, deviceToken: d) { _ in } }
            }
            call.resolve()
        }
    }

    private func main(_ call: CAPPluginCall, _ f: @escaping () -> Void) {
        DispatchQueue.main.async {
            f()
            call.resolve(self.now())
        }
    }

    @objc func busy(_ call: CAPPluginCall) { main(call) { Ring.shared.pageBusy = call.getBool("on", false) } }
    @objc func hang(_ call: CAPPluginCall) { main(call) { Ring.shared.hang() } }
    @objc func mute(_ call: CAPPluginCall) { main(call) { Ring.shared.mute(call.getBool("on", false)) } }
    @objc func speaker(_ call: CAPPluginCall) { main(call) { Ring.shared.speaker(call.getBool("on", false)) } }
    @objc func digits(_ call: CAPPluginCall) { main(call) { Ring.shared.digits(call.getString("digits", "")) } }

    // MARK: Shared from another app. The share extension puts it into a folder that both can read.

    private var box: URL? {
        guard let id = Bundle.main.bundleIdentifier else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + id)?.appendingPathComponent("shared", isDirectory: true)
    }

    @objc private func look() {
        guard let b = box, FileManager.default.fileExists(atPath: b.appendingPathComponent("info.json").path) else { return }
        notifyListeners("shared", data: [:], retainUntilConsumed: true)
    }

    @objc func takeShared(_ call: CAPPluginCall) {
        guard let b = box, let d = try? Data(contentsOf: b.appendingPathComponent("info.json")), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return call.resolve() }
        var files: [[String: Any]] = []
        for f in o["files"] as? [[String: String]] ?? [] {
            guard let at = f["at"], let x = try? Data(contentsOf: b.appendingPathComponent((at as NSString).lastPathComponent)) else { continue }
            files.append(["name": f["name"] ?? "file", "type": f["type"] ?? "", "data": x.base64EncodedString()])
        }
        try? FileManager.default.removeItem(at: b)
        call.resolve(["text": o["text"] as? String ?? "", "files": files, "lost": o["lost"] as? Bool ?? false])
    }

    // MARK: Cards with a chip

    @objc func nfcRead(_ call: CAPPluginCall) {
        guard NFCNDEFReaderSession.readingAvailable else { return call.reject("This phone cannot read chips", "none") }
        DispatchQueue.main.async {
            self.chip?.invalidate()
            let s = NFCNDEFReaderSession(delegate: self, queue: nil, invalidateAfterFirstRead: true)
            s.alertMessage = call.getString("text", "")
            self.chip = s
            s.begin()
            call.resolve()
        }
    }

    @objc func nfcStop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.chip?.invalidate()
            self.chip = nil
            call.resolve()
        }
    }
}

extension NexusPhonePlugin: NFCNDEFReaderSessionDelegate {
    public func readerSessionDidBecomeActive(_ session: NFCNDEFReaderSession) {}

    public func readerSession(_ session: NFCNDEFReaderSession, didInvalidateWithError error: Error) {
        let c = (error as NSError).code
        if c != NFCReaderError.readerSessionInvalidationErrorFirstNDEFTagRead.rawValue { notifyListeners("nfc", data: ["records": [], "stopped": true]) }
    }

    public func readerSession(_ session: NFCNDEFReaderSession, didDetectNDEFs messages: [NFCNDEFMessage]) {
        let l: [[String: Any]] = messages.flatMap { $0.records }.map { r in
            if let u = r.wellKnownTypeURIPayload() { return ["url": u.absoluteString] }
            if let t = r.wellKnownTypeTextPayload().0 { return ["text": t] }
            return ["type": String(data: r.type, encoding: .utf8) ?? "", "text": String(data: r.payload, encoding: .utf8) ?? ""]
        }
        notifyListeners("nfc", data: ["records": l])
    }
}
