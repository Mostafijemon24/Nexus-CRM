import UIKit
import UniformTypeIdentifiers

/// What people see when they share something into the app. It keeps the text and up to five files in a folder that the app can read too.
class ShareViewController: UIViewController {
    private let most = 10_000_000
    private let label = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        label.numberOfLines = 0
        label.textAlignment = .center
        label.font = .preferredFont(forTextStyle: .headline)
        label.adjustsFontForContentSizeCategory = true
        let done = UIButton(configuration: .filled(), primaryAction: UIAction(title: NSLocalizedString("Done", comment: "")) { [weak self] _ in
            self?.extensionContext?.completeRequest(returningItems: nil)
        })
        let s = UIStackView(arrangedSubviews: [label, done])
        s.axis = .vertical
        s.spacing = 24
        s.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(s)
        NSLayoutConstraint.activate([
            s.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            s.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor, constant: 12),
            s.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor, constant: -12)
        ])
        Task { await keep() }
    }

    private func say(_ s: String) {
        label.text = s
    }

    private func keep() async {
        // The ID of this part is the one of the app with .share at the end.
        let id = (Bundle.main.bundleIdentifier ?? "").replacingOccurrences(of: ".share", with: "", options: [.anchored, .backwards])
        let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? ""
        guard let box = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + id)?.appendingPathComponent("shared", isDirectory: true) else { return say("This could not be kept.") }
        try? FileManager.default.removeItem(at: box)
        try? FileManager.default.createDirectory(at: box, withIntermediateDirectories: true)
        var text: [String] = [], files: [[String: String]] = [], left = most, lost = false
        for item in extensionContext?.inputItems as? [NSExtensionItem] ?? [] {
            for a in item.attachments ?? [] {
                if a.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || a.hasItemConformingToTypeIdentifier(UTType.image.identifier) || a.hasItemConformingToTypeIdentifier(UTType.movie.identifier) || a.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
                    guard files.count < 5, let type = a.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .data) == true && $0 != UTType.fileURL.identifier }), let d = await data(a, type), d.count <= left else {
                        lost = true
                        continue
                    }
                    left -= d.count
                    let t = UTType(type), end = t?.preferredFilenameExtension ?? "bin", at = "\(files.count).\(end)"
                    var n = a.suggestedName ?? "file"
                    if !n.lowercased().hasSuffix("." + end) { n += "." + end }
                    do { try d.write(to: box.appendingPathComponent(at), options: .completeFileProtectionUntilFirstUserAuthentication) } catch {
                        lost = true
                        continue
                    }
                    files.append(["name": n, "type": t?.preferredMIMEType ?? "application/octet-stream", "at": at])
                } else if a.hasItemConformingToTypeIdentifier(UTType.url.identifier), let u = try? await a.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                    text.append(u.absoluteString)
                } else if a.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), let s = try? await a.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                    text.append(s)
                }
            }
        }
        let info: [String: Any] = ["text": text.joined(separator: "\n"), "files": files, "lost": lost]
        guard !(text.isEmpty && files.isEmpty), let d = try? JSONSerialization.data(withJSONObject: info), (try? d.write(to: box.appendingPathComponent("info.json"))) != nil else {
            return say("This cannot be shared. Files may be 10 MB large together.")
        }
        // Apple does not let this part open the app, so the person does it.
        say("Saved. Now open \(name) and choose who gets it.")
    }

    private func data(_ a: NSItemProvider, _ type: String) async -> Data? {
        await withCheckedContinuation { c in
            a.loadDataRepresentation(forTypeIdentifier: type) { d, _ in c.resume(returning: d) }
        }
    }
}
