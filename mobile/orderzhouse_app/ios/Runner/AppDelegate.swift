import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var launchAnnounced = false
  private var launchObserver: NSObjectProtocol?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    launchObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didFinishLaunchingNotification, object: nil, queue: nil
    ) { [weak self] _ in self?.launchAnnounced = true }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    startMessagingIfLaunchWasMissed(engineBridge.pluginRegistry)
  }

  /// With a scene-based launch the engine, and so every plugin, is created after iOS announced the launch.
  /// firebase_messaging 15 does all its setup (APNs registration, notification delegate, initial message) in
  /// that announcement, so it is handed over here. Not needed from firebase_messaging 16.1, which supports scenes.
  private func startMessagingIfLaunchWasMissed(_ registry: FlutterPluginRegistry) {
    let launched = NSSelectorFromString("application_onDidFinishLaunchingNotification:")
    guard launchAnnounced,
      let messaging = registry.valuePublished(byPlugin: "FLTFirebaseMessagingPlugin"),
      messaging.responds(to: launched)
    else { return }
    _ = messaging.perform(
      launched,
      with: NSNotification(name: UIApplication.didFinishLaunchingNotification, object: UIApplication.shared))
  }
}
