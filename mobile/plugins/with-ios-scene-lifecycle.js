const { withAppDelegate, withInfoPlist } = require('@expo/config-plugins');

/**
 * Adopts the UIKit scene life cycle, which the iOS 27 SDK requires: without it the app is killed at
 * launch in `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`.
 *
 * Declaring the manifest alone is NOT enough, and fails deceptively - the process survives and
 * renders black, because the window `AppDelegate` builds with `UIWindow(frame:)` is never attached
 * to the `UIWindowScene`. The window has to be created FROM the scene, which moves React Native's
 * startup into the scene delegate.
 *
 * Expo ships this natively from SDK 57.0.23 (`ExpoAppSceneDelegate`, enabled through
 * expo-build-properties `ios.enableSceneSupport`) and in the project template from SDK 58. Earlier
 * SDKs have nothing, so the same shape lives here in app code. Remove this plugin when upgrading.
 */

const MARKER = '// ios-scene-lifecycle';

// The window and the startReactNative call are matched separately: other plugins inject their own
// lines between them, and that code still has to run at didFinishLaunching time.
const WINDOW_RE = /^[ \t]*window = UIWindow\(frame: UIScreen\.main\.bounds\)\r?\n/m;
const START_RN_RE = /^[ \t]*factory\.startReactNative\(\r?\n[ \t]*withModuleName: "main",\r?\n[\s\S]*?launchOptions: launchOptions\)\r?\n/m;
const WINDOW_PROP = '  var window: UIWindow?\n';

// The scene delegate forwards links to AppDelegate's own overrides rather than to RCTLinkingManager,
// so Expo's subscribers (expo-linking, expo-router) still see them. That is only correct while those
// overrides notify RCTLinkingManager themselves - asserted here, because a silent change would mean
// deep links reach native and never reach JS.
const LINKING_OPEN = 'RCTLinkingManager.application(app, open: url, options: options)';
const LINKING_CONTINUE = 'RCTLinkingManager.application(application, continue: userActivity, restorationHandler: restorationHandler)';

const SCENE_DELEGATE = `
${MARKER}
@objc(SceneDelegate)
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  private var appDelegate: AppDelegate? {
    UIApplication.shared.delegate as? AppDelegate
  }

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    // Trapping rather than returning: a silent return here is the black screen this plugin exists
    // to prevent, and it would look like a JS failure rather than a native one.
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate,
          let factory = appDelegate.reactNativeFactory else {
      fatalError("SceneDelegate: no UIWindowScene, or AppDelegate had no React Native factory yet.")
    }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    // Code reading \`UIApplication.shared.delegate?.window\` predates scenes and still expects it set.
    appDelegate.window = window

    let browsingWebActivity = connectionOptions.userActivities.first {
      $0.activityType == NSUserActivityTypeBrowsingWeb
    }

    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: Self.launchOptions(
        from: appDelegate.launchOptions,
        url: connectionOptions.urlContexts.first?.url,
        userActivity: browsingWebActivity))

    // A cold-start link arrives here, never in application(_:open:options:).
    connectionOptions.urlContexts.forEach { open($0) }
    connectionOptions.userActivities.forEach { continueActivity($0) }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    URLContexts.forEach { open($0) }
  }

  // Handoff progress callbacks and quick actions are not forwarded. Add them here if the app uses
  // them.
  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    continueActivity(userActivity)
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    appDelegate?.applicationDidBecomeActive(UIApplication.shared)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    appDelegate?.applicationWillResignActive(UIApplication.shared)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    appDelegate?.applicationWillEnterForeground(UIApplication.shared)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    appDelegate?.applicationDidEnterBackground(UIApplication.shared)
  }

  func sceneDidDisconnect(_ scene: UIScene) {
    window = nil
  }

  private func open(_ context: UIOpenURLContext) {
    var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
    if let sourceApplication = context.options.sourceApplication {
      options[.sourceApplication] = sourceApplication
    }
    if let annotation = context.options.annotation {
      options[.annotation] = annotation
    }
    _ = appDelegate?.application(UIApplication.shared, open: context.url, options: options)
  }

  private func continueActivity(_ userActivity: NSUserActivity) {
    _ = appDelegate?.application(
      UIApplication.shared,
      continue: userActivity,
      restorationHandler: { _ in })
  }

  /// Rebuilds the launch options \`Linking.getInitialURL()\` reads. Under the scene life cycle a
  /// cold-start URL arrives in \`connectionOptions\` instead, and the \`url\` event routed above fires
  /// before JS is listening - so without this a link that launches the app reaches no one.
  ///
  /// Keys are spelled out rather than taken from the deprecated \`UIApplication\` accessors, because
  /// React Native reads the dictionary by these exact strings.
  private static func launchOptions(
    from base: [UIApplication.LaunchOptionsKey: Any]?,
    url: URL?,
    userActivity: NSUserActivity?
  ) -> [UIApplication.LaunchOptionsKey: Any]? {
    var options = base ?? [:]
    if let url {
      options[UIApplication.LaunchOptionsKey(rawValue: "UIApplicationLaunchOptionsURLKey")] = url
    }
    if let userActivity {
      options[UIApplication.LaunchOptionsKey(rawValue: "UIApplicationLaunchOptionsUserActivityDictionaryKey")] = [
        "UIApplicationLaunchOptionsUserActivityTypeKey": userActivity.activityType,
        "UIApplicationLaunchOptionsUserActivityKey": userActivity
      ]
    }
    return options.isEmpty ? nil : options
  }
}
`;

const NEW_WINDOW_LINE = `    // The window is created by SceneDelegate: under the scene life cycle it must come from the
    // UIWindowScene, so only the launch options are kept here for it to read back.
    self.launchOptions = launchOptions
`;

function patchAppDelegate(contents) {
  if (contents.includes(MARKER)) return contents;

  const required = [
    [WINDOW_RE, 'the window creation line'],
    [START_RN_RE, 'the factory.startReactNative call'],
    [LINKING_OPEN, "AppDelegate's RCTLinkingManager open-URL call"],
    [LINKING_CONTINUE, "AppDelegate's RCTLinkingManager continue-userActivity call"],
  ];
  for (const [needle, what] of required) {
    const found = needle instanceof RegExp ? needle.test(contents) : contents.includes(needle);
    if (!found) {
      throw new Error(
        `with-ios-scene-lifecycle: AppDelegate.swift no longer contains ${what}. The Expo template ` +
          'changed; re-check this plugin against it rather than loosening the match.'
      );
    }
  }
  if (!contents.includes(WINDOW_PROP)) {
    throw new Error("with-ios-scene-lifecycle: could not find AppDelegate's window property.");
  }

  return (
    contents
      .replace(WINDOW_RE, NEW_WINDOW_LINE)
      .replace(START_RN_RE, '')
      .replace(WINDOW_PROP, `${WINDOW_PROP}  var launchOptions: [UIApplication.LaunchOptionsKey: Any]?\n`) +
    SCENE_DELEGATE
  );
}

const withSceneAppDelegate = (config) =>
  withAppDelegate(config, (cfg) => {
    if (cfg.modResults.language !== 'swift') {
      throw new Error(`with-ios-scene-lifecycle: expected a Swift AppDelegate, got ${cfg.modResults.language}.`);
    }
    cfg.modResults.contents = patchAppDelegate(cfg.modResults.contents);
    return cfg;
  });

// SceneDelegate is appended to AppDelegate.swift rather than added as its own file, so no pbxproj
// surgery is needed: it lands in the same module, which is what PRODUCT_MODULE_NAME resolves to.
const withSceneManifest = (config) =>
  withInfoPlist(config, (cfg) => {
    cfg.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    };
    return cfg;
  });

module.exports = (config) => withSceneManifest(withSceneAppDelegate(config));
module.exports.patchAppDelegate = patchAppDelegate;