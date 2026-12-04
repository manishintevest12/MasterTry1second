# iOS build (unsigned IPA)

This host is Linux, so there is no iOS toolchain here: an .ipa can only be produced on macOS. The GitHub
Actions workflow in this folder builds it on a `macos-14` runner.

## Install it once

The repository token used by the assistant holds `repo` + `read:user` only, and GitHub refuses any write to
`.github/workflows/` without the `workflow` scope. So the file is staged here and has to be copied into place
once, by someone with normal repo write access:

1. Open https://github.com/manishintevest12/MasterTry1second/new/main?filename=.github/workflows/ios-ipa.yml
2. Paste the contents of `ci/ios-ipa.yml` and commit on `main`.
3. Actions → **Build unsigned iOS IPA** → **Run workflow**.

After that the workflow exists and can be dispatched through the API on every release, no repeat needed.

## What it does

- `flutter pub get`, `flutter precache --ios`, `flutter build ios --release --no-codesign`
- Packs `build/ios/iphoneos/Runner.app` into a real IPA layout: `Payload/Runner.app/...`
  (`cp -R "$APP" "$STAGE/Payload/"` — the trailing slash matters; without it `Payload` becomes the bundle
  itself and the archive is rejected by every installer)
- Asserts `Payload/Runner.app/Info.plist` exists inside the zip before publishing
- Uploads it as the artifact `ios-ipa-unsigned-<version>`, kept 30 days

It deliberately does **not** commit the IPA: a ~60 MB binary per release would bloat the repository history.
The workflow runs with `permissions: contents: read`.

## Getting the file

The artifact is downloadable from the run page (signed-in repo members), or through the API:

```
GET /repos/manishintevest12/MasterTry1second/actions/runs/<run_id>/artifacts
GET /repos/.../actions/artifacts/<artifact_id>/zip
```

Ask the assistant to pull it and host it on a public link if you want a plain URL to hand out.

## Signing (not done here)

The IPA is unsigned.

- **Device install:** re-sign with a personal Apple ID using AltStore or Sideloadly.
- **TestFlight / App Store:** needs an Apple Developer Program distribution certificate and a provisioning
  profile for `com.try1second.try1second`; then `xcrun altool`/Transporter uploads it.

## Known gap

`flutter_app/ios/Runner/GoogleService-Info.plist` does not exist yet, so on iOS Firebase push notifications and
Google sign-in will not work until the iOS app is registered in the Firebase console and that file is added.
