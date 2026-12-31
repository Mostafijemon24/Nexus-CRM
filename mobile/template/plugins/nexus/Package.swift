// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "NexusPhone",
    platforms: [.iOS(.v16)],
    products: [.library(name: "NexusPhone", targets: ["NexusPhone"])],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0"),
        .package(url: "https://github.com/twilio/twilio-voice-ios", from: "6.13.8")
    ],
    targets: [
        .target(
            name: "NexusPhone",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor"),
                .product(name: "TwilioVoice", package: "twilio-voice-ios")
            ],
            path: "ios/Sources/NexusPhone")
    ]
)
