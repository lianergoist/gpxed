# GPXed on the App Store

Bundle id: `dk.rpix.gpxed`. iPhone and iPad, iOS 15 or later. What App Store Connect asks for, and the answers.

## Building and uploading

- Codemagic workflow `ios-appstore` (in `codemagic.yaml`) builds the app with an App Store profile and uploads it to App Store Connect. It uses the App Store Connect API key in the Codemagic integration `mitspor` and the private key for GPXed's own Apple Distribution certificate as `CERTIFICATE_PRIVATE_KEY` in the group `gpxed_ios` (GPXed's Environment variables in Codemagic). The Apple developer account is the same as MitSpor's.
- The build number (`CFBundleVersion`) is 1000 + the workflow's build number. The version (`MARKETING_VERSION`) is set in the Xcode project.
- `Info.plist` has `ITSAppUsesNonExemptEncryption = false` (only HTTPS), so there are no export compliance questions per build.
- An uploaded build shows up under TestFlight after Apple has processed it (usually 10–30 minutes). It is not submitted for review automatically.

## Creating the app (once)

1. **Bundle id** (developer.apple.com → Certificates, Identifiers & Profiles → Identifiers): `dk.rpix.gpxed`, explicit, description "GPXed", no capabilities. Skip if it already exists (the `ios-adhoc` workflow needs it too).
2. **New app** (App Store Connect → Apps → + → New App):
   - Platform: iOS
   - Name: `GPXed – GPX editor` (must be unique on the App Store; fall back to e.g. `GPXed: GPX editor`)
   - Primary language: English (U.S.)
   - Bundle ID: `dk.rpix.gpxed`
   - SKU: `gpxed`
   - User access: Full access
3. **App Information**: category **Navigation**, secondary **Utilities**. Content rights: the app does not contain or access third-party content (the map tiles are © OpenStreetMap contributors under ODbL and credited in the app).
4. **Pricing and Availability**: free, all countries.

## Store texts

Per language in `fastlane/metadata/<locale>/` in the repo root (`en-US`, `da`, `de-DE`, `fr-FR`, `es-ES`), in fastlane deliver's layout:

| File | Field | Limit |
|---|---|---|
| `name.txt` | Name | 30 |
| `subtitle.txt` | Subtitle | 30 |
| `promotional_text.txt` | Promotional Text (can change without review) | 170 |
| `description.txt` | Description | 4000 |
| `keywords.txt` | Keywords (comma separated, no spaces) | 100 |
| `support_url.txt` | Support URL | |
| `marketing_url.txt` | Marketing URL | |
| `privacy_url.txt` | Privacy Policy URL | |

`copyright.txt` is the Copyright field. Add the other languages under App Information → Localizable information (Danish, German, French, Spanish (Spain)).

Screenshots: iPhone 1206×2622 (6.3"; App Store Connect also takes 1179×2556 and the landscape versions of both) and iPad 13" (2752×2064, landscape), 7 per language. They are made from the editor with demo files outside this repo (`node compose.mjs iphone63` for the iPhone size). App previews (videos), if any, are 886×1920 or 1920×886.

Header assets (the background of the product page and in search results): `mobile/store/header-5244x2950.png` and `mobile/store/header-3840x1646.png`, made by `node tools/store-header.mjs`. No text, since the App Store puts the name, icon and button on top; the key element (the orange point and pointer) is in the centre, so it stays in view in every orientation.

## App Privacy

- Privacy Policy URL: <https://gpxed.rpix.dk/privacy.html>
- Data collection: there is no account, analytics, ads or tracking, and nothing is sent to the developer. The only data the app itself sends off the device is the route's coordinates when the user chooses "Fetch from the internet" for elevation data (to Open Topo Data). Declare it as:
  - **User Content → Other User Content**
  - Used for **App Functionality**, **not linked** to the user's identity, **not used for tracking**.
- Tracking: no.

(Apple counts data as collected only if you or a partner can access it longer than needed to answer the request. Open Topo Data is not a partner and the request is answered in real time, so "Data Not Collected" can also be argued; the declaration above is the careful choice and matches Google Play's Data safety form.)

## Age rating

Answer **None/No** to everything: no violence, sexual content, profanity, drugs, gambling, horror, medical information, user-generated content, messaging or chat, unrestricted web access, or contests. Expected rating: **4+**.

## App Review Information

- Sign-in required: **no**.
- Notes:

  > GPXed is a GPX file editor. There is no account and no server: files are opened from and saved to the device (Files app). To test without a GPX file, tap the "New" button (the page with a plus) and tap the map to draw a route; the toolbar's Save button saves it as a GPX file in On My iPhone › GPXed. Any GPX file can be opened with the "Open" button (the folder). The map is loaded from OpenStreetMap; "Fetch from the internet" under Menu › Edit elevation data sends the route's coordinates to Open Topo Data.

- Contact: your name, phone and email.

## First release

1. Run `ios-appstore` in Codemagic.
2. When the build appears under TestFlight, add yourself as an internal tester and install it with the TestFlight app.
3. In the version page (iOS App → 1.0): choose the build, add screenshots and texts, then **Add for Review** → **Submit for Review**.
