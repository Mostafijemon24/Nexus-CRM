import AVFoundation
import CallKit
import PushKit
import TwilioVoice
import UIKit

/// The one call that rings or runs on this iPhone. It is made when the app starts, because Apple starts the app only for a call too.
public final class Ring: NSObject {
    public static let shared = Ring()

    private let audio = DefaultAudioDevice()
    private let calls = CXCallController()
    private lazy var provider: CXProvider = {
        let c = CXProviderConfiguration()
        c.maximumCallGroups = 1
        c.maximumCallsPerCallGroup = 1
        c.supportedHandleTypes = [.phoneNumber, .generic]
        let p = CXProvider(configuration: c)
        p.setDelegate(self, queue: nil)
        return p
    }()
    private var registry: PKPushRegistry?
    private var invite: CallInvite?
    private var call: Call?
    private var asked: Bool = false

    private(set) var device: Data?
    private(set) var state = "idle"
    private(set) var name = ""
    private(set) var number = ""
    private(set) var message = ""
    private(set) var contact = ""
    private(set) var line = ""
    private(set) var problem = ""
    private(set) var since: Double = 0
    private(set) var muted = false
    private(set) var loud = false
    /// The page inside the app is on a call of its own.
    var pageBusy = false
    var changed: (() -> Void)?
    var gotDevice: (() -> Void)?

    /// Every identity that may ring here, with its last pass.
    var lines: [String: String] {
        get { UserDefaults.standard.dictionary(forKey: "nexus.ring") as? [String: String] ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: "nexus.ring") }
    }

    /// Called from the AppDelegate at every start.
    public func start() {
        guard registry == nil else { return }
        TwilioVoiceSDK.audioDevice = audio
        _ = provider
        let r = PKPushRegistry(queue: .main)
        r.delegate = self
        r.desiredPushTypes = [.voIP]
        registry = r
    }

    private func end(_ why: String = "") {
        invite = nil
        call = nil
        state = "idle"
        problem = why
        muted = false
        loud = false
        changed?()
    }

    func hang() {
        guard let id = call?.uuid ?? invite?.uuid else { return }
        calls.request(CXTransaction(action: CXEndCallAction(call: id))) { _ in }
    }

    func mute(_ on: Bool) {
        guard let id = call?.uuid else { return }
        calls.request(CXTransaction(action: CXSetMutedCallAction(call: id, muted: on))) { _ in }
    }

    func speaker(_ on: Bool) {
        audio.block = {
            try? AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
        }
        audio.block()
        loud = on
        changed?()
    }

    func digits(_ d: String) {
        guard d.range(of: "^[0-9*#w]{1,40}$", options: .regularExpression) != nil else { return }
        call?.sendDigits(d)
    }
}

extension Ring: PKPushRegistryDelegate {
    public func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        device = credentials.token
        gotDevice?()
    }

    public func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        device = nil
    }

    public func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        asked = false
        TwilioVoiceSDK.handleNotification(payload.dictionaryPayload, delegate: self, delegateQueue: nil)
        // Apple ends an app that gets such a message and shows no call. So every message shows one, and one that means nothing ends at once.
        if !asked {
            let id = UUID()
            provider.reportNewIncomingCall(with: id, update: CXCallUpdate()) { _ in }
            provider.reportCall(with: id, endedAt: nil, reason: .remoteEnded)
        }
        completion()
    }
}

extension Ring: NotificationDelegate {
    public func callInviteReceived(callInvite i: CallInvite) {
        asked = true
        let p = i.customParameters ?? [:]
        let from = (i.from ?? "").replacingOccurrences(of: "client:", with: "")
        let who = p["name"] ?? from
        let to = i.to.replacingOccurrences(of: "client:", with: "")
        let u = CXCallUpdate()
        u.remoteHandle = CXHandle(type: from.hasPrefix("+") ? .phoneNumber : .generic, value: from.isEmpty ? who : from)
        u.localizedCallerName = who
        u.supportsDTMF = true
        u.supportsHolding = false
        u.supportsGrouping = false
        u.supportsUngrouping = false
        u.hasVideo = false
        // A phone that was logged out does not ring any more, even when the news of that has not arrived everywhere.
        let free = state == "idle" && !pageBusy && lines[to] != nil
        if free {
            invite = i
            state = "incoming"
            name = who
            number = from
            message = p["m"] ?? ""
            contact = p["contact"] ?? ""
            line = to
            problem = ""
        }
        provider.reportNewIncomingCall(with: i.uuid, update: u) { [weak self] e in
            guard let self else { return }
            if e != nil, free, self.invite?.uuid == i.uuid {
                i.reject()
                self.end()
            }
        }
        if !free {
            i.reject()
            provider.reportCall(with: i.uuid, endedAt: nil, reason: .unanswered)
        }
        changed?()
    }

    public func cancelledCallInviteReceived(cancelledCallInvite c: CancelledCallInvite, error: Error) {
        asked = true
        guard let i = invite, i.callSid == c.callSid else { return }
        provider.reportCall(with: i.uuid, endedAt: nil, reason: .remoteEnded)
        end()
    }
}

extension Ring: CallDelegate {
    public func callDidConnect(call c: Call) {
        guard c === call else { return }
        state = "live"
        since = Date().timeIntervalSince1970 * 1000
        changed?()
    }

    public func callDidFailToConnect(call c: Call, error: Error) {
        guard c === call else { return }
        if let id = c.uuid { provider.reportCall(with: id, endedAt: nil, reason: .failed) }
        end(error.localizedDescription)
    }

    public func callDidDisconnect(call c: Call, error: Error?) {
        guard c === call else { return }
        if let id = c.uuid { provider.reportCall(with: id, endedAt: nil, reason: error == nil ? .remoteEnded : .failed) }
        end(error?.localizedDescription ?? "")
    }
}

extension Ring: CXProviderDelegate {
    public func providerDidReset(_ provider: CXProvider) {
        audio.isEnabled = false
        call?.disconnect()
        end()
    }

    public func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        audio.isEnabled = true
    }

    public func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        audio.isEnabled = false
    }

    public func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard let i = invite, i.uuid == action.callUUID else { return action.fail() }
        state = "starting"
        call = i.accept(options: AcceptOptions(callInvite: i) { $0.uuid = i.uuid }, delegate: self)
        invite = nil
        action.fulfill()
        changed?()
    }

    public func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        if let i = invite, i.uuid == action.callUUID {
            i.reject()
            end()
        } else if let c = call, c.uuid == action.callUUID {
            c.disconnect()
        }
        action.fulfill()
    }

    public func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        guard let c = call else { return action.fail() }
        c.isMuted = action.isMuted
        muted = action.isMuted
        action.fulfill()
        changed?()
    }

    public func provider(_ provider: CXProvider, perform action: CXPlayDTMFCallAction) {
        digits(action.digits)
        action.fulfill()
    }
}
