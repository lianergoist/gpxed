# GPXed on Google Play

App id: `dk.rpix.gpxed`. What the Play Console asks for, and the answers.

## Building and signing

- Codemagic workflow `android-release` (in `codemagic.yaml`) builds a signed AAB with `./gradlew bundleRelease`.
- It is signed with the **upload key**, which Codemagic keeps under the reference `gpxed_upload` (Team settings → codemagic.yaml settings → Code signing identities → Android keystores). `app/build.gradle` reads it from the `CM_KEYSTORE_*` variables; without them the release build is unsigned.
- Google Play signs the app for users with its own **app signing key** (Play App Signing, the default for new apps). If the upload key is lost, it can be reset in the Play Console (Setup → App signing).
- `versionCode` and `versionName` are fixed in `android/app/build.gradle`, shared with the F-Droid/GitHub build (see [f-droid.md](f-droid.md)). Raise `versionCode` before every upload; Play refuses a number it has seen before.
- Play signs with Google's app signing key, F-Droid and GitHub with GPXed's own release key, so users cannot switch between the Play version and the F-Droid/GitHub version without uninstalling.

## Store listing

- Texts per language: `fastlane/metadata/android/<locale>/` in the repo root (shared with F-Droid) (`title.txt` max 30 characters, `short_description.txt` max 80, `full_description.txt` max 4000). The layout is fastlane's, so they can later be uploaded with `fastlane supply`.
- Graphics: app icon 512×512, feature graphic 1024×500, phone screenshots 1440×2880 and tablet screenshots 2560×1440 (7" and 10"), per language. They are made from the editor with demo files outside this repo.
- Category: **Maps & Navigation**. Tags: e.g. GPS, hiking, cycling.
- Privacy policy: <https://gpxed.rpix.dk/privacy.html> (`web/privacy.html`, also linked under Menu → About the editor).
- Website: <https://gpxed.rpix.dk>

## App content (Policy → App content)

- **Privacy policy**: the address above.
- **App access**: all functionality is available without special access (no login).
- **Ads**: no ads.
- **Content rating** (IARC questionnaire): category "All other app types". Answer no to violence, sexuality, language, controlled substances, gambling, user interaction/sharing of user-generated content, location sharing with other users, and digital purchases. Expected result: Everyone / PEGI 3.
- **Target audience**: 13 and over (not directed at children, so the Families policy does not apply).
- **News app**: no. **Government app**: no. **Financial features**: none. **Health apps**: none (the app can show and delete heart rate in GPX files, but it has no health features).
- **Data safety**:
  - No data is sent to the developer; there is no account, analytics or ads SDK.
  - Data sent off the device by the app itself: when the user chooses "Fetch from the internet" for elevation data, the coordinates of the route's points are sent to Open Topo Data. Declare this as **collected**: "Files and docs" (content of the user's file), **optional**, purpose **App functionality**, not shared (sent to a service on the user's request), not processed ephemerally (the service may log requests).
  - Encrypted in transit: yes (HTTPS).
  - Users can request deletion: not applicable (nothing is stored by the developer). No account.
  - Map tiles from OpenStreetMap: the tile server sees the IP address and which tiles are loaded, as with any web request; nothing from the user's files is sent.

## First release

1. Run `android-release` in Codemagic and download the `.aab`.
2. Play Console → Testing → Internal testing → Create new release → upload the `.aab` (accept Play App Signing).
3. Add testers (an email list), roll out, and install from the opt-in link.
4. New personal developer accounts must run a **closed test** with at least 12 testers for 14 days before they can apply for production access.
