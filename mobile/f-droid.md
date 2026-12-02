# GPXed on F-Droid (and as an APK on GitHub)

App id: `dk.rpix.gpxed`. Metadata for F-Droid: [`docs/fdroid/dk.rpix.gpxed.yml`](../docs/fdroid/dk.rpix.gpxed.yml).

GPXed is released with a **reproducible build**: F-Droid builds the app itself from the tagged commit,
compares the result with the signed APK on the GitHub release, and publishes our APK with our signature.
That only works if the two builds are **bit for bit identical** (apart from the signature).

## Signing keys

| Where | Signed by | Key |
|---|---|---|
| GitHub release and F-Droid | us | `gpxed-release.jks` (alias `gpxed`), SHA-256 `FD:A3:13:7B:…:BA:61:00` (in full in `AllowedAPKSigningKeys`) |
| Google Play | Google (Play App Signing) | Google's app signing key; we upload with `gpxed_upload` (see [google-play.md](google-play.md)) |

The Play version and the F-Droid/GitHub version therefore have **different signatures**: users can update
F-Droid ↔ GitHub freely, but switching to or from Play needs an uninstall first (GPXed keeps no data
of its own, the GPX files stay in `Documents/GPXed/`).

The release key and its password are kept outside git: the keystore in `/root/gpxed-arkiv/noegler/`, the
password as `GPXED_KEYSTORE`, `GPXED_KEYSTORE_PASSWORD`, `GPXED_KEY_ALIAS` and `GPXED_KEY_PASSWORD` in
`~/.gradle/gradle.properties`, which `android/app/build.gradle` reads. **Back both up somewhere else**: if the
key is lost, F-Droid users can never get an update signed by us again.

## What makes the build reproducible

- `versionCode` and `versionName` are fixed in `android/app/build.gradle` (not Codemagic's build number).
- `vcsInfo` is off (no `META-INF/version-control-info.textproto` with the commit) and `dependenciesInfo`
  is off (no encrypted dependency block, which F-Droid cannot check).
- `www/` and the Capacitor files come only from the repo and `package-lock.json` (`npm ci`), so they are
  the same everywhere. Building in two different folders gives the same APK.
- No Google Play Services or Firebase (the unused `google-services` Gradle plugin was removed, F-Droid's
  scanner rejects it). All Android dependencies are free and come from Google Maven and Maven Central.

F-Droid's recipe (see the metadata): install Node 22 from nodejs.org (checked with SHA-256; Debian's Node
20 is too old for the Capacitor CLI), then in `mobile/` run `npm ci`, `npm run web` and
`npx cap sync android`, and build `mobile/android/app` with Gradle, unsigned. F-Droid also strips the
`signingConfig` lines from `build.gradle` before building; that still builds the same APK.
When Node is upgraded, update `NODE`, `SHA` and the URL in `sudo` (from `SHASUMS256.txt` on nodejs.org).

## New version

1. Raise `versionCode` (always larger, the same series is used on Google Play) and `versionName` in
   `android/app/build.gradle`. Also update the version in `web/index.html` (About) and the iOS project.
2. Write the changelog `fastlane/metadata/android/<locale>/changelogs/<versionCode>.txt` (repo root) in all
   five languages (at most 500 characters).
3. Commit and push. Tag the commit `v<versionName>` and push the tag: `git tag v1.1 && git push origin v1.1`.
4. Build the signed APK **from the tagged commit in a clean checkout**, e.g. a temporary worktree:

   ```
   git worktree add /tmp/gpxed-v1.1 v1.1
   cd /tmp/gpxed-v1.1/mobile
   npm ci && npm run web && npx cap sync android
   cd android
   echo "sdk.dir=/root/android-sdk" > local.properties
   ./gradlew clean :app:assembleRelease
   BT=$(ls -d /root/android-sdk/build-tools/* | tail -1)
   $BT/apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk   # SHA-256 fda3137b…
   ```

   To check reproducibility the way F-Droid does, build the same tag unsigned in another folder (without the
   `GPXED_*` properties, e.g. `./gradlew -PGPXED_KEYSTORE= :app:assembleRelease` gives an unsigned APK) and compare
   with `apksigcopier` (`pip install apksigcopier`):
   `PATH=$BT:$PATH apksigcopier compare app-release.apk --unsigned app-release-unsigned.apk` (no output = identical).

5. Create a GitHub release for the tag and attach the APK with **exactly** the name `gpxed-<versionName>.apk`
   (e.g. `gpxed-1.1.apk`). F-Droid fetches it through `Binaries` in the metadata. Then remove the worktree
   (`git worktree remove /tmp/gpxed-v1.1`).
6. Add the new build (with the full commit hash) to `docs/fdroid/dk.rpix.gpxed.yml` and raise
   `CurrentVersion`/`CurrentVersionCode`. F-Droid finds new tags by itself (`UpdateCheckMode: Tags`) and
   builds the new version; it usually takes a few days.

## First submission to F-Droid

1. Make version 1.0 as above (tag `v1.0` and `gpxed-1.0.apk` on GitHub), and put the tag's full commit hash
   in `commit:` in the metadata (F-Droid's reviewers prefer the hash to the tag).
2. Fork https://gitlab.com/fdroid/fdroiddata (the same GitLab account as for DavNotes) and create the branch
   `dk.rpix.gpxed`.
3. Copy `docs/fdroid/dk.rpix.gpxed.yml` unchanged to `metadata/dk.rpix.gpxed.yml` in the fork. Copy it from
   GitHub (`https://raw.githubusercontent.com/lianergoist/gpxed/main/docs/fdroid/dk.rpix.gpxed.yml`),
   not from a terminal, so no prompt or double copy comes along. The file must end with one newline and has
   no comments, because `fdroid rewritemeta` in CI removes them and then reports a format error.
4. Commit with the message `New App: dk.rpix.gpxed`, push, and open a merge request. The CI pipelines in the
   fork run `fdroid lint` and a test build; fix what they complain about.
5. Answer the reviewers' questions in the merge request.

## Pitfalls in the F-Droid metadata

- **Quotes around version numbers:** `fdroid rewritemeta` requires them when the number would otherwise be
  read as a number, and rejects them otherwise. Two parts: `versionName: '1.1'` and `CurrentVersion: '1.1'`.
  Three parts: `versionName: 1.1.1` and `CurrentVersion: 1.1.1`.
- **No `cd dir && …`** in `init`/`prebuild` (`fdroid lint` rejects it): put `cd ../..` and each command in
  separate list entries. They are joined with `; ` into one script, so the `cd` still applies.
- **Lines with spaces longer than 80 characters** are wrapped by `fdroid rewritemeta`, which can change a
  command (e.g. the two spaces `sha256sum -c` needs). Keep them short; that is why `sudo` uses `NODE` and `SHA`.
- **Scanner and `node_modules`:** F-Droid's scanner rejects archives, e.g. the `.tar.gz` templates in
  `@capacitor/cli/assets/`. `cap sync` needs them, so they cannot go in `rm:` (which runs before
  `prebuild`); `scandelete:` removes them after `prebuild`, before Gradle. Check after a Capacitor upgrade.
- **Copy the raw file** (`raw.githubusercontent.com`), never the GitHub page: the first attempt put GitHub's
  HTML into the fork and every check failed with "mapping values are not allowed here".
- Edit the file in the fork on the branch `dk.rpix.gpxed`, so the open merge request is updated.
- If F-Droid's build differs from ours, the build log in the fdroiddata merge request or on
  https://monitor.f-droid.org shows the difference (diffoscope). Disable that build with
  `disable: <reason>` and fix it in the next version.

## Store listing

Texts, icon (`en-US/images/icon.png`), feature graphic and phone screenshots per language in
`fastlane/metadata/android/` in the repo root, shared with Google Play. The screenshots are the Play ones
(made in `/root/gpxed-arkiv/butiksbilleder/`) scaled down to 720 × 1440 with 256 colours to keep the repo
small:

```
convert <in>.png -resize 720x1440 -strip -colors 256 PNG8:<out>.png
```

F-Droid category: Navigation. No anti-features: no tracking, no ads, no non-free dependencies. The map
tiles come from OpenStreetMap and elevation data (only on request) from Open Topo Data, both free services.
