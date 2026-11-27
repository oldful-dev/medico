// Podfile fixes that must survive `expo prebuild --clean` (ios/ is regenerated):
//  1. use_modular_headers! — Google Sign-In's Swift pods (AppCheckCore -> GoogleUtilities,
//     RecaptchaInterop) don't define modules, so `pod install` fails without it.
//  2. Raise every pod's IPHONEOS_DEPLOYMENT_TARGET to 15.1 — many pods still declare iOS
//     9-12, which the current Xcode rejects ("deployment target is set to 11.0, but the
//     range of supported deployment target versions is 12.0 to ...").
const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const MIN_IOS = '15.1';

module.exports = (config) =>
  withDangerousMod(config, [
    'ios',
    (cfg) => {
      const podfile = path.join(cfg.modRequest.platformProjectRoot, 'Podfile');
      let contents = fs.readFileSync(podfile, 'utf8');

      if (!contents.includes('use_modular_headers!')) {
        contents = contents.replace(/^(platform :ios.*)$/m, '$1\nuse_modular_headers!');
      }

      if (!contents.includes('# ayuxa: raise pod deployment target')) {
        contents = contents.replace(
          /(post_install do \|installer\|\n)/,
          `$1    # ayuxa: raise pod deployment target\n` +
            `    installer.pods_project.targets.each do |t|\n` +
            `      t.build_configurations.each do |c|\n` +
            `        c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${MIN_IOS}'\n` +
            `      end\n` +
            `    end\n`
        );
      }

      fs.writeFileSync(podfile, contents);
      return cfg;
    },
  ]);
