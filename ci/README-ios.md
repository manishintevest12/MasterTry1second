# iOS build (unsigned IPA)

This host is Linux, so there is no iOS toolchain here: an .ipa can only be produced by Xcode on macOS.
`ci/ios-ipa.yml` is a ready GitHub Actions workflow that does it on a macOS runner and commits the
unsigned .ipa to `flutter_app/`.

## Install it once (needs `workflow` scope, which the bot token does not have)

1. GitHub web → repo → **Add file → Create new file**
2. Filename: `.github/workflows/ios-ipa.yml`
3. Paste the contents of `ci/ios-ipa.yml` → **Commit changes**
4. **Actions → "Build unsigned iOS IPA" → Run workflow** (main branch)

The run takes ~10-15 min. It uploads the artifact and also commits
`flutter_app/try1second-<version>-unsigned.ipa`, so the file is downloadable from the repo like the APK.

## Signing

* The produced IPA is **unsigned**. Install it with AltStore or Sideloadly using a personal Apple ID
  (7-day re-sign), or
* Sign it with a **distribution certificate + provisioning profile** (Apple Developer Program) to upload
  to App Store Connect / TestFlight.

## Known iOS gap

`flutter_app/ios/Runner/GoogleService-Info.plist` is missing. The build compiles without it, but Firebase
features (push notifications, Google sign-in) will not work on iOS until the iOS app is registered in the
Firebase console and that plist is added.
