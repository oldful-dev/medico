// Google Sign-In's iOS SDK pulls in Swift pods (AppCheckCore -> GoogleUtilities,
// RecaptchaInterop) that don't define modules, so `pod install` fails with
// "The following Swift pods cannot yet be integrated as static libraries".
// ios/ is regenerated on every `expo prebuild --clean`, so patch the Podfile here
// instead of hand-editing it.
const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

module.exports = (config) =>
  withDangerousMod(config, [
    'ios',
    (cfg) => {
      const podfile = path.join(cfg.modRequest.platformProjectRoot, 'Podfile');
      let contents = fs.readFileSync(podfile, 'utf8');
      if (!contents.includes('use_modular_headers!')) {
        contents = contents.replace(/^(platform :ios.*)$/m, '$1\nuse_modular_headers!');
        fs.writeFileSync(podfile, contents);
      }
      return cfg;
    },
  ]);
